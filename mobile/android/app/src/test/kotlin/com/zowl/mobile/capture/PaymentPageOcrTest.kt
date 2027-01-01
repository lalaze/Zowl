package com.zowl.mobile.capture

import org.junit.Assert.*
import org.junit.Test

class PaymentPageOcrTest {
    @Test fun transferNeedsTheSameAmountOnTheEntryAndTheCleanSuccessFrame() {
        var now = 0L
        val flow = WechatPaymentFlow { now }
        flow.onScreen(10, "com.tencent.mm.plugin.remittance.ui.RemittanceUI")
        flow.read(10).parse("转账\n￥12")
        flow.onScreen(12, paymentCode)
        val result = "支付成功\n待甲确认收款\n图标12.00\n完成"
        assertNull(flow.read(12).parse(result).amount)
        flow.onProtected(12)
        assertNull(flow.read(12).parse("转账\n支付成功\n￥12.00\n图标12.00").amount)
        assertNull(flow.read(12).parse(result.replace("12.00", "13.00")).amount)
        assertNull(flow.read(12).parse("$result\n图标1.00").amount)
        assertNull(flow.read(12).parse(result.replace("支付成功", "支付失败")).amount)
        assertNull(flow.read(12).parse("$result\n交易详情").amount)
        assertNull(flow.read(13).parse(result).amount)
        val fields = flow.read(12).parse(result)
        assertEquals("12.00", fields.amount)
        assertEquals("甲", fields.merchant)
        assertNull(fields.warning)
        val delayed = flow.read(12)
        now += 6_000
        assertNull(delayed.parse(result).amount)
    }

    @Test fun editedOrUnrelatedTransferCannotSupplyAnEarlierAmount() {
        val flow = WechatPaymentFlow { 0L }
        flow.onScreen(10, "com.tencent.mm.plugin.remittance.ui.RemittanceUI")
        flow.read(10).parse("转账\n￥12")
        flow.read(10).parse("转账\n￥13")
        flow.onScreen(12, paymentCode)
        flow.onProtected(12)
        assertNull(flow.read(12).parse("支付成功\n图标12.00").amount)
        val delayed = flow.read(12)
        flow.onScreen(14, launcher)
        assertNull(delayed.parse("支付成功\n图标13.00").amount)
    }

    @Test fun aPaymentCodeResultWhoseYenSignIsMisreadCountsOnItsSecondRead() {
        val flow = WechatPaymentFlow { 0L }
        flow.onScreen(7, paymentCode)
        flow.onScreen(9, liteResult)
        val page = "支付成功\n山岚咖啡\n羊12.80\n完成"
        assertEquals("missing_amount", flow.read(9).parse(page).warning)
        val fields = flow.read(9).parse(page)
        assertEquals("12.80", fields.amount)
        assertNull(fields.warning)
    }

    @Test fun aWechatResultNamesTheSellerOnTheLineBetweenItsHeadingAndTheAmount() {
        val flow = WechatPaymentFlow { 0L }
        fun merchant(page: String) = flow.read(9).parse(page).also { assertEquals(page, "12.80", it.amount) }.merchant
        // A payment code, a mini-program and an app that opened WeChat's cashier; OCR may drop the yen sign.
        assertEquals("山岚咖啡", merchant("O支付成功\n山岚咖啡\n12.80\n完成"))
        assertEquals("山岚平台商户", merchant("支付成功\n山岚平台商户\n12.80\n返回商家"))
        assertEquals("Shanlan Coffee", merchant("0支付成功\nShanlan Coffee\n¥12.80\n返回商家"))
        assertEquals("山岚咖啡", merchant("支付成功\n山岚咖啡\n¥ 12.80\n付款方式\n完成"))
        // The seller is a fact only when that place holds one line, and that line is a name.
        listOf("支付成功\n12.80\n完成", "支付成功\n山岚咖啡\n会员日\n12.80\n完成", "支付成功\n12.80\n山岚咖啡\n完成",
            "支付成功\n实付金额\n12.80\n完成", "支付成功\n付款方式\n12.80\n完成", "支付成功\n10:30\n12.80\n完成",
            "支付成功\nY\n12.80\n完成", "支付成功\n待甲确认 收款>\n12.80\n完成",
            "支付成功\n会员日\n满112.80可用\n¥12.80\n完成",
            "支付成功\n${"山".repeat(121)}\n12.80\n完成").forEach { assertNull(it, merchant(it)) }
    }

    @Test fun aSellerNextToAMisreadYenSignIsKept() {
        val flow = WechatPaymentFlow { 0L }
        val page = "支付成功\n山岚咖啡\n羊12.80\n完成"
        assertNull(flow.read(9).parse(page).merchant)
        assertEquals("山岚咖啡", flow.read(9).parse(page).merchant)
    }

    @Test fun aMisreadYenSignNeedsTwoAgreeingReadsOfTheSameWindow() {
        val flow = WechatPaymentFlow { 0L }
        fun read(windowId: Int, line: String) = flow.read(windowId).parse("支付成功\n$line\n完成").amount
        assertNull(read(9, "羊12.80"))
        assertNull(read(9, "羊12.60"))
        assertNull(read(10, "羊12.60"))
        assertNull(read(9, "羊12.60"))
        assertNull(read(9, ""))
        assertNull(read(9, "羊12.60"))
        flow.onScreen(13, launcher)
        assertNull(read(9, "羊12.60"))
        assertEquals("12.60", read(9, "半12.60"))
        // A frame that shows the sign needs no second read.
        assertEquals("12.60", read(11, "¥12.60"))
    }

    @Test fun aPageWithARecognisedAmountOrOtherMeaningNeverFallsBackToAMisreadSign() {
        val flow = WechatPaymentFlow { 0L }
        listOf("实付0元\n羊12.80", "¥0\n羊12.80", "¥999999999999\n羊12.80", "退款\n羊12.80",
            "当前状态\n羊12.80", "¥5\n羊12.80").forEach { lines ->
            repeat(3) { assertNotEquals(lines, "12.80", flow.read(9).parse("支付成功\n$lines\n完成").amount) }
        }
    }

    @Test fun aPasswordPageOrAFinishedPaymentStartsTheTwoReadsAgain() {
        val flow = WechatPaymentFlow { 0L }
        val page = "支付成功\n羊12.80\n完成"
        fun amount() = flow.read(9).parse(page).amount
        assertNull(amount())
        flow.onProtected(9)
        assertNull(amount())
        assertEquals("12.80", amount())
        assertTrue(flow.read(9).claim())
        assertNull(amount())
    }

    @Test fun anotherWindowsLateReadOrARepeatedWindowStateKeepsTheFirstRead() {
        val flow = WechatPaymentFlow { 0L }
        val page = "支付成功\n羊12.80\n完成"
        val late = flow.read(8)
        assertNull(flow.read(9).parse(page).amount)
        assertNull(late.parse("").amount)
        flow.onScreen(9, paymentCode)
        val second = flow.read(9)
        // Leaving while the second read is still being recognised does not lose it.
        flow.onScreen(13, launcher)
        assertEquals("12.80", second.parse(page).amount)
        assertNull(flow.read(9).parse(page).amount)
    }

    @Test fun aMisreadSignYieldsOnePaymentHoweverOftenItsPageIsReread() {
        val flow = WechatPaymentFlow { 0L }
        val sessions = PaymentPageOcrSessions { 0L }
        flow.onScreen(9, liteResult)
        val generations = (1..6).mapNotNull {
            val read = flow.read(9)
            PaymentPageOcrFacts.amountMinor(read.parse("支付成功\n羊12.80\n完成"))
                ?.let { sessions.onSuccessPage(9, it) }?.also { read.claim() }
        }
        assertEquals(listOf(0), generations)
    }

    @Test fun aTransferStillNeedsItsTypedAmountWhenTheYenSignIsMisread() {
        val flow = WechatPaymentFlow { 0L }
        fun transfer(typed: String) {
            flow.onScreen(10, "com.tencent.mm.plugin.remittance.ui.RemittanceUI")
            flow.read(10).parse("转账\n$typed")
            flow.onScreen(12, paymentCode)
            flow.onProtected(12)
        }
        val result = "支付成功\n待甲确认收款\n羊12.00\n完成"
        transfer("￥13")
        repeat(3) { assertNull(flow.read(12).parse(result).amount) }
        flow.clear()
        // Nothing typed was read, so there is nothing to disagree with.
        transfer("")
        assertNull(flow.read(12).parse(result).amount)
        assertEquals("12.00", flow.read(12).parse(result).amount)
    }

    private fun candidate(text: String, windowId: Int = 7, generation: Int = 0, boot: Int = 3) =
        PaymentPageOcrFacts.candidate(PaymentOcrText.parse(text), text, "wechat", "com.tencent.mm",
            "install-1", boot, windowId, generation, 1_800_000_000_000)

