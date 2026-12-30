package com.zowl.mobile.capture

/** Short-lived evidence for WeChat results that cannot be read from a single frame. */
class WechatPaymentFlow(private val now: () -> Long) {
    private class Collection { var captured = false }

    private var origin: Int? = null
    private var collection: Collection? = null
    private var wallet: Int? = null
    private var protectedAt: Long? = null
    private var transferAmount: String? = null
    private var startedAt = 0L
    private var misreadSign: Pair<Int, String>? = null

    fun onScreen(windowId: Int, className: String) {
        val source = origin
        if (source != null && now() - startedAt <= FLOW_TIMEOUT) {
            if (className == "com.tencent.mm.framework.app.UIPageFragmentActivity" && windowId > source &&
                (wallet == null || wallet == windowId)) {
                if (wallet != windowId) protectedAt = null
                wallet = windowId
                return
            }
            if (collection != null && windowId == source && className == LITE) {
                wallet = null
                return
            }
        }
        // The same window may report again between its two reads.
        val sameWindow = misreadSign?.takeIf { it.first == windowId }
        clear()
        misreadSign = sameWindow
        if (windowId >= 0 && (className == LITE || className == REMITTANCE)) {
            origin = windowId
            if (className == LITE) collection = Collection()
            startedAt = now()
        }
    }

    fun onProtected(windowId: Int) {
        if (wallet == windowId) protectedAt = now()
        if (misreadSign?.first == windowId) misreadSign = null
    }

    fun onCaptured() {
        collection?.captured = true
        clear()
    }

    fun clear() {
        origin = null
        collection = null
        wallet = null
        protectedAt = null
        transferAmount = null
        misreadSign = null
    }

    private fun recentCheck(): Boolean {
        val at = protectedAt ?: return false
        return now() - at <= RESULT_TIMEOUT && now() - startedAt <= FLOW_TIMEOUT
    }

    /**
     * Whether the active window [windowId] is the collection card, back after its protected check.
     * It is in front before WeChat announces its Activity again, so [wallet] may still be set; the
     * closing check can also report once more, so this only looks and changes nothing.
     */
    fun isCollectionReturn(windowId: Int) = collection != null && origin == windowId && recentCheck()

    fun read(windowId: Int) = Read(windowId)

    /** The wallet and its returning card can both finish after another screen clears the flow. */
    inner class Read(private val windowId: Int) {
        private val card = collection?.takeIf { windowId == origin || windowId == wallet }
        val collectionReturn = isCollectionReturn(windowId)
        // This read can finish after another screen has cleared the flow.
        private val earlierSign = misreadSign?.takeIf { it.first == windowId }

        fun parse(text: String): PaymentOcrText.Fields = withPayee(text, withMisreadSign(windowId, text, earlierSign,
            if (collectionReturn) PaymentOcrText.parse(text, collectionReturn = true)
            else parsePayment(windowId, text)))

        /** Consume only this payment. A later one may already be in progress. */
        fun claim(): Boolean {
            if (card != null) {
                if (card.captured) return false
                card.captured = true
                if (card === collection) clear()
            } else if (windowId == origin || windowId == wallet) {
                clear()
            }
            return true
        }
    }

    private fun parsePayment(windowId: Int, text: String): PaymentOcrText.Fields {
        if (collection == null && origin == windowId && wallet == null) {
            transferAmount = PaymentOcrText.singleAmount(text)
            startedAt = now()
        }
        val fields = PaymentOcrText.parse(text)
        val amount = transferAmount ?: return fields
        if (wallet != windowId || !recentCheck() || fields.warning != "missing_amount") return fields
        // A decimal without a legible currency symbol is usable only when it agrees with the input.
        val decimal = resultDecimal.findAll(text).singleOrNull()?.value ?: return fields
        return if (decimal == amount) fields.copy(amount = amount, warning = null) else fields
    }

    /**
     * A success page whose yen sign OCR keeps reading as something else. Two reads of the window in
     * a row must agree on the number. A page with a recognised amount, even one that is not usable
     * such as zero, and a transfer whose typed amount is known, are left to their own rules.
     */
    private fun withMisreadSign(windowId: Int, text: String, earlier: Pair<Int, String>?,
        fields: PaymentOcrText.Fields): PaymentOcrText.Fields {
        val amount = if (fields.warning == "missing_amount" && fields.amounts == 0 && transferAmount == null) {
            PaymentOcrText.amountWithMisreadSign(text)
        } else null
        val agreed = amount != null && amount == earlier?.second
        when {
            amount != null && !agreed -> misreadSign = windowId to amount
            // Another window's late read says nothing about this one.
            misreadSign?.first == windowId -> misreadSign = null
        }
        return if (agreed) fields.copy(amount = amount, warning = null) else fields
    }

    private fun withPayee(text: String, fields: PaymentOcrText.Fields): PaymentOcrText.Fields {
        if (fields.merchant != null || fields.warning != null || fields.amount == null) return fields
        return fields.copy(merchant = PaymentOcrText.unlabelledPayee(text, fields.amount))
    }

    private companion object {
        const val LITE = "com.tencent.mm.plugin.lite.ui.WxaLiteAppLiteUI"
        const val REMITTANCE = "com.tencent.mm.plugin.remittance.ui.RemittanceUI"
        const val FLOW_TIMEOUT = 120_000L
        const val RESULT_TIMEOUT = 5_000L
        val resultDecimal = Regex("(?<![0-9.,])[0-9]+\\.[0-9]{2}(?![0-9.,])")
    }
}
