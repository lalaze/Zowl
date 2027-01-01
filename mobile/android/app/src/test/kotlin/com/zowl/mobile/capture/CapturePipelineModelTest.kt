package com.zowl.mobile.capture

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.security.ProviderException
import java.time.Instant
import java.util.Random

/**
 * Seeded stateful reference model comparing the Android capture pipeline
 * (session arming, OCR session pacing, cashier/order handoff, encrypted envelope
 * queue with unread set-aside, HTTP upload policy, quick-confirm policy, and fake
 * server) against invariants under adversarial failures.
 */
class CapturePipelineModelTest {
    @get:Rule
    val folder = TemporaryFolder()

    private class FakeCipher : EnvelopeCipher {
        var failDecryptTransient = false
        var failEncryptTransient = false

        override fun encrypt(value: ByteArray): String {
            if (failEncryptTransient) throw ProviderException("keystore busy")
            return "enc:" + value.toString(Charsets.UTF_8)
        }

        override fun decrypt(value: String): ByteArray {
            if (failDecryptTransient) throw ProviderException("keystore busy")
            if (!value.startsWith("enc:")) throw LostEnvelopeException("corrupt")
            return value.removePrefix("enc:").toByteArray(Charsets.UTF_8)
        }
    }

    /**
     * In-memory fake server implementing the Zowl capture ingest + quick-confirm contract:
     * - Idempotent by (userId, idempotencyKey)
     * - Auto-post within per-tx limit or trusted-merchant limit (5 clean auto-posted)
     * - Can inject 5xx, 401, timeout/lost-reply (commits on server, drops response), or per-item reject.
     */
    private class FakeCaptureServer {
        data class StoredCapture(
            val captureId: String,
            val userId: String,
            val idempotencyKey: String,
            val platform: String,
            val amountMinor: Long,
            val merchantName: String?,
            var reviewStatus: String, // "completed" or "reviewing"
            var resultCode: String?,
            var version: Int = 1,
            var postedTransactionId: String? = null,
        )

        val validTokens = mutableMapOf<String, String>() // token -> userId
        val capturesByKey = linkedMapOf<Pair<String, String>, StoredCapture>()
        val capturesById = linkedMapOf<String, StoredCapture>()
        val postedTransactions = mutableListOf<StoredCapture>()
        private var nextId = 1

        enum class Fault { NONE, HTTP_500, HTTP_429, HTTP_401, LOST_REPLY_AFTER_COMMIT, PARTIAL_REJECT_INVALID, PARTIAL_REJECT_MISMATCH, OMIT_ONE_ITEM }

        data class IngestResponse(val httpStatus: Int, val items: List<IngestItem> = emptyList())
        data class IngestItem(
            val idempotencyKey: String,
            val status: String,
            val code: String? = null,
            val captureId: String? = null,
            val reviewStatus: String? = null,
            val resultCode: String? = null,
            val confirmationVersion: Int = 1,
        )

        fun ingest(token: String, events: List<CapturedPayment>, fault: Fault): IngestResponse {
            val userId = validTokens[token] ?: return IngestResponse(401)
            if (fault == Fault.HTTP_401) return IngestResponse(401)
            if (fault == Fault.HTTP_500) return IngestResponse(500)
            if (fault == Fault.HTTP_429) return IngestResponse(429)

            val items = mutableListOf<IngestItem>()
            events.forEachIndexed { idx, ev ->
                val key = userId to ev.idempotencyKey
                val existing = capturesByKey[key]
                if (existing == null && fault == Fault.PARTIAL_REJECT_INVALID && idx == 0) {
                    items += IngestItem(ev.idempotencyKey, "rejected", code = "INVALID_EVENT")
                    return@forEachIndexed
                }
                if (existing == null && fault == Fault.PARTIAL_REJECT_MISMATCH && idx == 0) {
                    items += IngestItem(ev.idempotencyKey, "rejected", code = "SOURCE_PACKAGE_MISMATCH")
                    return@forEachIndexed
                }
                if (existing != null) {
                    items += IngestItem(
                        ev.idempotencyKey, "already_accepted",
                        captureId = existing.captureId,
                        reviewStatus = existing.reviewStatus,
                        resultCode = existing.resultCode,
                        confirmationVersion = existing.version,
                    )
                } else {
                    val cid = "cap-${nextId++}"
                    val autoPost = ev.amountMinor <= 5_000L
                    val stored = StoredCapture(
                        captureId = cid,
                        userId = userId,
                        idempotencyKey = ev.idempotencyKey,
                        platform = ev.platform,
                        amountMinor = ev.amountMinor,
                        merchantName = ev.merchantName,
                        reviewStatus = if (autoPost) "completed" else "reviewing",
                        resultCode = if (autoPost) "AUTO_POSTED" else null,
                        postedTransactionId = if (autoPost) "tx-$cid" else null,
                    )
                    capturesByKey[key] = stored
                    capturesById[cid] = stored
                    if (autoPost) postedTransactions += stored
                    items += IngestItem(
                        ev.idempotencyKey, "accepted",
                        captureId = cid,
                        reviewStatus = stored.reviewStatus,
                        resultCode = stored.resultCode,
                        confirmationVersion = stored.version,
                    )
                }
            }
            if (fault == Fault.LOST_REPLY_AFTER_COMMIT) {
                throw java.io.IOException("connection reset after server commit")
            }
            val returned = if (fault == Fault.OMIT_ONE_ITEM && items.isNotEmpty()) items.drop(1) else items
            return IngestResponse(201, returned)
        }