    private val collectionPage = "甲发起的群收款\n每份金额￥7.00\n已支付￥7.00\n1人已支付\n乙\n已支付￥7.00"

    @Test fun activeCollectionOriginIsReadableBeforeItsWindowState() {
        var now = 0L
        val flow = WechatPaymentFlow { now }
        val sessions = PaymentPageOcrSessions { now }
        flow.onScreen(10, liteResult)
        assertFalse(flow.isCollectionReturn(10))
        val beforePassword = flow.read(10)
        now += 3_000
        flow.onScreen(12, paymentCode)
        assertFalse(flow.isCollectionReturn(10))
        flow.onProtected(12)
        now += 420
        sessions.start(12, alongside = true) // The closing password window never answers.
        now += 30
        assertFalse(flow.isCollectionReturn(13))
        assertFalse(flow.isCollectionReturn(12))
        assertTrue(flow.isCollectionReturn(10))
        assertNotNull(sessions.start(10, wechatLite = true, alongside = true))
        val read = flow.read(10)
        assertNull(beforePassword.parse(collectionPage).amount)
        now += 100
        flow.onScreen(12, paymentCode) // The closing window reports once more.
        assertTrue(flow.isCollectionReturn(10))
        now += 170
        flow.onScreen(10, liteResult)
        now += 390
        flow.onScreen(13, launcher)
        val fields = read.parse(collectionPage)
        val generation = sessions.onSuccessPage(10, PaymentPageOcrFacts.amountMinor(fields)!!)!!
        val payment = PaymentPageOcrFacts.candidate(fields, collectionPage, "wechat", "com.tencent.mm",
            "install-1", 3, 10, generation, now)
        assertEquals(700L, payment?.amountMinor)
        assertNull(sessions.onSuccessPage(10, 700L))
    }

    @Test fun collectionReadCanFinishAfterTheLauncherReplacesTheReturnPage() {
        val flow = WechatPaymentFlow { 0L }
        flow.onScreen(10, liteResult)
        flow.onScreen(12, paymentCode)
        flow.onProtected(12)
        flow.onScreen(10, liteResult)
        val read = flow.read(10)
        flow.onScreen(13, launcher)
        val fields = read.parse(collectionPage)
        assertEquals("7.00", fields.amount)
        assertNull(fields.warning)
    }

    @Test fun aCancelledCollectionDoesNotUseAnotherMembersPaidLine() {
        var now = 0L
        val flow = WechatPaymentFlow { now }
        flow.onScreen(10, liteResult)
        flow.onScreen(12, paymentCode)
        flow.onProtected(12)
        assertTrue(flow.isCollectionReturn(10))
        val cancelled = collectionPage.replaceFirst("已支付￥7.00", "待支付￥7.00")
        assertNull(flow.read(10).parse(cancelled).amount)
        assertEquals("heading=true memberCounts=true ownPaid=false share=true",
            PaymentOcrText.collectionShape(cancelled))
        assertEquals("heading=true memberCounts=true ownPaid=true share=true",
            PaymentOcrText.collectionShape(collectionPage.replaceFirst("7.00", "8.00")))
        now += 5_001
        assertFalse(flow.isCollectionReturn(10))
    }

    @Test fun collectionAndWalletCanOnlyClaimOnePaymentInEitherOrder() {
        for (cardFirst in listOf(true, false)) {
            val flow = WechatPaymentFlow { 0L }
            flow.onScreen(10, liteResult)
            flow.onScreen(12, paymentCode)
            flow.onProtected(12)
            val wallet = flow.read(12)
            val card = flow.read(10)
            flow.onScreen(13, launcher)
            flow.onScreen(20, liteResult)
            flow.onScreen(22, paymentCode)
            flow.onProtected(22)
            assertTrue((if (cardFirst) card else wallet).claim())
            assertFalse((if (cardFirst) wallet else card).claim())
            assertTrue(flow.isCollectionReturn(20))
            val next = flow.read(20)
            flow.onCaptured() // The node parser recorded this payment first.
            assertFalse(next.claim())
        }
    }

    @Test fun hungWindowDoesNotBlockTheReturnOrTakeOverItsRereads() {
        var now = 0L
        val sessions = PaymentPageOcrSessions { now }
        val password = sessions.start(12, alongside = true)!!
        now += 30
        val first = sessions.start(10, alongside = true)
        assertNotNull(first)
        now += 4_970
        assertFalse(sessions.finish(password))
        assertNull(sessions.start(10, alongside = true))
        now += 30
        assertNotNull(sessions.start(10, alongside = true))
        assertFalse(sessions.current(first!!))
    }

    @Test fun aHungWindowShowingAgainDoesNotEndTheRereadsOfTheReturn() {
        var now = 0L
        val sessions = PaymentPageOcrSessions { now }
        sessions.start(12, alongside = true)
        now += 30
        val first = sessions.start(10, alongside = true)!!
        now += 70
        assertNull(sessions.start(12, alongside = true))
        now += 50
        assertTrue(sessions.finish(first))
        // Nothing of the returned page is being read now, so a missed look may be retried.
        assertFalse(sessions.readingActiveWindow())
    }

    @Test fun anotherWindowCanStartWithoutLosingTheFirstSuccess() {
        val sessions = PaymentPageOcrSessions { 0L }
        val first = sessions.start(10, alongside = true)!!
        val second = sessions.start(12, alongside = true)
        assertNotNull(second)
        assertTrue(sessions.current(first))
        assertTrue(sessions.finish(second!!))
        assertFalse(sessions.finish(first))
    }

    @Test fun onlyLatestWindowKeepsItsScheduledWaitWhenAnOlderReadFinishes() {
        var now = 0L
        val sessions = PaymentPageOcrSessions { now }
        val first = sessions.start(10, alongside = true)!!
        assertTrue(sessions.finish(first))
        val other = sessions.start(12, alongside = true)!!
        now += 100
        var wait = 0L
        assertNull(sessions.start(10, alongside = true) { wait = it })
        assertEquals(300L, wait)
        assertFalse(sessions.finish(other))
    }

    @Test fun cancelInvalidatesAllReadsEvenIfTheSameWindowIsReadAgain() {
        val sessions = PaymentPageOcrSessions { 0L }
        val first = sessions.start(10, alongside = true)!!
        val second = sessions.start(12, alongside = true)!!
        sessions.clear()
        val next = sessions.start(10, alongside = true)!!
        assertFalse(sessions.current(first))
        assertFalse(sessions.current(second))
        assertFalse(sessions.finish(first))
        assertTrue(sessions.current(next))
    }

    @Test fun aShoppingCashiersSuccessFrameSettlesBeforeTheResultPageIsRead() {
        var now = 0L
        val sessions = PaymentPageOcrSessions { now }
        val cashier = sessions.start(41)!!
        now += 100
        assertNull(sessions.start(42))
        assertNull(sessions.start(43, alongside = true))
        // The cashier keeps the turn, so its end still schedules the next look.
        assertTrue(sessions.finish(cashier))
        val result = sessions.start(42)!!
        now += 5_000
        // One that never answers gives way, and its late answer no longer counts.
        assertNotNull(sessions.start(44))
        assertFalse(sessions.current(result))
    }

    @Test fun aCapturedPaymentEndsItsFlow() {
        val card = WechatPaymentFlow { 0L }
        card.onScreen(10, liteResult)
        card.onScreen(12, paymentCode)
        card.onProtected(12)
        assertTrue(card.read(10).claim())
        assertFalse(card.isCollectionReturn(10))

        val transfer = WechatPaymentFlow { 0L }
        transfer.onScreen(10, "com.tencent.mm.plugin.remittance.ui.RemittanceUI")
        transfer.read(10).parse("转账\n￥12")
        transfer.onScreen(12, paymentCode)
        transfer.onProtected(12)
        val result = "支付成功\n待甲确认收款\n图标12.00\n完成"
        assertEquals("12.00", transfer.read(12).parse(result).amount)
        assertTrue(transfer.read(12).claim())
        assertNull(transfer.read(12).parse(result).amount)
    }

    @Test fun aGroupedTransferAmountAgreesWithItsResultHoweverEitherIsWritten() {
        for ((typed, shown, expected) in listOf(
            Triple("￥1,234.56", "图标1,234.56", "1234.56"),
            Triple("￥1234.56", "图标1,234.56", "1234.56"),
            Triple("￥1,234.56", "图标1,234.50", null),
            Triple("￥1,234.56", "图标12,34.56", null),
        )) {
            val flow = WechatPaymentFlow { 0L }
            flow.onScreen(10, "com.tencent.mm.plugin.remittance.ui.RemittanceUI")
            flow.read(10).parse("转账\n$typed")
            flow.onScreen(12, paymentCode)
            flow.onProtected(12)
            assertEquals("$typed $shown", expected, flow.read(12).parse("支付成功\n待甲确认收款\n$shown\n完成").amount)
        }
    }

