package com.zowl.mobile.capture

import org.junit.Assert.assertEquals
import org.junit.Test

class CaptureHttpPolicyTest {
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