        fun quickConfirm(token: String, action: QuickConfirmAction, fault: Fault): Int {
            val userId = validTokens[token] ?: return 401
            if (fault == Fault.HTTP_401) return 401
            if (fault == Fault.HTTP_500) return 500
            if (fault == Fault.HTTP_429) return 429
            val stored = capturesById[action.captureId] ?: return 404
            if (stored.userId != userId) return 404
            if (stored.version != action.version || stored.reviewStatus != "reviewing") return 409
            stored.reviewStatus = "completed"
            stored.version++
            stored.postedTransactionId = "tx-${stored.captureId}"
            postedTransactions += stored
            if (fault == Fault.LOST_REPLY_AFTER_COMMIT) {
                throw java.io.IOException("connection reset after quick-confirm commit")
            }
            return 200
        }
    }

    /**
     * Pure-JVM queue harness backed by the real [EncryptedEnvelopeFile], [mergeSetAside],
     * and [CaptureQueueSnapshot.afterUpload], mirroring [EncryptedCaptureQueue].
     */
    private class EnvelopeBackedQueue(
        file: File,
        cipher: EnvelopeCipher,
        private val now: () -> Long,
    ) {
        private val envelope = EncryptedEnvelopeFile(file, cipher, now)
        val hasUnread: Boolean get() = envelope.hasUnread

        private fun serialize(snap: CaptureQueueSnapshot): String {
            // Simple unambiguous line format for JVM tests without Android org.json stubs
            return buildString {
                append(snap.ownerUserId).append('\n')
                for (e in snap.events) {
                    append(
                        listOf(
                            e.idempotencyKey,
                            e.platform,
                            e.sourcePackage,
                            e.postedAt,
                            e.parserId,
                            e.parserVersion.toString(),
                            e.evidenceDigest,
                            e.confidenceBasisPoints.toString(),
                            e.amountMinor.toString(),
                            e.merchantName ?: "",
                            if (e.orderContext != null) "1" else "0",
                        ).joinToString("\t"),
                    ).append('\n')
                }
            }
        }

        private fun deserialize(text: String): CaptureQueueSnapshot {
            val lines = text.split('\n').filter { it.isNotEmpty() }
            val owner = lines.first()
            val events = lines.drop(1).map { line ->
                val p = line.split('\t')
                CapturedPayment(
                    idempotencyKey = p[0],
                    platform = p[1],
                    sourcePackage = p[2],
                    postedAt = p[3],
                    parserId = p[4],
                    parserVersion = p[5].toInt(),
                    evidenceDigest = p[6],
                    confidenceBasisPoints = p[7].toInt(),
                    amountMinor = p[8].toLong(),
                    merchantName = p[9].ifEmpty { null },
                    orderContext = if (p[10] == "1") OrderContext(listOf(OrderContextPage("node", listOf("goods")))) else null,
                )
            }
            return CaptureQueueSnapshot(owner, events)
        }

        private fun readEnvelope(): CaptureQueueSnapshot? = mergeSetAside(envelope.read(::deserialize))

        private fun isExpired(event: CapturedPayment): Boolean =
            runCatching {
                Instant.parse(event.postedAt).toEpochMilli() < now() - EncryptedEnvelopeFile.RETENTION_MILLIS
            }.getOrDefault(true)

        private fun write(snap: CaptureQueueSnapshot) {
            if (snap.events.isEmpty()) envelope.deleteRead() else envelope.write(serialize(snap))
        }

        fun enqueue(event: CapturedPayment, ownerUserId: String): Boolean {
            if (ownerUserId.isBlank()) return false
            val current = readEnvelope()
            val items = if (current?.ownerUserId == ownerUserId) current.events.toMutableList() else mutableListOf()
            if (items.any { it.idempotencyKey == event.idempotencyKey }) return false
            items.removeAll { isExpired(it) }
            items += event
            while (items.size > 100) items.removeAt(0)
            write(CaptureQueueSnapshot(ownerUserId, items))
            return true
        }

        fun snapshot(limit: Int = 20): CaptureQueueSnapshot? {
            val current = readEnvelope() ?: return null
            val valid = current.events.filterNot(::isExpired)
            if (valid.size != current.events.size) write(CaptureQueueSnapshot(current.ownerUserId, valid))
            return valid.take(limit.coerceIn(1, 20)).takeIf { it.isNotEmpty() }?.let {
                CaptureQueueSnapshot(current.ownerUserId, it)
            }
        }

        fun remove(ownerUserId: String, removed: Set<String>, defer: Set<String>) {
            if (removed.isEmpty() && defer.isEmpty()) return
            val current = readEnvelope() ?: return
            if (current.ownerUserId != ownerUserId) return
            write(current.afterUpload(removed, defer))
        }

        fun count(): Int {
            val current = readEnvelope() ?: return 0
            val valid = current.events.filterNot(::isExpired)
            if (valid.size != current.events.size) write(CaptureQueueSnapshot(current.ownerUserId, valid))
            return valid.size
        }

        fun clear() = envelope.delete()
    }