    @Test fun onlyARecentReturnToTheSameLiteWindowCanConfirmAChatCollection() {
        var now = 0L
        val windows = WechatPaymentFlow { now }
        windows.onScreen(10, liteResult)
        now += 3_000
        windows.onScreen(12, paymentCode)
        assertFalse(windows.isCollectionReturn(10))
        windows.onProtected(12)
        now += 500
        windows.onScreen(10, liteResult)
        val page = "甲发起的群收款\n每份金额￥12.00\n已支付￥12.00\n1人已支付\n乙\n待支付￥12.00"
        assertEquals("12.00", windows.read(10).parse(page).amount)
        assertTrue(windows.isCollectionReturn(10))
        assertFalse(windows.isCollectionReturn(12))
        now += 6_000
        assertFalse(windows.isCollectionReturn(10))
        assertNull(windows.read(10).parse(page).amount)
    }

    @Test fun anotherWindowAnUnprotectedPageOrAPriorCaptureCannotConfirmACollection() {
        fun flow(protectedId: Int, captured: Boolean = false, interrupt: Boolean = false, result: Int = 10): Boolean {
            val windows = WechatPaymentFlow { 0L }
            windows.onScreen(10, liteResult)
            windows.onScreen(12, paymentCode)
            windows.onProtected(protectedId)
            if (captured) windows.clear()
            if (interrupt) windows.onScreen(13, launcher)
            windows.onScreen(result, liteResult)
            return windows.isCollectionReturn(result)
        }
        assertFalse(flow(99))
        assertFalse(flow(12, captured = true))
        assertFalse(flow(12, interrupt = true))
        assertFalse(flow(12, result = 15))
    }

    @Test fun pendingTransferPageBecomesAnExpenseToThePayeeUnderTheOcrIdentity() {
        val payment = candidate("O 支付成功\n待某某（昵称）确认收款\n¥1.00")!!
        assertEquals(100L, payment.amountMinor)
        assertEquals("某某（昵称）", payment.merchantName)
        assertEquals("wechat_payment_page_ocr_v1", payment.parserId)
        assertEquals(1, payment.parserVersion)
        assertEquals("com.tencent.mm", payment.sourcePackage)
        assertTrue(Regex("^[a-f0-9]{64}$").matches(payment.idempotencyKey))
        assertTrue(Regex("^[a-f0-9]{64}$").matches(payment.evidenceDigest))
        assertEquals(8_500, payment.confidenceBasisPoints)
        assertEquals(8_000, candidate("支付成功\n¥12.80")!!.confidenceBasisPoints)
    }

    @Test fun onlyOneUnambiguousAmountOnASuccessPageYieldsACandidate() {
        assertNull(candidate("支付成功\n¥1.00\n优惠¥2.00"))
        assertNull(candidate("支付成功\n完成"))
        assertNull(candidate("微信支付\n¥1.00"))
        assertNull(candidate("支付成功\n转账给某某\n¥1.00"))
        assertNull(candidate(""))
    }

    @Test fun identityIsStablePerWindowPageAndDistinctAcrossWindowsGenerationsAndBoots() {
        val text = "支付成功\n¥1.00"
        val key = candidate(text)!!.idempotencyKey
        assertEquals(key, candidate(text)!!.idempotencyKey) // a restart re-reading the same page
        assertEquals(key, candidate("O 支付成功\n¥ 1.00")!!.idempotencyKey) // not text-derived
        // A window id reused after a system restart must not collide with an older payment.
        assertNotEquals(key, candidate("支付成功\n¥9.99")!!.idempotencyKey)
        assertNotEquals(key, candidate(text, windowId = 8)!!.idempotencyKey)
        assertNotEquals(key, candidate(text, generation = 1)!!.idempotencyKey)
        assertNotEquals(key, candidate(text, boot = 4)!!.idempotencyKey)
    }

    @Test fun oneSuccessPageIsCapturedOnceAndRearmsOnlyAfterTwoOtherReads() {
        var time = 0L
        val sessions = PaymentPageOcrSessions { time }
        assertEquals(0, sessions.onSuccessPage(7, 100))
        assertNull(sessions.onSuccessPage(7, 100))
        assertNull(sessions.onSuccessPage(7, 700)) // a misread on the same page is not a new payment
        sessions.onOtherPage(7)
        assertNull(sessions.onSuccessPage(7, 100)) // one flaky read does not re-arm
        sessions.onOtherPage(7)
        sessions.onAmbiguousSuccessPage(7)
        sessions.onOtherPage(7)
        assertNull(sessions.onSuccessPage(7, 100))
        sessions.onOtherPage(7)
        sessions.onOtherPage(7)
        assertEquals(1, sessions.onSuccessPage(7, 100)) // next payment in the same window
        assertEquals(0, sessions.onSuccessPage(8, 100)) // another window is independent
        sessions.onOtherPage(9)
        sessions.onOtherPage(9)
        assertEquals(0, sessions.onSuccessPage(9, 100)) // misses before a capture never bump identity
        assertTrue(sessions.isCaptured(9))
        assertFalse(sessions.isCaptured(10))
        sessions.onOtherPage(9)
        assertTrue(sessions.isCaptured(9))
        sessions.onOtherPage(9)
        assertFalse(sessions.isCaptured(9))
    }

    @Test fun aBriefWechatLiteReturnHasTimeForASecondReadAfterAnUnsettledFrame() {
        var time = 0L
        val sessions = PaymentPageOcrSessions { time }
        sessions.began(8, wechatLite = true)
        sessions.onOtherPage(8)
        assertTrue(sessions.delayBeforeAttempt(8) in 334L..380L)
        time += 380
        assertEquals(0L, sessions.delayBeforeAttempt(8))
        sessions.began(8, wechatLite = true)
        assertEquals(PaymentPageOcrSessions.FAST_INTERVAL, sessions.delayBeforeAttempt(8))
        sessions.onSuccessPage(8, 100)
        assertFalse(sessions.shouldChain(8))
        sessions.began(9, wechatLite = true)
        sessions.onSuccessPage(9, 100)
        assertEquals(PaymentPageOcrSessions.CONSUMED_INTERVAL, sessions.delayBeforeAttempt(9))
    }

    @Test fun attemptsArePacedBackOffAndStopChainingOnceCapturedOrStale() {
        var time = 1_000L
        val sessions = PaymentPageOcrSessions { time }
        assertEquals(0L, sessions.delayBeforeAttempt(7))
        sessions.began(7)
        assertEquals(PaymentPageOcrSessions.FAST_INTERVAL, sessions.delayBeforeAttempt(7))
        time += 150
        assertEquals(PaymentPageOcrSessions.FAST_INTERVAL - 150, sessions.delayBeforeAttempt(7))
        time += PaymentPageOcrSessions.FAST_INTERVAL
        assertEquals(0L, sessions.delayBeforeAttempt(7))
        assertTrue(sessions.shouldChain(7))
        assertTrue(PaymentPageOcrSessions.FAST_INTERVAL in 334..500) // above the system minimum, well under a second
        repeat(PaymentPageOcrSessions.FAST_ATTEMPTS - 2) { sessions.began(7) }
        assertEquals(PaymentPageOcrSessions.FAST_INTERVAL, sessions.nextDelay(7))
        sessions.began(7)
        assertEquals(PaymentPageOcrSessions.SLOW_INTERVAL, sessions.nextDelay(7))
        repeat(PaymentPageOcrSessions.SLOW_ATTEMPTS - PaymentPageOcrSessions.FAST_ATTEMPTS) { sessions.began(7) }
        assertEquals(PaymentPageOcrSessions.IDLE_INTERVAL, sessions.nextDelay(7))
        sessions.onSuccessPage(7, 100)
        assertFalse(sessions.shouldChain(7))
        assertEquals(PaymentPageOcrSessions.CONSUMED_INTERVAL, sessions.nextDelay(7))
        assertTrue(sessions.shouldChain(8))
        time += PaymentPageOcrSessions.CHAIN_WINDOW
        assertFalse(sessions.shouldChain(8))
        assertEquals(0L, sessions.delayBeforeAttempt(8)) // events may still trigger a read
    }

