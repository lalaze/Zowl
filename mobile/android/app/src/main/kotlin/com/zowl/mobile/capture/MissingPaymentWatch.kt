package com.zowl.mobile.capture

class MissingPaymentWatch(private val now: () -> Long) {
    private data class Checkout(val platform: String, val owner: String, val at: Long)
    private data class Signal(val platform: String, val owner: String, val windowId: Int, val paidNotice: Boolean)

    private var checkout: Checkout? = null
    private var last: Signal? = null
    private var dueAt: Long? = null

    fun checkout(platform: String, owner: String) {
        checkout = Checkout(platform, owner, now())
    }

    fun start(platform: String, owner: String, windowId: Int, paidNotice: Boolean): Boolean {
        val signal = Signal(platform, owner, windowId, paidNotice)
        if (last == signal) return false
        if (paidNotice) {
            val recent = checkout ?: return false
            if (recent.owner != owner || recent.platform != platform || now() - recent.at > CHECKOUT_WINDOW) return false
            checkout = null
        }
        last = signal
        dueAt = now() + GRACE
        return true
    }

    fun cancel(platform: String) {
        if (last?.platform == platform) dueAt = null
        if (checkout?.platform == platform) checkout = null
    }

    fun captured(owner: String) {
        if (last?.owner == owner) dueAt = null
        if (checkout?.owner == owner) checkout = null
    }

    fun takeDue(owner: String?, hasAmount: (String) -> Boolean): String? {
        val due = dueAt ?: return null
        if (now() < due) return null
        dueAt = null
        val signal = last ?: return null
        if (signal.owner != owner || (!signal.paidNotice && !hasAmount(signal.platform))) return null
        return signal.platform
    }

    companion object {
        const val GRACE = 15_000L
        private const val CHECKOUT_WINDOW = 90_000L
    }
}
