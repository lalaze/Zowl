package com.zowl.mobile.capture

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject

class EncryptedQuickConfirmQueue(context: Context) {
    private val file = EncryptedEnvelopeFile(context, "payment-quick-confirm-queue.enc", QUEUE_VERSION)

    fun enqueue(action: QuickConfirmAction) =
        synchronized(lock) {
            val items = read().filterNot(::isExpired).toMutableList()
            items.removeAll {
                it.captureId == action.captureId && it.ownerUserId == action.ownerUserId
            }
            items += action
            while (items.size > MAX_ITEMS) items.removeAt(0)
            write(items)
        }

    fun snapshot(
        ownerUserId: String,
        limit: Int = 20,
    ): List<QuickConfirmAction> =
        synchronized(lock) {
            val valid = read().filterNot(::isExpired)
            write(valid)
            valid
                .asSequence()
                .filter { it.ownerUserId == ownerUserId }
                .take(limit.coerceIn(1, 20))
                .toList()
        }

    fun remove(
        ownerUserId: String,
        captureIds: Set<String>,
    ) = synchronized(lock) {
        if (captureIds.isEmpty()) return@synchronized
        write(
            read().filterNot {
                it.ownerUserId == ownerUserId && it.captureId in captureIds
            },
        )
    }

    fun count(ownerUserId: String? = null): Int =
        synchronized(lock) {
            val valid = read().filterNot(::isExpired)
            write(valid)
            if (ownerUserId == null) valid.size else valid.count { it.ownerUserId == ownerUserId }
        }

    fun clear() =
        synchronized(lock) {
            file.delete()
        }

    private fun read(): List<QuickConfirmAction> =
        file.read { envelope ->
            val actions = envelope.getJSONArray("actions")
            List(actions.length()) { index ->
                val action = actions.getJSONObject(index)
                QuickConfirmAction.create(
                    captureId = action.getString("captureId"),
                    version = action.optInt("confirmationVersion", 1),
                    ownerUserId = action.getString("ownerUserId"),
                    merchantName =
                        action
                            .optString("merchantName")
                            .takeIf { it.isNotBlank() && it != "null" },
                    createdAtEpochMillis = action.getLong("createdAtEpochMillis"),
                )
            }
        }.orEmpty()

    private fun write(actions: List<QuickConfirmAction>) {
        if (actions.isEmpty()) return file.delete()
        val values = JSONArray()
        actions.forEach { action ->
            values.put(
                JSONObject()
                    .put("captureId", action.captureId)
                    .put("confirmationVersion", action.version)
                    .put("ownerUserId", action.ownerUserId)
                    .put("merchantName", action.merchantName ?: JSONObject.NULL)
                    .put("createdAtEpochMillis", action.createdAtEpochMillis),
            )
        }
        file.write { put("actions", values) }
    }

    private fun isExpired(action: QuickConfirmAction): Boolean =
        action.createdAtEpochMillis < System.currentTimeMillis() - RETENTION_MILLIS

    companion object {
        private val lock = CaptureAccountLock.monitor
        private const val QUEUE_VERSION = 1
        private const val MAX_ITEMS = 100
        private const val RETENTION_MILLIS = 7L * 24 * 60 * 60 * 1000
    }
}