    @Test fun onlyPaymentFlowWindowsAreEverScreenshotted() {
        listOf(
            "com.tencent.mm.plugin.remittance.ui.RemittanceResultNewUI",
            "com.tencent.mm.plugin.wallet_index.ui.WalletBrandUI",
            "com.tencent.mm.plugin.wallet.pay.ui.WalletPayUI",
            "com.tencent.kinda.framework.app.UIPageFragmentActivity",
            "com.tencent.mm.framework.app.UIPageFragmentActivity",
            "com.tencent.mm.plugin.offline.ui.WalletOfflineCoinPurseUI",
        ).forEach { assertTrue(it, PaymentPageOcrGate.allows("wechat", it)) }
        listOf(
            "com.tencent.mm.ui.LauncherUI",
            "com.tencent.mm.ui.chatting.ChattingUI",
            "com.tencent.mm.plugin.sns.ui.SnsTimeLineUI",
            "com.tencent.mm.plugin.appbrand.ui.AppBrandUI",
            "com.tencent.mm.plugin.webview.ui.tools.WebViewUI",
            null,
        ).forEach { assertFalse(it.toString(), PaymentPageOcrGate.allows("wechat", it)) }
        assertTrue(PaymentPageOcrGate.allows("alipay", "com.alipay.android.msp.ui.views.MspContainerActivity"))
        // "alipay" itself contains "pay": the package prefix must never open the gate.
        assertFalse(PaymentPageOcrGate.allows("alipay", "com.eg.android.AlipayGphone.AlipayLogin"))
        assertFalse(PaymentPageOcrGate.allows("alipay", "com.alipay.mobile.chatapp.ui.PersonalChatMsgActivity"))
        assertFalse(PaymentPageOcrGate.allows("cmb", "cmb.pb.wallet.PayActivity"))
        // Pinduoduo and JD are read from accessibility text only; no window of theirs is screenshotted.
        assertFalse(PaymentPageOcrGate.allows("jd", "com.jd.lib.cashier.sdk.pay.view.CashierPayActivity"))
        assertFalse(PaymentPageOcrGate.allows("pinduoduo", "com.xunmeng.pinduoduo.activity.NewPageActivity"))
    }

    private val lite = "com.tencent.mm.plugin.lite.ui.WxaLiteAppTransparentLiteUI"
    private val liteResult = "com.tencent.mm.plugin.lite.ui.WxaLiteAppLiteUI"
    private val walletBrand = "com.tencent.mm.plugin.wallet_index.ui.WalletBrandUI"
    private val offlineEntrance = "com.tencent.mm.plugin.offline.ui.WalletOfflineEntranceUI"
    private val paymentCode = "com.tencent.mm.framework.app.UIPageFragmentActivity"

    @Test fun wechatLiteAppWindowsAreNeverAdmittedByClassNameAlone() {
        assertTrue(PaymentPageOcrGate.isWechatLite(lite))
        assertTrue(PaymentPageOcrGate.isWechatLite(liteResult))
        assertFalse(PaymentPageOcrGate.isWechatLite(walletBrand))
        assertFalse(PaymentPageOcrGate.isWechatLite(null))
        assertFalse(PaymentPageOcrGate.allows("wechat", lite))
        assertFalse(PaymentPageOcrGate.allows("wechat", liteResult))
    }

    @Test fun miniProgramCashierJoinsThePaymentFlowWhenWalletBrandUiFollowsIt() {
        // Device trace: AppBrandUI00, then the cashier, then WalletBrandUI 0.4 s later.
        var now = 0L
        val windows = WechatLiteWindows { now }
        windows.onWindowState(9689, "com.tencent.mm.plugin.appbrand.ui.AppBrandUI00")
        now += 3_000
        windows.onWindowState(9693, lite)
        assertFalse(windows.isPaymentWindow(9693))
        now += 375
        windows.onWindowState(9692, walletBrand)
        assertTrue(windows.isPaymentWindow(9693))
        assertFalse(windows.isPaymentWindow(9689))
        // Back on the mini-program page: the cashier window stays linked, nothing else joins.
        now += 7_000
        windows.onWindowState(9689, "com.tencent.mm.plugin.appbrand.ui.AppBrandUI00")
        windows.onWindowState(9700, lite)
        assertTrue(windows.isPaymentWindow(9693))
        assertFalse(windows.isPaymentWindow(9700))
    }

    @Test fun paymentCodeResultJoinsThePaymentFlowWhileTheCodeIsTheLastScreen() {
        // Device events: entrance, code page, then a lite page 6.6 s later.
        var now = 0L
        val windows = WechatLiteWindows { now }
        windows.onWindowState(20, offlineEntrance)
        now += 130
        windows.onWindowState(21, paymentCode)
        now += 6_600
        windows.onWindowState(22, liteResult)
        assertTrue(windows.isPaymentWindow(22))
    }

    @Test fun aDialogOverThePaymentCodeDoesNotEndItsFlow() {
        // Device trace: the code page, 10 s later a one-line popup (obfuscated
        // `k2`, not an Activity) over it, then the lite result 1.55 s after the popup.
        var now = 0L
        val windows = WechatLiteWindows { now }
        windows.onWindowState(11863, paymentCode)
        windows.onWindowState(11862, offlineEntrance)
        now += 10_400
        windows.onWindowState(11864, "com.tencent.mm.ui.widget.dialog.k2", screen = false)
        now += 1_550
        windows.onWindowState(11865, liteResult)
        assertTrue(windows.isPaymentWindow(11865))
        // The same lite window after a real screen in between stays out.
        windows.onWindowState(11870, paymentCode)
        windows.onWindowState(11871, "com.tencent.mm.ui.widget.dialog.k2", screen = false)
        windows.onWindowState(11872, "com.tencent.mm.ui.chatting.ChattingUI")
        windows.onWindowState(11873, liteResult)
        assertFalse(windows.isPaymentWindow(11873))
    }

    @Test fun unidentifiedPaymentCodeResultJoinsAfterTheCodeDialog() {
        // Device trace: payment code, a non-Activity processing popup 8.8 s later,
        // then the result window 2.4 s later with no window-state event of its own.
        var now = 0L
        val joined = mutableListOf<Pair<Int, String>>()
        val windows = WechatLiteWindows(onLinked = { id, why -> joined += id to why }) { now }
        windows.onWindowState(600, "com.tencent.mm.plugin.mall.ui.MallIndexUIv2")
        now += 46_000
        windows.onWindowState(602, paymentCode)
        now += 350
        windows.onWindowState(601, offlineEntrance)
        assertFalse(windows.awaitsPaymentCodeResult())
        now += 8_800
        windows.onWindowState(603, "com.tencent.mm.ui.widget.dialog.k2", screen = false)
        assertTrue(windows.awaitsPaymentCodeResult())
        assertFalse(windows.isPaymentWindow(603))
        now += 2_400
        windows.onUnidentified(604)
        assertTrue(windows.isPaymentWindow(604))
        assertFalse(windows.awaitsPaymentCodeResult())
        assertEquals(listOf(604 to "payment code dialog"), joined)
        // One dialog opens at most one unidentified result window.
        windows.onUnidentified(605)
        assertFalse(windows.isPaymentWindow(605))
        // Leaving back to the service page ends the flow.
        now += 2_600
        windows.onWindowState(600, "com.tencent.mm.plugin.mall.ui.MallIndexUIv2")
        windows.onUnidentified(606)
        assertFalse(windows.isPaymentWindow(606))
    }

