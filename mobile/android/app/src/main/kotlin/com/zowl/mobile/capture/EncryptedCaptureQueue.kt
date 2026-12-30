package com.zowl.mobile.capture

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant

data class CaptureQueueSnapshot(
    val ownerUserId: String,
    val events: List<CapturedPayment>,
) {
    fun withoutOrderContext() = copy(events = events.map { it.copy(orderContext = null) })

    fun afterUpload(removed: Set<String>, defer: Set<String>): CaptureQueueSnapshot {
        val remaining = events.filterNot { it.idempotencyKey in removed }
        val (retry, ready) = remaining.partition { it.idempotencyKey in defer }
        return copy(events = ready + retry)
    }
}

/**
 * Adds back the events of queues that could not be read when they were replaced, for the same account only.
 * Their order context is dropped: item recognition may have been switched off in the meantime.
 */
internal fun mergeSetAside(contents: EnvelopeContents<CaptureQueueSnapshot>): CaptureQueueSnapshot? {
    val newest = contents.current ?: contents.setAside.lastOrNull()?.copy(events = emptyList()) ?: return null
    val older = contents.setAside
        .filter { it.ownerUserId == newest.ownerUserId }
        .flatMap { it.withoutOrderContext().events }
    val currentKeys = newest.events.mapTo(mutableSetOf()) { it.idempotencyKey }
    return newest.copy(
        events = older.distinctBy { it.idempotencyKey }.filterNot { it.idempotencyKey in currentKeys } + newest.events,
    )
}

class EncryptedCaptureQueue(context: Context) {
    private val file = EncryptedEnvelopeFile(context, "payment-capture-queue.enc")

    /** Whether the last read left payments for a later attempt. */
    val hasUnread: Boolean get() = file.hasUnread

    fun enqueue(
        event: CapturedPayment,
        ownerUserId: String,
    ): Boolean =
        synchronized(lock) {
            if (ownerUserId.isBlank()) return@synchronized false
            val current = readEnvelope()
            val items =
                if (current?.ownerUserId == ownerUserId) {
                    current.events.toMutableList()
                } else {
                    mutableListOf()
                }
            if (items.any { it.idempotencyKey == event.idempotencyKey }) return@synchronized false
            items.removeAll { isExpired(it) }
            items += event
            while (items.size > MAX_ITEMS) items.removeAt(0)
            write(CaptureQueueSnapshot(ownerUserId, items))
            true
        }

    fun snapshot(limit: Int = 20): CaptureQueueSnapshot? =
        synchronized(lock) {
            val current = readEnvelope() ?: return@synchronized null
            val valid = current.events.filterNot(::isExpired)
            if (valid.size != current.events.size) {
                write(CaptureQueueSnapshot(current.ownerUserId, valid))
            }
            valid
                .take(limit.coerceIn(1, 20))
                .takeIf { it.isNotEmpty() }
                ?.let { CaptureQueueSnapshot(current.ownerUserId, it) }
        }

    fun peek(limit: Int = 20): List<CapturedPayment> =
        snapshot(limit)?.events ?: emptyList()

    fun discardOrderContext() = synchronized(lock) {
        val current = readEnvelope()
        // Set aside, it loses its order context once it can be read.
        file.setAsideUnread()
        if (current == null) return@synchronized
        if (current.events.any { it.orderContext != null }) {
            write(current.withoutOrderContext())
        }
    }

    fun remove(
        ownerUserId: String,
        idempotencyKeys: Set<String>,
        defer: Set<String> = emptySet(),
    ) = synchronized(lock) {
        if (idempotencyKeys.isEmpty() && defer.isEmpty()) return@synchronized
        val current = readEnvelope() ?: return@synchronized
        if (current.ownerUserId != ownerUserId) return@synchronized
        write(current.afterUpload(idempotencyKeys, defer))
    }

    fun clearIfOwnedBy(ownerUserId: String) =
        synchronized(lock) {
            if (readEnvelope()?.ownerUserId == ownerUserId) file.deleteRead()
        }

    fun count(): Int =
        synchronized(lock) {
            val current = readEnvelope() ?: return@synchronized 0
            val valid = current.events.filterNot(::isExpired)
            if (valid.size != current.events.size) {
                write(CaptureQueueSnapshot(current.ownerUserId, valid))
            }
            valid.size
        }