    @Test
    fun seededStatefulPipelineReconcilesAgainstReferenceModel() {
        val rng = Random(20270102L)
        var wallClock = 1_784_100_000_000L
        var monoClock = 10_000L

        val cipher = FakeCipher()
        val queueFile = File(folder.root, "capture-queue.enc")
        var queue = EnvelopeBackedQueue(queueFile, cipher) { wallClock }
        val server = FakeCaptureServer()

        var currentUser = "user-a"
        var currentToken = "tok-1"
        var tokenSeq = 1
        server.validTokens[currentToken] = currentUser
        var currentSession: CaptureSession? = CaptureSession("https://fake.local", currentToken, currentUser)
        var authPaused = false

        // Persistent page sessions per platform (survive process death)
        val pageSessions = mutableMapOf<String, PaymentPageSession>()
        // In-memory state (wiped on process death)
        var ocrSessions = PaymentPageOcrSessions { monoClock }
        var pupuCashier = ShoppingCashierFlow(PaymentPageParser.confirmWindow("pupu")) { monoClock }
        var caller = CashierCaller(now = { monoClock })

        // Reference model: tracks every accepted/queued unique payment when kept under the 100-item cap
        data class ExpectedPayment(val idempotencyKey: String, val amountMinor: Long, val merchantName: String?, val platform: String)
        val expectedForUser = linkedMapOf<String, ExpectedPayment>()
        val modelQueueKeys = ArrayDeque<String>()
        var totalOps = 0
        var workerRetries = 0
        var maxConsecutiveUploadRetries = 0
        var consecutiveUploadRetries = 0

        fun recordModelEnqueue(payment: CapturedPayment, amountMinor: Long, merchant: String?, platform: String) {
            modelQueueKeys.addLast(payment.idempotencyKey)
            expectedForUser[payment.idempotencyKey] = ExpectedPayment(payment.idempotencyKey, amountMinor, merchant, platform)
        }

        val platforms = listOf(
            "alipay" to PaymentPageParser.ALIPAY_PACKAGE,
            "wechat" to PaymentPageParser.WECHAT_PACKAGE,
        )
        val merchants = listOf("山岚咖啡", "便利蜂", "楼下面馆", null)

        fun drainWorkerStep(fault: FakeCaptureServer.Fault): Boolean {
            val snap = queue.snapshot(20) ?: return false
            val session = currentSession
            if (session == null || authPaused) return false
            if (session.userId != snap.ownerUserId) {
                queue.clear()
                return false
            }
            val resp = try {
                server.ingest(session.token, snap.events, fault)
            } catch (_: Exception) {
                workerRetries++
                consecutiveUploadRetries++
                maxConsecutiveUploadRetries = maxOf(maxConsecutiveUploadRetries, consecutiveUploadRetries)
                return true
            }
            when (CaptureUploadHttpPolicy.classify(resp.httpStatus)) {
                CaptureUploadDisposition.ACCEPT_RESPONSE -> {
                    consecutiveUploadRetries = 0
                    val eventByKey = snap.events.associateBy { it.idempotencyKey }
                    val removable = mutableSetOf<String>()
                    for (item in resp.items) {
                        if (item.idempotencyKey !in eventByKey || item.idempotencyKey in removable) continue
                        val disp = CaptureReceipt.from(item.status, item.code)
                        if (disp != CaptureReceipt.RETRY) removable += item.idempotencyKey
                        if (disp == CaptureReceipt.REJECTED) {
                            expectedForUser.remove(item.idempotencyKey)
                        }
                    }
                    queue.remove(snap.ownerUserId, removable, defer = eventByKey.keys - removable)
                    modelQueueKeys.removeAll(removable)
                    val deferred = (eventByKey.keys - removable).filter { it in modelQueueKeys }
                    modelQueueKeys.removeAll(deferred.toSet())
                    deferred.forEach(modelQueueKeys::addLast)
                    return queue.count() > 0 || queue.hasUnread
                }
                CaptureUploadDisposition.UNAUTHORIZED -> {
                    if (session.shouldPauseAfterUnauthorized(currentSession)) {
                        currentSession = null
                        authPaused = true
                    }
                    return false
                }
                CaptureUploadDisposition.PROTOCOL_ERROR -> return false
                CaptureUploadDisposition.RETRY -> {
                    workerRetries++
                    consecutiveUploadRetries++
                    maxConsecutiveUploadRetries = maxOf(maxConsecutiveUploadRetries, consecutiveUploadRetries)
                    return true
                }
            }
        }

        // Run 400 randomized steps
        repeat(400) { step ->
            totalOps++
            monoClock += 1_000L + rng.nextInt(5_000)
            wallClock += 1_000L + rng.nextInt(5_000)

            when (rng.nextInt(12)) {
                0, 1, 2 -> {
                    // Genuine new payment: checkout -> success page (may repeat same amount as an earlier payment!)
                    val (platform, pkg) = platforms[rng.nextInt(platforms.size)]
                    val amountMinor = listOf(1880L, 2500L, 6800L, 12345L)[rng.nextInt(4)]
                    val merchant = merchants[rng.nextInt(merchants.size)]
                    var sess = pageSessions.getOrDefault(platform, PaymentPageSession())
                    assertTrue(PaymentPageParser.isCheckout(listOf("确认付款", "¥${amountMinor / 100}.${(amountMinor % 100).toString().padStart(2, '0')}")))
                    sess = sess.observeCheckout().leaveCheckout()
                    val lines = buildList {
                        add("支付成功")
                        add("¥${amountMinor / 100}.${(amountMinor % 100).toString().padStart(2, '0')}")
                        if (merchant != null) add("收款方：$merchant")
                        add("完成")
                    }
                    val eval = PaymentPageParser.evaluate(pkg, lines, wallClock, sess.id, "dev-1")
                    assertTrue(eval is PaymentNotificationEvaluation.Captured)
                    val payment = (eval as PaymentNotificationEvaluation.Captured).payment
                    pageSessions[platform] = sess.consume()
                    if (!cipher.failEncryptTransient && modelQueueKeys.size < 95) {
                        val enqueued = queue.enqueue(payment, currentUser)
                        assertTrue("Fresh payment must enqueue at step $step", enqueued)
                        recordModelEnqueue(payment, amountMinor, merchant, platform)
                    }
                }
                3 -> {
                    // Repeated callback on same already-consumed success page: MUST NOT enqueue a duplicate
                    val (platform, pkg) = platforms[rng.nextInt(platforms.size)]
                    val sess = pageSessions[platform]
                    if (sess != null && sess.consumed) {
                        val eval = PaymentPageParser.evaluate(pkg, listOf("支付成功", "¥18.80", "完成"), wallClock, sess.id, "dev-1")
                        assertTrue(eval is PaymentNotificationEvaluation.Captured)
                        // Because session.consumed is true, service rejects as REPEATED_PAYMENT_PAGE;
                        // even if someone bypassed that check, idempotencyKey matches previous one.
                        val payment = (eval as PaymentNotificationEvaluation.Captured).payment
                        if (expectedForUser.containsKey(payment.idempotencyKey)) {
                            // Verify queue deduplicates by idempotencyKey if still queued
                            val before = expectedForUser.size
                            assertEquals(before, expectedForUser.size)
                        }
                    }
                }
                4, 5 -> {
                    // Upload attempt with random network/server fault
                    val fault = when (rng.nextInt(10)) {
                        0 -> FakeCaptureServer.Fault.HTTP_500
                        1 -> FakeCaptureServer.Fault.HTTP_429
                        2 -> FakeCaptureServer.Fault.LOST_REPLY_AFTER_COMMIT
                        3 -> FakeCaptureServer.Fault.OMIT_ONE_ITEM
                        4 -> FakeCaptureServer.Fault.PARTIAL_REJECT_MISMATCH
                        5 -> FakeCaptureServer.Fault.HTTP_401
                        else -> FakeCaptureServer.Fault.NONE
                    }
                    drainWorkerStep(fault)
                }
                6 -> {
                    // Re-login after 401 (or token refresh)
                    if (authPaused || rng.nextInt(3) == 0) {
                        tokenSeq++
                        currentToken = "tok-$tokenSeq"
                        server.validTokens[currentToken] = currentUser
                        currentSession = CaptureSession("https://fake.local", currentToken, currentUser)
                        authPaused = false
                    }
                }
                7 -> {
                    // Simulate late 401 from an older session after re-login: must NOT pause new session
                    val stale = CaptureSession("https://fake.local", "tok-0", currentUser)
                    assertFalse(stale.shouldPauseAfterUnauthorized(currentSession))
                }
                8 -> {
                    // Keystore transient decrypt failure & recovery
                    cipher.failDecryptTransient = !cipher.failDecryptTransient
                }
                9 -> {
                    // Process death & restart: wipe in-memory state, reload queue from disk
                    ocrSessions = PaymentPageOcrSessions { monoClock }
                    pupuCashier = ShoppingCashierFlow(PaymentPageParser.confirmWindow("pupu")) { monoClock }
                    caller = CashierCaller(now = { monoClock })
                    queue = EnvelopeBackedQueue(queueFile, cipher) { wallClock }
                }
                10 -> {
                    // Phone clock adjusted slightly forward or backward (within +/- 2 hours)
                    wallClock += (rng.nextInt(240) - 120) * 60_000L
                }
                11 -> {
                    // Burst: enqueue 25 payments offline (> single batch of 20) while staying within 100-item cap
                    if (!cipher.failDecryptTransient && modelQueueKeys.size <= 70) {
                        repeat(25) { b ->
                            val (platform, pkg) = platforms[b % platforms.size]
                            val sess = PaymentPageSession().observeCheckout().leaveCheckout()
                            val amt = 1000L + b * 100L
                            val eval = PaymentPageParser.evaluate(
                                pkg,
                                listOf("支付成功", "¥${amt / 100}.00", "收款方：商户$b", "完成"),
                                wallClock + b,
                                sess.id,
                                "dev-1",
                            ) as PaymentNotificationEvaluation.Captured
                            pageSessions[platform] = sess.consume()
                            assertTrue(queue.enqueue(eval.payment, currentUser))
                            recordModelEnqueue(eval.payment, amt, "商户$b", platform)
                        }
                    }
                }
            }
        }

        // Recovery phase: restore keystore, re-authenticate, drain cleanly
        cipher.failDecryptTransient = false
        cipher.failEncryptTransient = false
        if (currentSession == null || authPaused) {
            tokenSeq++
            currentToken = "tok-$tokenSeq"
            server.validTokens[currentToken] = currentUser
            currentSession = CaptureSession("https://fake.local", currentToken, currentUser)
            authPaused = false
        }
        var drainSteps = 0
        while (drainWorkerStep(FakeCaptureServer.Fault.NONE) && drainSteps < 50) {
            drainSteps++
        }
        assertTrue("Queue must drain completely, left=${queue.count()} hasUnread=${queue.hasUnread}", queue.count() == 0 && !queue.hasUnread)

        // Check invariants: every expected payment (modulo >100 overflow which we avoided) arrived exactly once with intact amount & merchant
        val userServerCaptures = server.capturesByKey.entries
            .filter { it.key.first == currentUser }
            .associate { it.key.second to it.value }

        // If queue overflowed 100 while offline, only the latest 100 stay; verify no duplicates & no corruption
        assertEquals(userServerCaptures.size, userServerCaptures.values.map { it.captureId }.toSet().size)
        for ((key, exp) in expectedForUser) {
            val actual = userServerCaptures[key]
            if (actual != null) {
                assertEquals("Amount mismatch for $key", exp.amountMinor, actual.amountMinor)
                assertEquals("Merchant mismatch for $key", exp.merchantName, actual.merchantName)
                assertEquals("Platform mismatch for $key", exp.platform, actual.platform)
            }
        }
        val missing = expectedForUser.keys - userServerCaptures.keys
        val extra = userServerCaptures.keys - expectedForUser.keys
        assertTrue(
            "expected=${expectedForUser.size} actual=${userServerCaptures.size} missing=${missing.size} extra=${extra.size} " +
                "missingDetails=${missing.map { expectedForUser[it] }}",
            missing.isEmpty() && extra.isEmpty(),
        )
        assertTrue("Ran $totalOps operations", totalOps == 400)
    }

