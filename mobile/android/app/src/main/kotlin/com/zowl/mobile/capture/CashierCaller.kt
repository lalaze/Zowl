package com.zowl.mobile.capture

/**
 * Remembers a known app that just opened Alipay's or WeChat's cashier, so a payment captured
 * from that cashier without a merchant label on screen still carries the app's merchant name.
 * Package names only, in memory only.
 */
class CashierCaller(
    ownPackage: String = OWN_PACKAGE,
    private val now: () -> Long,
    private val callers: Map<String, String> = CALLERS,
) {
    data class Handoff(val packageName: String, val merchantName: String)

    private sealed interface State {
        data object Idle : State
        data class Front(val caller: Handoff) : State
        data class Active(val platform: String, val caller: Handoff, val since: Long) : State
    }

    private val ignored = setOf(ownPackage, SYSTEM_UI_PACKAGE, ANDROID_PACKAGE)
    private var state: State = State.Idle

    /**
     * Fed every TYPE_WINDOW_STATE_CHANGED event's package, plus its capture platform when the
     * package is a capture source.
     */
    fun onWindowState(packageName: String, platform: String?) {
        if (packageName in ignored) return
        val merchant = callers[packageName]
        if (merchant != null) {
            state = State.Front(Handoff(packageName, merchant))
            return
        }
        if (platform != null && platform in WALLET_PLATFORMS) {
            state = when (val current = state) {
                is State.Front -> State.Active(platform, current.caller, now())
                is State.Active -> if (current.platform == platform) current else State.Idle
                State.Idle -> State.Idle
            }
            return
        }
        state = State.Idle
    }

    /**
     * Returns the caller when the handoff is for [platform] and still fresh, and clears it. A payment
     * made long after the wallet opened (the user stayed in WeChat after sharing from a shop app)
     * is not the caller's.
     */
    fun takeHandoff(platform: String): Handoff? {
        val current = state as? State.Active ?: return null
        if (current.platform != platform) return null
        state = State.Idle
        return current.caller.takeIf { now() - current.since <= HANDOFF_WINDOW }
    }

    fun clear() {
        state = State.Idle
    }

    companion object {
        const val OWN_PACKAGE = "com.zowl.mobile"
        private const val SYSTEM_UI_PACKAGE = "com.android.systemui"
        private const val ANDROID_PACKAGE = "android"
        private val WALLET_PLATFORMS = setOf("alipay", "wechat")
        const val HANDOFF_WINDOW = 120_000L

        val CALLERS: Map<String, String> = mapOf(
            "com.mcdonalds.gma.cn" to "麦当劳",
            "com.sankuai.meituan" to "美团",
            "me.ele" to "饿了么",
        )
    }
}