    fun clear() =
        synchronized(lock) {
            file.delete()
        }

    // Legacy ownerless arrays and malformed payloads are untrusted, so the file is dropped.
    private fun readEnvelope(): CaptureQueueSnapshot? =
        mergeSetAside(file.read { text ->
            val json = JSONObject(text)
            if (json.getInt("version") != QUEUE_VERSION) error("Unsupported queue version")
            val ownerUserId = json.getString("ownerUserId")
            if (ownerUserId.isBlank()) error("Missing queue owner")
            val events = json.getJSONArray("events")
            CaptureQueueSnapshot(
                ownerUserId,
                List(events.length()) { index -> fromJson(events.getJSONObject(index)) },
            )
        })

    private fun write(snapshot: CaptureQueueSnapshot) {
        if (snapshot.events.isEmpty()) return file.deleteRead()
        file.write(
            JSONObject()
                .put("version", QUEUE_VERSION)
                .put("ownerUserId", snapshot.ownerUserId)
                .put("events", JSONArray(snapshot.events.map(::toApiJson)))
                .toString(),
        )
    }

    private fun isExpired(event: CapturedPayment): Boolean =
        runCatching {
            Instant.parse(event.postedAt).toEpochMilli() < System.currentTimeMillis() - EncryptedEnvelopeFile.RETENTION_MILLIS
        }.getOrDefault(true)

    companion object {
        private val lock = CaptureAccountLock.monitor
        private const val QUEUE_VERSION = 2
        private const val MAX_ITEMS = 100

        fun toApiJson(event: CapturedPayment): JSONObject =
            eventJson(event).apply {
                // Left out entirely when absent: servers before ADR-0014 ignore the key either way.
                event.orderContext?.let { context ->
                    put(
                        "orderContext",
                        JSONObject().put(
                            "pages",
                            JSONArray(
                                context.pages.map { page ->
                                    JSONObject().put("source", page.source).put("lines", JSONArray(page.lines))
                                },
                            ),
                        ),
                    )
                }
            }

        private fun eventJson(event: CapturedPayment): JSONObject =
            JSONObject()
                .put("idempotencyKey", event.idempotencyKey)
                .put("platform", event.platform)
                .put("sourcePackage", event.sourcePackage)
                .put("postedAt", event.postedAt)
                .put("parserId", event.parserId)
                .put("parserVersion", event.parserVersion)
                .put("evidenceDigest", event.evidenceDigest)
                .put("confidenceBasisPoints", event.confidenceBasisPoints)
                .put(
                    "facts",
                    JSONObject()
                        .put("amountMinor", event.amountMinor)
                        .put("merchantName", event.merchantName ?: JSONObject.NULL),
                )

        private fun fromJson(json: JSONObject): CapturedPayment =
            CapturedPayment(
                idempotencyKey = json.getString("idempotencyKey"),
                platform = json.getString("platform"),
                sourcePackage = json.getString("sourcePackage"),
                postedAt = json.getString("postedAt"),
                parserId = json.getString("parserId"),
                parserVersion = json.getInt("parserVersion"),
                evidenceDigest = json.getString("evidenceDigest"),
                confidenceBasisPoints = json.getInt("confidenceBasisPoints"),
                amountMinor = json.getJSONObject("facts").getLong("amountMinor"),
                merchantName =
                    json
                        .getJSONObject("facts")
                        .optString("merchantName")
                        .takeIf { it.isNotBlank() && it != "null" },
                // Absent in records queued by earlier builds.
                orderContext = json.optJSONObject("orderContext")?.optJSONArray("pages")?.let { pages ->
                    (0 until pages.length()).mapNotNull { index ->
                        val page = pages.optJSONObject(index) ?: return@mapNotNull null
                        val lines = page.optJSONArray("lines") ?: return@mapNotNull null
                        OrderContextPage(
                            page.optString("source"),
                            (0 until lines.length()).map(lines::getString),
                        )
                    }.takeIf { it.isNotEmpty() }?.let(::OrderContext)
                },
            )
    }
}