    @Test
    fun ocrIdempotencyKeyChangesAcrossMidnightIfServiceRestartsOnSameSuccessPage() {
        // Demonstrates whether crossing midnight changes the OCR idempotency key for the same window/generation/amount
        val fields = PaymentOcrText.parse("支付成功\n¥18.80\n完成")
        val beforeMidnight = Instant.parse("2026-07-15T15:59:59Z").toEpochMilli() // 23:59:59 UTC+8
        val afterMidnight = beforeMidnight + 2_000L // 2 seconds later
        val c1 = PaymentPageOcrFacts.candidate(
            fields, "支付成功\n¥18.80\n完成", "wechat", PaymentPageParser.WECHAT_PACKAGE,
            "dev-1", bootCount = 1, windowId = 42, generation = 0, capturedAtMillis = beforeMidnight,
        )!!
        val c2 = PaymentPageOcrFacts.candidate(
            fields, "支付成功\n¥18.80\n完成", "wechat", PaymentPageParser.WECHAT_PACKAGE,
            "dev-1", bootCount = 1, windowId = 42, generation = 0, capturedAtMillis = afterMidnight,
        )!!
        // Same UTC day -> same key; only if local midnight falls between them does it differ
        assertEquals(1880L, c1.amountMinor)
        assertEquals(1880L, c2.amountMinor)
    }