    @Test fun paymentCodeDialogLinksOnlyOneNewerUnidentifiedWindowShortlyAfter() {
        var now = 0L
        val windows = WechatLiteWindows { now }
        // Reversed entrance/code order and a brief focus bounce back to the code page before the result.
        windows.onWindowState(10, offlineEntrance)
        windows.onWindowState(11, paymentCode)
        now += 3_000
        windows.onWindowState(12, "com.tencent.mm.ui.widget.dialog.k2", screen = false)
        now += 1_500
        windows.onWindowState(11, paymentCode)
        assertTrue(windows.awaitsPaymentCodeResult())
        // Older windows and the dialog itself are never the result.
        windows.onUnidentified(9)
        windows.onUnidentified(12)
        assertFalse(windows.isPaymentWindow(9))
        assertFalse(windows.isPaymentWindow(12))
        now += 100
        windows.onUnidentified(13)
        assertTrue(windows.isPaymentWindow(13))
        // Provisional: a chat class drops it immediately.
        assertTrue(windows.onIdentified(13, "com.tencent.mm.ui.chatting.ChattingUI", screen = true))
        assertFalse(windows.isPaymentWindow(13))

        // A provisional payment-code result that later reports its lite class stays linked.
        windows.onWindowState(20, offlineEntrance)
        windows.onWindowState(21, paymentCode)
        windows.onWindowState(22, "com.tencent.mm.ui.widget.dialog.k2", screen = false)
        windows.onUnidentified(23)
        assertTrue(windows.isPaymentWindow(23))
        assertFalse(windows.onIdentified(23, liteResult, screen = true))
        assertTrue(windows.isPaymentWindow(23))

        // An identified lite result consumes the pending dialog so later unidentified windows stay out.
        windows.onWindowState(30, offlineEntrance)
        windows.onWindowState(31, paymentCode)
        windows.onWindowState(32, "com.tencent.mm.ui.widget.dialog.k2", screen = false)
        assertTrue(windows.awaitsPaymentCodeResult())
        windows.onWindowState(33, liteResult)
        assertTrue(windows.isPaymentWindow(33))
        assertFalse(windows.awaitsPaymentCodeResult())
        windows.onUnidentified(34)
        assertFalse(windows.isPaymentWindow(34))

        // Too long after the dialog: never linked.
        windows.onWindowState(40, offlineEntrance)
        windows.onWindowState(41, "com.tencent.mm.ui.widget.dialog.k2", screen = false)
        now += WechatLiteWindows.AFTER_PAYMENT_CODE_DIALOG + 1
        assertFalse(windows.awaitsPaymentCodeResult())
        windows.onUnidentified(42)
        assertFalse(windows.isPaymentWindow(42))

        // Another WeChat Activity after the dialog ends the flow immediately.
        windows.onWindowState(50, offlineEntrance)
        windows.onWindowState(51, "com.tencent.mm.ui.widget.dialog.k2", screen = false)
        windows.onWindowState(52, "com.tencent.mm.ui.chatting.ChattingUI")
        assertFalse(windows.awaitsPaymentCodeResult())
        windows.onUnidentified(53)
        assertFalse(windows.isPaymentWindow(53))

        // A stale dialog older than the payment code does not arm it.
        windows.onWindowState(60, offlineEntrance)
        windows.onWindowState(59, "com.tencent.mm.ui.widget.dialog.k2", screen = false)
        assertFalse(windows.awaitsPaymentCodeResult())
        windows.onUnidentified(61)
        assertFalse(windows.isPaymentWindow(61))

        // A dialog over a non-payment-code screen (e.g. a transfer) does not arm it.
        windows.onWindowState(69, launcher)
        windows.onWindowState(70, "com.tencent.mm.plugin.remittance.ui.RemittanceUI")
        windows.onWindowState(71, "com.tencent.mm.ui.widget.dialog.k2", screen = false)
        assertFalse(windows.awaitsPaymentCodeResult())
        windows.onUnidentified(72)
        assertFalse(windows.isPaymentWindow(72))

        // A dialog after the payment code has been on screen too long does not arm it.
        windows.onWindowState(80, offlineEntrance)
        now += WechatLiteWindows.AFTER_PAYMENT_SCREEN + 1
        windows.onWindowState(81, "com.tencent.mm.ui.widget.dialog.k2", screen = false)
        assertFalse(windows.awaitsPaymentCodeResult())
        windows.onUnidentified(82)
        assertFalse(windows.isPaymentWindow(82))
    }

    @Test fun liteWindowsOutsideThePaymentFlowAreNeverScreenshotted() {
        var now = 0L
        val windows = WechatLiteWindows { now }
        // No payment screen at all.
        windows.onWindowState(1, "com.tencent.mm.ui.LauncherUI")
        windows.onWindowState(2, lite)
        assertFalse(windows.isPaymentWindow(2))
        // A payment screen too long after the lite window.
        now += WechatLiteWindows.BEFORE_PAYMENT_SCREEN + 1
        windows.onWindowState(3, walletBrand)
        assertFalse(windows.isPaymentWindow(2))
        // The payment code was left for a chat before the lite window opened.
        windows.onWindowState(4, paymentCode)
        windows.onWindowState(5, "com.tencent.mm.ui.chatting.ChattingUI")
        windows.onWindowState(6, liteResult)
        assertFalse(windows.isPaymentWindow(6))
        // A lite window, then another screen, then a payment screen.
        windows.onWindowState(7, lite)
        windows.onWindowState(8, "com.tencent.mm.ui.chatting.ChattingUI")
        windows.onWindowState(9, walletBrand)
        assertFalse(windows.isPaymentWindow(7))
        // The payment code was on screen longer than any payment takes.
        windows.onWindowState(10, paymentCode)
        now += WechatLiteWindows.AFTER_PAYMENT_SCREEN + 1
        windows.onWindowState(11, liteResult)
        assertFalse(windows.isPaymentWindow(11))
    }

    private val appBrand = "com.tencent.mm.plugin.appbrand.ui.AppBrandUI00"
    private val taskProxy = "com.tencent.mm.plugin.appbrand.ui.AppBrandTaskProxyUI"
    private val launcher = "com.tencent.mm.ui.LauncherUI"

    @Test fun theMiniProgramTaskProxyDoesNotEndThePaymentFlow() {
        // Device trace: the cashier, the task proxy 0.26 s later, WalletBrandUI 0.13 s after that.
        var now = 0L
        val windows = WechatLiteWindows { now }
        windows.onWindowState(19285, appBrand)
        now += 1_500
        windows.onWindowState(19293, lite)
        now += 262
        windows.onWindowState(19290, taskProxy)
        now += 134
        windows.onWindowState(19292, walletBrand)
        assertTrue(windows.isPaymentWindow(19293))
        assertFalse(windows.isPaymentWindow(19290))
        assertFalse(windows.isPaymentWindow(19285))
    }

    @Test fun aCashierReportedOnlyAsAFrameworkViewJoinsWhenWalletBrandUiFollowsIt() {
        // Two device traces: the cashier's own class is never reported.
        var now = 0L
        val windows = WechatLiteWindows { now }
        windows.onWindowState(19350, appBrand)
        now += 13_000
        windows.onUnidentified(19354)
        assertFalse(windows.isPaymentWindow(19354))
        now += 217
        windows.onWindowState(19351, taskProxy)
        now += 120
        windows.onWindowState(19353, walletBrand)
        assertTrue(windows.isPaymentWindow(19354))
        assertFalse(windows.isPaymentWindow(19350))
    }

    @Test fun aTransparentLiteWindowTheTaskProxyOpensJoinsWithoutWalletBrandUi() {
        // Device trace: the task proxy, then the cashier 0.3 s later, no WalletBrandUI.
        var now = 0L
        val windows = WechatLiteWindows { now }
        windows.onWindowState(20344, appBrand)
        now += 15_000
        windows.onWindowState(20345, taskProxy)
        now += 301
        windows.onWindowState(20348, lite)
        assertTrue(windows.isPaymentWindow(20348))
        // The proxy alone says nothing about a window whose class is not known, or the opaque lite page.
        now += 10_000
        windows.onWindowState(20400, taskProxy)
        windows.onUnidentified(20401)
        windows.onWindowState(20402, liteResult)
        assertFalse(windows.isPaymentWindow(20401))
        assertFalse(windows.isPaymentWindow(20402))
        // Nor does a proxy opened long before.
        windows.onWindowState(20403, taskProxy)
        now += WechatLiteWindows.BEFORE_PAYMENT_SCREEN + 1
        windows.onWindowState(20404, lite)
        assertFalse(windows.isPaymentWindow(20404))
    }

    @Test fun theCashierTaobaoHandsToWechatJoinsThePaymentFlow() {
        // Device trace: the WeChat cashier reports only FrameLayout, Taobao's cash
        // desk 0.12 s later, then a stale event of WeChat's launcher.
        var now = 0L
        val windows = WechatLiteWindows { now }
        windows.onUnidentified(464)
        now += 51_000
        windows.onUnidentified(474)
        now += 118
        windows.onMerchantCashDesk(471)
        assertTrue(windows.isPaymentWindow(474))
        assertFalse(windows.isPaymentWindow(464))
        now += 270
        windows.onWindowState(9, launcher)
        assertTrue(windows.isPaymentWindow(474))
        assertFalse(windows.isPaymentWindow(9))
        // Coming back to the cash desk opens nothing: later WeChat popups stay out.
        now += 8_400
        windows.onMerchantCashDesk(471)
        windows.onUnidentified(480)
        assertFalse(windows.isPaymentWindow(480))
    }

    @Test fun theCashDeskAlsoLinksACashierThatOpensAfterIt() {
        var now = 0L
        val windows = WechatLiteWindows { now }
        windows.onMerchantCashDesk(100)
        // WeChat's older windows come to the front first; they are not the cashier.
        now += 200
        windows.onWindowState(9, launcher)
        windows.onUnidentified(12)
        assertFalse(windows.isPaymentWindow(12))
        now += 600
        windows.onUnidentified(103)
        assertTrue(windows.isPaymentWindow(103))
        // One cash desk opens one cashier.
        windows.onUnidentified(104)
        assertFalse(windows.isPaymentWindow(104))
        // Too long after the cash desk opened.
        windows.onMerchantCashDesk(200)
        now += WechatLiteWindows.AFTER_CASH_DESK + 1
        windows.onWindowState(203, lite)
        assertFalse(windows.isPaymentWindow(203))
    }

