package com.zowl.mobile.capture

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class CashierCallerTest {
    private var clock = 0L
    private val caller = CashierCaller(now = { clock })

    private fun window(packageName: String) {
        caller.onWindowState(packageName, PaymentPageParser.platform(packageName))
    }

    private fun take(platform: String) = caller.takeHandoff(platform)?.merchantName

    @Test
    fun callerAppOpeningAlipayNamesThePaymentOnce() {
        window("com.mcdonalds.gma.cn")
        window(PaymentPageParser.ALIPAY_PACKAGE)
        window(PaymentPageParser.ALIPAY_PACKAGE)
        assertEquals("麦当劳", take("alipay"))
        assertNull(take("alipay"))
        // Later Alipay windows do not revive the consumed handoff.
        window(PaymentPageParser.ALIPAY_PACKAGE)
        assertNull(take("alipay"))
    }

    @Test
    fun meituanAndElemeNameAlipayAndWechatPayments() {
        window("com.sankuai.meituan")
        window(PaymentPageParser.ALIPAY_PACKAGE)
        assertEquals("美团", take("alipay"))

        window("me.ele")
        window(PaymentPageParser.WECHAT_PACKAGE)
        assertEquals("饿了么", take("wechat"))
    }

    @Test
    fun systemAndOwnPackageWindowsDoNotBreakTheHandoff() {
        window("com.mcdonalds.gma.cn")
        window("com.android.systemui")
        window("android")
        window(CashierCaller.OWN_PACKAGE)
        window(PaymentPageParser.ALIPAY_PACKAGE)
        window("com.android.systemui")
        window(CashierCaller.OWN_PACKAGE)
        window(PaymentPageParser.ALIPAY_PACKAGE)
        assertEquals("麦当劳", take("alipay"))
    }

    @Test
    fun unrelatedAppOrLauncherBetweenAppsProducesNoCallerMerchant() {
        window("com.example.bank")
        window("com.android.launcher")
        window(PaymentPageParser.ALIPAY_PACKAGE)
        window(PaymentPageParser.ALIPAY_PACKAGE)
        assertNull(take("alipay"))

        window("com.mcdonalds.gma.cn")
        window("com.android.launcher")
        window(PaymentPageParser.ALIPAY_PACKAGE)
        assertNull(take("alipay"))

        window("com.mcdonalds.gma.cn")
        window(PaymentPageParser.TAOBAO_PACKAGE)
        window(PaymentPageParser.ALIPAY_PACKAGE)
        assertNull(take("alipay"))
    }

    @Test
    fun handoffAppliesOnlyToTheWalletPlatformThatOpened() {
        window("com.mcdonalds.gma.cn")
        window(PaymentPageParser.ALIPAY_PACKAGE)
        assertNull(take("wechat"))
        assertEquals("麦当劳", take("alipay"))

        // Switching from one wallet platform to the other drops the handoff.
        window("com.sankuai.meituan")
        window(PaymentPageParser.ALIPAY_PACKAGE)
        window(PaymentPageParser.WECHAT_PACKAGE)
        assertNull(take("wechat"))
        assertNull(take("alipay"))
    }

    @Test
    fun returningToACallerDropsThePreviousHandoff() {
        window("com.mcdonalds.gma.cn")
        window(PaymentPageParser.ALIPAY_PACKAGE)
        window("com.sankuai.meituan")
        assertNull(take("alipay"))
        window(PaymentPageParser.ALIPAY_PACKAGE)
        assertEquals("美团", take("alipay"))
    }

    @Test
    fun aPaymentLongAfterTheWalletOpenedIsNotTheCallers() {
        window("com.sankuai.meituan")
        window(PaymentPageParser.WECHAT_PACKAGE)
        clock += CashierCaller.HANDOFF_WINDOW + 1
        window(PaymentPageParser.WECHAT_PACKAGE)
        assertNull(take("wechat"))

        window("com.mcdonalds.gma.cn")
        window(PaymentPageParser.ALIPAY_PACKAGE)
        clock += CashierCaller.HANDOFF_WINDOW
        assertEquals("麦当劳", take("alipay"))
    }

    @Test
    fun merchantPrecedencePrefersPupuThenPageMerchantThenCaller() {
        assertEquals("朴朴", PaymentPageParser.merchantName("alipay", shown = "山岚咖啡", pupuOrderWaits = true, caller = "麦当劳"))
        assertEquals("朴朴", PaymentPageParser.merchantName("wechat", shown = null, pupuOrderWaits = true, caller = "美团"))
        assertEquals("山岚咖啡", PaymentPageParser.merchantName("alipay", shown = "山岚咖啡", pupuOrderWaits = false, caller = "麦当劳"))
        assertEquals("麦当劳", PaymentPageParser.merchantName("alipay", shown = null, pupuOrderWaits = false, caller = "麦当劳"))
        assertEquals("美团", PaymentPageParser.merchantName("wechat", shown = null, pupuOrderWaits = false, caller = "美团"))
        // WeChat spells out the same seller; category rules are learned on the app's own name.
        assertEquals("美团", PaymentPageParser.merchantName("wechat", shown = "美团平台商户", pupuOrderWaits = false, caller = "美团"))
        listOf("山岚咖啡", "小美团子甜品店").forEach {
            assertEquals(it, PaymentPageParser.merchantName("wechat", shown = it, pupuOrderWaits = false, caller = "美团"))
        }
        assertNull(PaymentPageParser.merchantName("taobao", shown = null, pupuOrderWaits = false, caller = "麦当劳"))
        assertEquals("朴朴", PaymentPageParser.merchantName("pupu", shown = null, pupuOrderWaits = false, caller = "麦当劳"))
    }
}