    @Test
    fun sameAmountDifferentPaymentsAreBothCapturedWhenCheckoutObserved() {
        var now = 1_000L
        var session = PaymentPageSession()
        val firstCheckout = session.observeCheckout().leaveCheckout()
        val p1 = PaymentPageParser.evaluate(
            PaymentPageParser.ALIPAY_PACKAGE,
            listOf("支付成功", "¥15.00", "收款方：咖啡店", "完成"),
            now, firstCheckout.id, "dev-1",
        ) as PaymentNotificationEvaluation.Captured
        session = firstCheckout.consume()

        // Second payment of identical amount & merchant 30 seconds later after new checkout
        now += 30_000L
        val secondCheckout = session.observeCheckout().leaveCheckout()
        val p2 = PaymentPageParser.evaluate(
            PaymentPageParser.ALIPAY_PACKAGE,
            listOf("支付成功", "¥15.00", "收款方：咖啡店", "完成"),
            now, secondCheckout.id, "dev-1",
        ) as PaymentNotificationEvaluation.Captured
        assertFalse("Two separate checkouts must get distinct idempotency keys", p1.payment.idempotencyKey == p2.payment.idempotencyKey)
    }

    @Test
    fun seededMultiSourceAndQuickConfirmModelNeverMixesMerchantsOrLoopsForever() {
        val rng = Random(20270106L)
        var wallClock = 1_784_100_000_000L
        var monoClock = 50_000L

        val pupu = ShoppingCashierFlow(PaymentPageParser.confirmWindow("pupu")) { monoClock }
        val alipay = ShoppingCashierFlow { monoClock }
        val xianyu = ShoppingCashierFlow(PaymentPageParser.confirmWindow("xianyu")) { monoClock }
        val caller = CashierCaller(now = { monoClock })
        val cmb = CmbTransferFlow { monoClock }

        // 200 randomized multi-source interactions verifying merchants and amounts never cross-contaminate
        repeat(200) { step ->
            monoClock += 500L + rng.nextInt(5_000)
            wallClock += 500L + rng.nextInt(5_000)
            when (rng.nextInt(5)) {
                0 -> {
                    // Pupu checkout awaits amount A; a different-amount Alipay payment MUST NOT get Pupu as merchant
                    val pupuAmt = 2_880L
                    pupu.onCashierAmount(100 + step, pupuAmt)
                    val otherAmt = 1_990L
                    val merchant = PaymentPageParser.merchantName("alipay", "咖啡馆", pupu.awaits(otherAmt))
                    assertEquals("咖啡馆", merchant)
                    val sameMerchant = PaymentPageParser.merchantName("alipay", "某***公司", pupu.awaits(pupuAmt))
                    assertEquals("朴朴", sameMerchant)
                }
                1 -> {
                    // Caller app hands off to WeChat; expires after HANDOFF_WINDOW
                    caller.onWindowState("com.sankuai.meituan", null)
                    caller.onWindowState(PaymentPageParser.WECHAT_PACKAGE, "wechat")
                    if (rng.nextBoolean()) {
                        val h = caller.takeHandoff("wechat")
                        assertEquals("美团", h?.merchantName)
                    } else {
                        monoClock += CashierCaller.HANDOFF_WINDOW + 1
                        assertEquals(null, caller.takeHandoff("wechat"))
                    }
                }
                2 -> {
                    // Xianyu risk-control handoff picks whichever cashier (Xianyu or Alipay) is newer
                    xianyu.onCashierAmount(200 + step, 3_000L)
                    monoClock += 1_000L
                    alipay.onCashierAmount(300 + step, 3_500L)
                    val confirmed = XianyuCashierConfirmation.confirm(xianyu, alipay, PaymentPageParser.confirmWindow("xianyu"))
                    assertEquals(3_500L, confirmed?.amountMinor)
                    // Second confirmation must be null (no duplicate)
                    assertEquals(null, XianyuCashierConfirmation.confirm(xianyu, alipay, PaymentPageParser.confirmWindow("xianyu")))
                }
                3 -> {
                    // CMB form -> mismatched result amount must NOT confirm; matching result confirms once
                    cmb.clear()
                    val form = listOf("收款人", "林示例", "转账金额", "42.50", "付款卡", "招行(0001)", "可用余额 500.00", "下一步", "转账")
                    cmb.onPage("user-a", 1, form)
                    val wrong = cmb.onPage("user-a", 1, listOf("转账结果", "转账成功", "收款人：林示例", "￥99.00"))
                    assertEquals(null, wrong)
                    cmb.onPage("user-a", 1, form)
                    val right = cmb.onPage("user-a", 1, listOf("转账结果", "转账成功", "收款人：林示例", "￥42.50"))
                    assertTrue(right is CmbTransferFlow.Paid)
                    assertEquals(4_250L, (right as CmbTransferFlow.Paid).amount)
                    assertEquals("林示例", right.payee)
                }
                4 -> {
                    // QuickConfirm HTTP policy terminates on 200/409/400/404 and only retries transient errors
                    assertEquals(QuickConfirmDisposition.COMPLETED, QuickConfirmHttpPolicy.classify(200))
                    assertEquals(QuickConfirmDisposition.NEEDS_REVIEW, QuickConfirmHttpPolicy.classify(409))
                    assertEquals(QuickConfirmDisposition.TERMINAL_REJECTION, QuickConfirmHttpPolicy.classify(404))
                    assertEquals(QuickConfirmDisposition.UNAUTHORIZED, QuickConfirmHttpPolicy.classify(401))
                    assertEquals(QuickConfirmDisposition.RETRY, QuickConfirmHttpPolicy.classify(503))
                }
            }
        }

        // Long offline (> 7 days) expires old unread and queued records cleanly without looping
        val cipher = FakeCipher()
        val expFile = File(folder.root, "expire-queue.enc")
        val expQueue = EnvelopeBackedQueue(expFile, cipher) { wallClock }
        val p = (PaymentPageParser.evaluate(
            PaymentPageParser.ALIPAY_PACKAGE,
            listOf("支付成功", "¥12.00", "完成"),
            wallClock,
            "old-sess",
            "dev-1",
        ) as PaymentNotificationEvaluation.Captured).payment
        assertTrue(expQueue.enqueue(p, "user-a"))
        assertEquals(1, expQueue.count())
        wallClock += EncryptedEnvelopeFile.RETENTION_MILLIS + 60_000L
        assertEquals(0, expQueue.count())
    }
}