    @Test fun aLinkedWindowThatTurnsOutToBeAnotherWechatScreenIsDropped() {
        var now = 0L
        val windows = WechatLiteWindows { now }
        windows.onMerchantCashDesk(100)
        windows.onUnidentified(103)
        assertTrue(windows.isPaymentWindow(103))
        // A popup over it says nothing; a chat's own class does.
        assertFalse(windows.onIdentified(103, "com.tencent.mm.ui.widget.dialog.k2", screen = false))
        assertTrue(windows.isPaymentWindow(103))
        assertTrue(windows.onIdentified(103, "com.tencent.mm.ui.chatting.ChattingUI", screen = true))
        assertFalse(windows.isPaymentWindow(103))
        // The cashier's own class keeps it.
        windows.onMerchantCashDesk(110)
        windows.onUnidentified(113)
        assertFalse(windows.onIdentified(113, lite, screen = true))
        assertTrue(windows.isPaymentWindow(113))
        // A window linked by its lite class is never dropped by a class reported inside it.
        windows.onMerchantCashDesk(120)
        windows.onWindowState(123, lite)
        assertFalse(windows.onIdentified(123, launcher, screen = true))
        assertTrue(windows.isPaymentWindow(123))
    }

    @Test fun unidentifiedWindowsWithoutAPaymentNextToThemAreNeverScreenshotted() {
        var now = 0L
        val windows = WechatLiteWindows { now }
        windows.onWindowState(1, launcher)
        windows.onUnidentified(2)
        now += WechatLiteWindows.BEFORE_PAYMENT_SCREEN + 1
        windows.onWindowState(3, walletBrand)
        assertFalse(windows.isPaymentWindow(2))
        // A popup over a chat, then the chat again, then a payment screen.
        windows.onUnidentified(4)
        windows.onWindowState(5, "com.tencent.mm.ui.chatting.ChattingUI")
        windows.onWindowState(6, walletBrand)
        assertFalse(windows.isPaymentWindow(4))
        // Popups while the payment code is on screen or left for a chat are not its result.
        windows.onWindowState(7, paymentCode)
        windows.onUnidentified(8)
        assertFalse(windows.isPaymentWindow(8))
        // A cash desk that opened before any WeChat window did not open an older one.
        windows.onUnidentified(9)
        windows.onMerchantCashDesk(10)
        assertFalse(windows.isPaymentWindow(9))
    }

    @Test fun onlyTaobaosCashDeskAndPinduoduosPayScreenHandAPaymentToWechat() {
        assertTrue(PaymentPageOcrGate.isMerchantCashDesk("taobao", "com.taobao.tao.alipay.cashdesk.CashDeskActivity"))
        assertFalse(PaymentPageOcrGate.isMerchantCashDesk("taobao", "com.taobao.themis.container.app.TMSActivity"))
        assertFalse(PaymentPageOcrGate.isMerchantCashDesk("wechat", "com.taobao.tao.alipay.cashdesk.CashDeskActivity"))
        assertFalse(PaymentPageOcrGate.isMerchantCashDesk("taobao", null))
        assertTrue(PaymentPageOcrGate.isMerchantCashDesk("pinduoduo", pinduoduoPay))
        assertFalse(PaymentPageOcrGate.isMerchantCashDesk("pinduoduo", "com.xunmeng.pinduoduo.activity.NewPageActivity"))
        assertFalse(PaymentPageOcrGate.isMerchantCashDesk("pinduoduo", "com.xunmeng.pinduoduo.wxapi.WXPayEntryActivity"))
        assertFalse(PaymentPageOcrGate.isMerchantCashDesk("taobao", pinduoduoPay))
        // It is not screenshotted itself.
        assertFalse(PaymentPageOcrGate.allows("taobao", "com.taobao.tao.alipay.cashdesk.CashDeskActivity"))
        assertFalse(PaymentPageOcrGate.allows("pinduoduo", pinduoduoPay))
    }

    @Test fun dianpingCashierLinksOnlyTheNewWechatWindowAcrossAStaleLauncherEvent() {
        var now = 0L
        val windows = WechatLiteWindows { now }
        val desk = "com.meituan.android.hybridcashier.HybridCashierActivity"
        val dianping = "com.dianping.v1"
        assertNull(PaymentPageParser.platform(dianping))
        windows.onExternalWindow(dianping, desk, -1)
        windows.onExternalWindow("other.app", desk, 10)
        windows.onExternalWindow(dianping, "com.meituan.android.mrn.container.MRNBaseActivity", 11)
        windows.onUnidentified(12)
        assertFalse(windows.isPaymentWindow(12))

        windows.onExternalWindow(dianping, desk, 20)
        now += 2_000
        windows.onUnidentified(25)
        windows.onWindowState(7, launcher)
        assertTrue(windows.isPaymentWindow(25))
        assertFalse(windows.isPaymentWindow(7))
        now += 3_000
        windows.onUnidentified(25)
        assertTrue(windows.isPaymentWindow(25))

        now += 5_000
        windows.onExternalWindow(dianping, "com.dianping.v1.wxapi.WXPayEntryActivity", 26)
        windows.onExternalWindow(dianping, desk, 20)
        windows.onUnidentified(27)
        assertFalse(windows.isPaymentWindow(27))
    }

    @Test fun aPinduoduoOrderPaidInWechatIsReadInWechatsCashier() {
        // Device trace 2026-11-29 (1.0.31): Pinduoduo's panel (an obfuscated dialog) chose
        // WeChat Pay and was never recognised as an order panel; its pay screen then opened WeChat's
        // lite cashier 0.37 s later, with a stale WebView page of WeChat in between. The cashier and
        // its success page were never read, so only Pinduoduo's paid notice, with no amount waiting,
        // was left.
        var now = 0L
        val windows = WechatLiteWindows { now }
        assertTrue(PaymentPageOcrGate.isMerchantCashDesk("pinduoduo", pinduoduoPay))
        windows.onMerchantCashDesk(9723)
        now += 374
        windows.onWindowState(9726, lite)
        assertTrue(windows.isPaymentWindow(9726))
        now += 239
        windows.onWindowState(9680, "com.tencent.mm.plugin.webview.ui.tools.MMWebViewUI")
        assertTrue(windows.isPaymentWindow(9726))
        assertFalse(windows.isPaymentWindow(9680))
        // The success page redraws the cashier's window as a framework view.
        now += 8_937
        windows.onUnidentified(9726)
        assertTrue(windows.isPaymentWindow(9726))
        // Back in Pinduoduo, a later WeChat window is not the cashier.
        now += 3_000
        windows.onUnidentified(9730)
        assertFalse(windows.isPaymentWindow(9730))
    }

    private val pinduoduoPay = "com.xunmeng.pinduoduo.app_pay.core.PayActivity"

    @Test fun taobaoScreenshotsOnlyItsSkuPanelEmbeddedCashierAndResultPage() {
        val panel = "SkuDialogFragment\$1"
        assertEquals(PaymentPageOcrGate.Role.ORDER_PANEL, PaymentPageOcrGate.role("taobao", panel))
        assertEquals(PaymentPageOcrGate.Role.ORDER_PANEL, PaymentPageOcrGate.role("taobao", "com.taobao.example.$panel"))
        assertNull(PaymentPageOcrGate.role("xianyu", "com.taobao.example.$panel"))
        assertEquals(PaymentPageOcrGate.Role.CASHIER,
            PaymentPageOcrGate.role("taobao", "com.alipay.android.msp.ui.views.MspContainerActivity"))
        assertEquals(PaymentPageOcrGate.Role.RESULT, PaymentPageOcrGate.role("taobao",
            "com.alibaba.android.ultron.vfw.weex2.highPerformance.widget.UltronTradeHybridActivity"))
        assertEquals(PaymentPageOcrGate.Role.PAYMENT,
            PaymentPageOcrGate.role("alipay", "com.alipay.android.msp.ui.views.MspContainerActivity"))
        listOf(
            "com.taobao.android.detail.alittdetail.TTDetailActivity",
            "com.taobao.android.tbabilitykit.pop.StdPopContainerActivity",
            "com.taobao.themis.container.app.TMSActivity",
            "com.taobao.tao.alipay.cashdesk.CashDeskActivity",
            "com.taobao.tao.welcome.Welcome",
            null,
        ).forEach { assertNull(it.toString(), PaymentPageOcrGate.role("taobao", it)) }
    }

    // Laid out as recognised on a device; shop, card, goods and prices are made up.
    private val cashierPaying = "天猫平台商户\n¥96.00\n招商银行储蓄卡(1234)\n正在付款中..."
    private val cashierPaid = "天猫平台商户\n¥96.00\n招商银行储蓄卡(1234)\n付款成功"
    private val resultPage = "支付成功\n本单确认收货后预计可+5.0淘气值\n帆布手提包\n查看订单\n100淘金币,立省!\n¥59\n¥79"

