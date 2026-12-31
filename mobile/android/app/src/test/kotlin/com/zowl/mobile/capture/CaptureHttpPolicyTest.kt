package com.zowl.mobile.capture

import org.junit.Assert.assertEquals
import org.junit.Test

class CaptureHttpPolicyTest {
    @Test fun anUnauthorizedUploadOnlyPausesTheSessionThatSentIt() {
        val sent = CaptureSession("https://example.invalid", "old", "owner")
        assertEquals(true, sent.shouldPauseAfterUnauthorized(sent.copy()))
        assertEquals(false, sent.shouldPauseAfterUnauthorized(sent.copy(token = "new")))
        assertEquals(false, sent.shouldPauseAfterUnauthorized(sent.copy(userId = "other")))
        assertEquals(false, sent.shouldPauseAfterUnauthorized(null))
    }

    @Test fun retriesPreserveThePaymentAndLetNewerEventsGoFirst() {
        val payment = CapturedPayment(
            "offline", "taobao", "com.taobao.taobao", "2026-01-01T00:00:00Z",
            "taobao_payment_page_v1", 1, "b".repeat(64), 9000, 1200, null,
            OrderContext(listOf(OrderContextPage("node", listOf("sample")))),
        )
        val accepted = payment.copy(idempotencyKey = "accepted")
        val next = payment.copy(idempotencyKey = "next")
        val queue = CaptureQueueSnapshot("owner", listOf(payment, accepted, next))
        val retry = queue.withoutOrderContext().afterUpload(setOf("accepted"), setOf("offline"))
        assertEquals("owner", retry.ownerUserId)
        assertEquals(listOf(next.copy(orderContext = null), payment.copy(orderContext = null)), retry.events)
    }

    @Test fun onlyAcknowledgedOrPermanentlyInvalidEventsLeaveTheQueue() {
        assertEquals(CaptureReceipt.RETRY, CaptureReceipt.from("rejected", "UNSUPPORTED_PARSER"))
        assertEquals(CaptureReceipt.RETRY, CaptureReceipt.from("rejected", "INVALID_EVENT"))
        assertEquals(CaptureReceipt.REJECTED, CaptureReceipt.from("rejected", "SOURCE_PACKAGE_MISMATCH"))
        assertEquals(CaptureReceipt.RETRY, CaptureReceipt.from("unknown", null))
        assertEquals(CaptureReceipt.ACKNOWLEDGED, CaptureReceipt.from("already_accepted", null))
        assertEquals(CaptureReceipt.ACKNOWLEDGED, CaptureReceipt.from("accepted", null))
    }

    @Test fun aLostReplyRecoversOnlyAutomaticOutcomes() {
        assertEquals(true, CaptureReceipt.showAutomatic("already_accepted", "AUTO_POSTED"))
        assertEquals(true, CaptureReceipt.showAutomatic("already_accepted", "AUTO_SKIPPED_DUPLICATE"))
        assertEquals(false, CaptureReceipt.showAutomatic("already_accepted", "SKIPPED_BY_USER"))
        assertEquals(false, CaptureReceipt.showAutomatic("accepted", "IMPORTED"))
        assertEquals(true, CaptureReceipt.showAutomatic("accepted", null))
    }

    @Test
    fun captureUploadRetainsProtocolErrorsAndRetriesOnlyTransientFailures() {
        assertEquals(
            CaptureUploadDisposition.ACCEPT_RESPONSE,
            CaptureUploadHttpPolicy.classify(201),
        )
        assertEquals(
            CaptureUploadDisposition.UNAUTHORIZED,
            CaptureUploadHttpPolicy.classify(401),
        )
        listOf(400, 403, 409, 422).forEach {
            assertEquals(
                CaptureUploadDisposition.PROTOCOL_ERROR,
                CaptureUploadHttpPolicy.classify(it),
            )
        }
        listOf(408, 429, 500, 503).forEach {
            assertEquals(
                CaptureUploadDisposition.RETRY,
                CaptureUploadHttpPolicy.classify(it),
            )
        }
    }

    @Test
    fun quickConfirmSeparatesReviewAuthTerminalAndRetryResponses() {
        assertEquals(
            QuickConfirmDisposition.COMPLETED,
            QuickConfirmHttpPolicy.classify(200),
        )
        assertEquals(
            QuickConfirmDisposition.NEEDS_REVIEW,
            QuickConfirmHttpPolicy.classify(409),
        )
        assertEquals(
            QuickConfirmDisposition.UNAUTHORIZED,
            QuickConfirmHttpPolicy.classify(401),
        )
        listOf(400, 403, 404, 422).forEach {
            assertEquals(
                QuickConfirmDisposition.TERMINAL_REJECTION,
                QuickConfirmHttpPolicy.classify(it),
            )
        }
        listOf(408, 429, 500, 503).forEach {
            assertEquals(
                QuickConfirmDisposition.RETRY,
                QuickConfirmHttpPolicy.classify(it),
            )
        }
    }
}
