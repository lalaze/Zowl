package com.zowl.mobile.capture

/** Short-lived evidence for two WeChat results that cannot be read from a single frame. */
class WechatPaymentFlow(private val now: () -> Long) {
    private var origin: Int? = null
    private var collection = false
    private var wallet: Int? = null
    private var protectedAt: Long? = null
    private var transferAmount: String? = null
    private var startedAt = 0L

    fun onScreen(windowId: Int, className: String) {
        val source = origin
        if (source != null && now() - startedAt <= FLOW_TIMEOUT) {
            if (className == "com.tencent.mm.framework.app.UIPageFragmentActivity" && windowId > source &&
                (wallet == null || wallet == windowId)) {
                if (wallet != windowId) protectedAt = null
                wallet = windowId
                return
            }
            if (collection && windowId == source && className == LITE) {
                wallet = null
                return
            }
        }
        clear()
        if (windowId >= 0 && (className == LITE || className == REMITTANCE)) {
            origin = windowId
            collection = className == LITE
            startedAt = now()
        }
    }

    fun onProtected(windowId: Int) {
        if (wallet == windowId) protectedAt = now()
    }

    fun clear() {
        origin = null
        collection = false
        wallet = null
        protectedAt = null
        transferAmount = null
    }

    private fun recentCheck(): Boolean {
        val at = protectedAt ?: return false
        return now() - at <= RESULT_TIMEOUT && now() - startedAt <= FLOW_TIMEOUT
    }

    fun isCollectionReturn(windowId: Int) =
        collection && origin == windowId && wallet == null && recentCheck()

    fun parse(windowId: Int, text: String): PaymentOcrText.Fields {
        if (!collection && origin == windowId && wallet == null) {
            transferAmount = PaymentOcrText.singleAmount(text)
            startedAt = now()
        }
        val fields = PaymentOcrText.parse(text, collectionReturn = isCollectionReturn(windowId))
        val amount = transferAmount ?: return fields
        if (wallet != windowId || !recentCheck() || fields.warning != "missing_amount") return fields
        // A decimal without a legible currency symbol is usable only when it agrees with the input.
        val decimal = resultDecimal.findAll(text).singleOrNull()?.value ?: return fields
        return if (decimal == amount) fields.copy(amount = amount, warning = null) else fields
    }

    private companion object {
        const val LITE = "com.tencent.mm.plugin.lite.ui.WxaLiteAppLiteUI"
        const val REMITTANCE = "com.tencent.mm.plugin.remittance.ui.RemittanceUI"
        const val FLOW_TIMEOUT = 120_000L
        const val RESULT_TIMEOUT = 5_000L
        val resultDecimal = Regex("(?<![0-9.,])[0-9]+\\.[0-9]{2}(?![0-9.,])")
    }
}