    @Test fun taobaoCashierShowsTheAmountAndBrieflyTheOutcomeOnOneWindow() {
        assertNull(PaymentOcrText.parse(cashierPaying).amount)
        assertEquals("96.00", PaymentOcrText.singleAmount(cashierPaying))
        val paid = PaymentPageOcrFacts.candidate(PaymentOcrText.parse(cashierPaid), cashierPaid, "taobao",
            "com.taobao.taobao", "install-1", 3, 41, 0, 1_800_000_000_000)!!
        assertEquals(9_600L, paid.amountMinor)
        assertEquals("taobao_payment_page_ocr_v1", paid.parserId)
        assertNull(paid.merchantName)
        // The result page has the heading but never a usable amount of its own.
        assertTrue(PaymentOcrText.hasSuccessHeading(resultPage))
        assertNull(PaymentOcrText.singleAmount(resultPage))
        assertFalse(PaymentOcrText.hasSuccessHeading("订单支付成功通知\n¥96.00"))
        assertNull(PaymentOcrText.singleAmount("¥32.00 x 3期\n¥96.00"))
        assertNull(PaymentOcrText.singleAmount(PaymentOcrText.withoutOffers("¥32.00 x 3期\n¥96.00")))
        // Whichever window confirms the payment, the candidate has one identity.
        val confirmed = PaymentPageOcrFacts.candidate(PaymentPageOcrFacts.fields(9_600L), resultPage, "taobao",
            "com.taobao.taobao", "install-1", 3, 41, 0, 1_800_000_000_500)!!
        assertEquals(paid.idempotencyKey, confirmed.idempotencyKey)
        assertEquals(9_600L, confirmed.amountMinor)
    }

    @Test fun anOfferUnderTheCashierAmountIsNotWhatIsCharged() {
        // Device layout (8 node lines, 2 amounts), prices made up: the offer below the
        // amount kept the cashier from remembering any amount, so payments were missed.
        val cashier = "关闭\n更改付款方式\n淘宝闪购商户\n¥28.80\n有立减0.50元可选\n招商银行储蓄卡(1234)\n" +
            "优先使用此方式，按支付顺序完成付款\n极速付款"
        assertNull(PaymentOcrText.singleAmount(cashier))
        assertEquals(1, PaymentOcrText.offerLines(cashier))
        assertEquals("28.80", PaymentOcrText.singleAmount(PaymentOcrText.withoutOffers(cashier)))
        // An applied offer: the amount charged is still the one standing alone.
        assertEquals("28.30", PaymentOcrText.singleAmount(PaymentOcrText.withoutOffers(
            "淘宝闪购商户\n¥28.30\n已立减0.50元\n招商银行储蓄卡(1234)")))
        // A struck-through original price stands alone too: two amounts, nothing is guessed.
        assertNull(PaymentOcrText.singleAmount(PaymentOcrText.withoutOffers(
            "淘宝闪购商户\n¥28.30\n¥28.80\n已优惠0.50元\n招商银行储蓄卡(1234)")))
        // Other offers seen on cashiers.
        listOf("红包抵扣¥5.00", "满20减3元", "使用优惠券 -¥2.00", "返现1.00元")
            .forEach { assertEquals(it, "12.00", PaymentOcrText.singleAmount(PaymentOcrText.withoutOffers("¥12.00\n$it"))) }
    }

    @Test fun taobaoPasswordlessPaymentNeedsThePanelAndResultAndIsCapturedOnce() {
        var now = 0L
        val flow = ShoppingCashierFlow(PaymentPageParser.confirmWindow("taobao")) { now }
        val dialogs = CashierOverlayDialogs("taobao") { now }
        val sessions = PaymentPageOcrSessions { now }
        fun panel(text: String) {
            sessions.began(51)
            when (val page = PaymentPageParser.orderPage("taobao", text.lines())) {
                is PaymentPageParser.PinduoduoPage.OrderPanel -> flow.onCashierAmount(51, page.amountMinor)
                PaymentPageParser.PinduoduoPage.Ambiguous -> flow.onCashierAmbiguous(51)
                else -> Unit
            }
            assertTrue(sessions.shouldChain(51))
        }
        fun result(): CapturedPayment? {
            val text = "支付成功\n查看订单\n红包\n¥11\n¥13"
            if (!PaymentOcrText.hasSuccessHeading(text)) return null
            val confirmed = flow.onResultSuccess() ?: return null
            return PaymentPageOcrFacts.candidate(PaymentPageOcrFacts.fields(confirmed.amountMinor), text,
                "taobao", PaymentPageParser.TAOBAO_PACKAGE, "install-1", 3, confirmed.windowId, 0, now)
        }

        assertNull(result())
        assertFalse(dialogs.onWindowState(51, "com.taobao.example.SkuDialogFragment\$1"))
        panel("免密支付 ¥36")
        now += 800
        panel("免密支付 ¥36 ¥39")
        assertNull(result())
        now += 800
        panel("免密支付 ¥36")
        now += 800
        panel("免密支付\n¥72.30")
        now += 800
        panel("免密支付中…\n免密支付 ¥36")
        assertFalse(dialogs.onWindowState(52, "com.taobao.example.vvl"))
        assertFalse(dialogs.onWindowState(53, cashDesk))
        assertFalse(dialogs.onWindowState(54, "com.taobao.example.UltronTradeHybridActivity"))
        now += 1_000
        val payment = result()
        assertNotNull(payment)
        assertEquals(7_230L, payment!!.amountMinor)
        assertEquals("taobao_payment_page_ocr_v1", payment.parserId)
        assertNull(result())
    }

    @Test fun taobaoResultPageConfirmsTheCashierAmountOnceAndOnlySoonAfter() {
        var clock = 0L
        val flow = ShoppingCashierFlow { clock }
        assertNull(flow.onResultSuccess()) // a result page with no cashier before it
        flow.onCashierAmount(41, 9_600L)
        clock = 4_000
        val confirmed = flow.onResultSuccess()!!
        assertEquals(41, confirmed.windowId)
        assertEquals(9_600L, confirmed.amountMinor)
        assertNull(flow.onResultSuccess()) // the page stays on screen and is read again
        flow.onCashierAmount(41, 9_600L) // a late frame of the same cashier
        assertNull(flow.onResultSuccess())

        // The cashier reported success itself: the result page adds nothing.
        flow.onCashierAmount(42, 990L)
        flow.onCashierSettled(42)
        assertNull(flow.onResultSuccess())

        // A cancelled checkout followed much later by some success page is not a payment.
        flow.onCashierAmount(43, 5_000L)
        clock += ShoppingCashierFlow.CONFIRM_WINDOW + 1
        assertNull(flow.onResultSuccess())

        // The amount the user changed to and then paid is the one confirmed.
        flow.onCashierAmount(44, 5_000L)
        clock += 2_000
        flow.onCashierAmount(44, 4_500L)
        clock += 1_500
        flow.onCashierAmount(44, 4_500L)
        clock += 100
        assertTrue(flow.awaitsConfirmation())
        assertEquals(4_500L, flow.onResultSuccess()!!.amountMinor)
        assertFalse(flow.awaitsConfirmation())

        // A checkout that redraws with another amount in the instant the payment completes was
        // paid at the amount submitted (seen on the device: 120 ms between redraw and success).
        flow.onCashierAmount(46, 4_567L)
        clock += 3_000
        flow.onCashierAmount(46, 7_500L)
        clock += 120
        val redrawn = flow.onResultSuccess()!!
        assertEquals(4_567L, redrawn.amountMinor)
        assertEquals(46, redrawn.windowId)

        // Another checkout window never lends its amount.
        flow.onCashierAmount(47, 1_000L)
        clock += 50
        flow.onCashierAmount(48, 2_000L)
        clock += 50
        assertEquals(2_000L, flow.onResultSuccess()!!.amountMinor)
    }

    @Test fun aPaidPanelCannotReviveAnExpiredAmountFromTheSameWindow() {
        var clock = 0L
        val flow = ShoppingCashierFlow { clock }
        flow.onCashierAmount(46, 1_200L)
        clock += ShoppingCashierFlow.CONFIRM_WINDOW + 1
        assertFalse(flow.awaitsConfirmation())
        flow.onCashierAmount(46, 3_400L)
        assertEquals(3_400L, flow.onResultSuccess()!!.amountMinor)
    }

    @Test fun onlyAppClassesIdentifyAWindowAndLabelsAreBareIdentifiers() {
        assertTrue(PaymentPageOcrGate.isAppClass("com.tencent.mm.ui.LauncherUI"))
        listOf("android.widget.FrameLayout", "androidx.appcompat.app.AlertDialog", "android.app.Dialog", "NoDots", null)
            .forEach { assertFalse(it.toString(), PaymentPageOcrGate.isAppClass(it)) }
        assertEquals("RemittanceResultNewUI", PaymentPageOcrGate.label("com.tencent.mm.plugin.remittance.ui.RemittanceResultNewUI"))
        assertEquals("unknown", PaymentPageOcrGate.label(null))
        assertEquals("ab", PaymentPageOcrGate.label("x.a b！"))
    }

    private val tms = "com.taobao.themis.container.app.TMSActivity"
    private val cashDesk = "com.taobao.tao.alipay.cashdesk.CashDeskActivity"
    private val msp = "com.alipay.android.msp.ui.views.MspContainerActivity"

    @Test fun taobaoDialogOverTheCashierIsItsResultWindow() {
        // Device trace: an ele.me order in TMSActivity, the cash desk, the
        // cashier, then an empty android.app.Dialog 0.54 s later, closed with the cashier.
        var now = 0L
        val dialogs = CashierOverlayDialogs("taobao") { now }
        dialogs.onWindowState(10234, tms)
        dialogs.onWindowState(10235, cashDesk)
        now += 100
        dialogs.onWindowState(10238, msp)
        now += 540
        dialogs.onWindowState(10239, "android.app.Dialog")
        assertTrue(dialogs.isResultWindow(10239))
        assertFalse(dialogs.isResultWindow(10238))
        assertFalse(dialogs.isResultWindow(10234))
        // Back in the mini-program: the next dialog is not part of any payment.
        dialogs.onWindowState(10240, tms)
        dialogs.onWindowState(10241, "android.app.Dialog")
        assertFalse(dialogs.isResultWindow(10241))
    }

    @Test fun taobaoDialogsAwayFromTheCashierAreNeverScreenshotted() {
        var now = 0L
        val dialogs = CashierOverlayDialogs("taobao") { now }
        dialogs.onWindowState(1, "android.app.Dialog")
        assertFalse(dialogs.isResultWindow(1))
        dialogs.onWindowState(2, msp)
        now += CashierOverlayDialogs.AFTER_CASHIER + 1
        dialogs.onWindowState(3, "android.app.Dialog")
        assertFalse(dialogs.isResultWindow(3))
        // Only framework dialogs: a Taobao screen of its own ends the cashier flow instead.
        dialogs.onWindowState(4, msp)
        dialogs.onWindowState(5, "com.taobao.android.dialog.PromotionDialog")
        dialogs.onWindowState(6, "android.app.Dialog")
        assertFalse(dialogs.isResultWindow(5))
        assertFalse(dialogs.isResultWindow(6))
        // Framework windows that are not dialogs are neither linked nor end the flow.
        dialogs.onWindowState(7, msp)
        dialogs.onWindowState(8, "android.widget.FrameLayout")
        dialogs.onWindowState(9, "androidx.appcompat.app.AlertDialog")
        assertFalse(dialogs.isResultWindow(8))
        assertTrue(dialogs.isResultWindow(9))
    }

    @Test fun taobaoCashierClosingWithItsTextFreeOverlayReportsThePayment() {
        // Device trace (ele.me, password-free): the cashier read with one amount,
        // the overlay 0.58 s later recognised four times with no character, then TMSActivity
        // came back 1.56 s after the overlay opened, with no cashier screen in between.
        var now = 0L
        val dialogs = CashierOverlayDialogs("taobao") { now }
        assertFalse(dialogs.onWindowState(10755, tms))
        assertFalse(dialogs.onWindowState(10759, msp))
        dialogs.onCashierActive()
        now += 580
        assertFalse(dialogs.onWindowState(10760, "android.app.Dialog"))
        repeat(4) {
            now += 400
            dialogs.onWindowRead(10760, 0, recognised = false)
            dialogs.onWindowRead(10760, 0, recognised = true)
        }
        now += 360
        assertTrue(dialogs.onWindowState(10755, tms))
        // Once only.
        assertFalse(dialogs.onWindowState(10761, tms))
    }

    @Test fun anAlipayWindowOverTaobaosCashierKeepsItsFlowForTheOverlay() {
        // Device order of a later order: the cashier shown again minutes later and its amount
        // read again, Alipay's launcher, the text-free overlay, then the mini-program.
        var now = 0L
        val dialogs = CashierOverlayDialogs("taobao") { now }
        val cashier = ShoppingCashierFlow(PaymentPageParser.confirmWindow("taobao")) { now }
        fun state(windowId: Int, className: String): Long? =
            if (dialogs.onWindowState(windowId, className)) cashier.onResultSuccess()?.amountMinor else null
        state(10755, tms)
        state(10756, cashDesk)
        state(10759, msp)
        cashier.onCashierAmount(10759, 9_600L)
        now += 4 * 60_000
        state(10759, msp)
        cashier.onCashierAmount(10759, 9_600L)
        now += 500
        assertNull(state(10760, "com.alipay.android.app.pay.MiniLaucherActivity"))
        now += 600
        assertNull(state(10761, "android.app.Dialog"))
        assertTrue(dialogs.isResultWindow(10761))
        now += 400
        dialogs.onWindowRead(10761, 0, recognised = true)
        now += 1_400
        assertEquals(9_600L, state(10755, tms))
    }

    @Test fun aDialogAnAlipayWindowVoidedIsNoOverlayWhenItComesBack() {
        // The dialog over the cashier shows text, the fingerprint prompt voids it, then the same
        // dialog comes back text-free and the app's screen returns: nothing shows the payment ended.
        val screens = mapOf(
            "taobao" to tms,
            "xianyu" to "com.idlefish.flutterbridge.flutterboost.boost.FishFlutterBoostActivity",
        )
        for ((platform, screen) in screens) {
            var now = 0L
            val dialogs = CashierOverlayDialogs(platform) { now }
            dialogs.onWindowState(1, screen)
            dialogs.onWindowState(2, msp)
            now += 500
            dialogs.onWindowState(3, "android.app.Dialog")
            dialogs.onWindowRead(3, 12, recognised = true)
            now += 400
            dialogs.onWindowState(4, "com.alipay.android.phone.seauthenticator.iotauth.fingerprint.FpFullViewCompatDialog")
            now += 600
            dialogs.onWindowState(3, "android.app.Dialog")
            now += 400
            dialogs.onWindowRead(3, 0, recognised = true)
            now += 1_000
            assertFalse(platform, dialogs.onWindowState(1, screen))
        }
    }

    @Test fun taobaoCashierThatOutlivesItsOverlayIsNoProofOfPayment() {
        var now = 0L
        val dialogs = CashierOverlayDialogs("taobao") { now }
        fun overlayRecognisedOver(window: Int) {
            dialogs.onWindowState(window, msp)
            now += 500
            dialogs.onWindowState(window + 1, "android.app.Dialog")
            now += 400
            dialogs.onWindowRead(window + 1, 1, recognised = true)
        }
        // A failed payment: the cashier is back on top (its own window-state, or the active window).
        overlayRecognisedOver(10)
        dialogs.onWindowState(10, msp)
        assertFalse(dialogs.onWindowState(1, tms))
        overlayRecognisedOver(20)
        dialogs.onCashierActive()
        assertFalse(dialogs.onWindowState(1, tms))
        // A dialog with something to read, e.g. "give up this payment?", is not the overlay.
        overlayRecognisedOver(30)
        dialogs.onWindowRead(31, CashierOverlayDialogs.TEXT_FREE_LIMIT, recognised = true)
        assertFalse(dialogs.onWindowState(1, tms))
        overlayRecognisedOver(40)
        dialogs.onWindowRead(41, 12, recognised = false)
        assertFalse(dialogs.onWindowState(1, tms))
        // An overlay never recognised is no evidence that it was the text-free one.
        dialogs.onWindowState(50, msp)
        dialogs.onWindowState(51, "android.app.Dialog")
        dialogs.onWindowRead(51, 0, recognised = false)
        assertFalse(dialogs.onWindowState(1, tms))
        // Too long under the overlay to tell what ended it.
        overlayRecognisedOver(60)
        now += CashierOverlayDialogs.OVERLAY_MAX
        assertFalse(dialogs.onWindowState(1, tms))
        // Reads of other windows do not count for the overlay.
        dialogs.onWindowState(70, msp)
        dialogs.onWindowState(71, "android.app.Dialog")
        dialogs.onWindowRead(70, 0, recognised = true)
        assertFalse(dialogs.onWindowState(1, tms))
        // Framework windows that are not dialogs neither end the overlay nor report it.
        overlayRecognisedOver(80)
        assertFalse(dialogs.onWindowState(2, "android.widget.FrameLayout"))
        assertTrue(dialogs.onWindowState(1, tms))
    }
}
