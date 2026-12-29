package com.zowl.mobile.capture

import org.junit.Assert.*
import org.junit.Test

class CmbTransferFlowTest {
    private var now = 0L
    private val flow = CmbTransferFlow { now }
    private val title = listOf("返回，按钮", "转账结果", "更多，按钮")
    private val success = title + listOf("转账成功", "完成")
    private fun form(amount: String = "42.50") = listOf(
        "收款人", "林示例", "示例银行", "储蓄卡", "0000 1111 2222 3333", "转账金额", amount,
        "付款卡", "示例银行(0000)", "可用余额 ￥888.80", "转账附言", "转账", "实时到账", "更改",
        "下一步", "提示".repeat(120), "返回，按钮", "转账", "转账记录，按钮", "转账记录",
    )
    private fun page(lines: List<String>, firstCut: Int? = null) = flow.onPage("owner", 7, lines, firstCut)

    @Test fun onlyTheArmedTitleWithoutBodyRequestsAWindowScreenshot() {
        assertEquals("cmb", PaymentPageParser.platforms.last())
        assertEquals("cmb", PaymentPageParser.platform("cmb.pb"))
        assertFalse(OrderContextBuffer.collects("cmb"))
        assertFalse(PaymentPageOcrGate.allows("cmb", CmbTransferFlow.ACTIVITY))
        assertNull(PaymentPageParser.evaluate("cmb.pb", listOf("支付成功", "¥42", "完成"), 0, "s", "i"))
        assertNull(page(title))
        assertNull(page(success))
        for (other in listOf(emptyList(), listOf("账户余额"), listOf("理财"), listOf("基金"), listOf("信用卡还款"),
            listOf("招商银行安全输入", "完成", "1", "转账"), listOf("转入", "转账成功"))) {
            assertNull(page(form()))
            assertNull(page(other))
            assertNull(page(title))
        }
        page(form())
        assertNull(page(title, 1))
        assertNull(page(title))
        page(form())
        val shot = page(title) as CmbTransferFlow.Screenshot
        assertEquals(7, shot.windowId)
        assertNull(page(title))
        val paid = flow.onOcr("owner", shot, success) as CmbTransferFlow.Paid
        assertEquals(4250L, paid.amount)
        assertNull(flow.onOcr("owner", shot, success))
        assertNull(page(title))
    }

    @Test fun clippedNoticeIsSafeButFieldsMustBeCompleteAndUnambiguous() {
        page(form(), 15)
        val payment = (page(success + "转账金额：￥42.50") as CmbTransferFlow.Paid).candidate("installation", 0)
        assertEquals(4250L, payment.amountMinor)
        assertEquals("林示例", payment.merchantName)
        assertEquals("cmb_payment_page_v1", payment.parserId)
        assertEquals(1, payment.parserVersion)
        assertEquals("cmb.pb", payment.sourcePackage)
        assertNull(payment.orderContext)
        assertEquals(64, payment.evidenceDigest.length)
        page(form())
        page(form(), 6)
        assertNull(page(success))
        for (invalid in listOf(form(""), form("0"), form("42.501"), form("42 43"), form().take(9),
            form() - "收款人", form() - "林示例", form() - "下一步", form() - "转账金额",
            form().dropLast(3), form().toMutableList().apply { add(7, "43") },
            form().toMutableList().apply { add(10, "另付￥99") }, form() + form())) {
            page(form())
            page(invalid)
            assertNull(page(success))
        }
    }

    @Test fun onlyTheLatestReadCanWinAndEqualTransfersHaveDifferentKeys() {
        val payments = List(2) {
            for (amount in listOf("4", "45", "450", "4500")) page(form(amount))
            val paid = page(success) as CmbTransferFlow.Paid
            assertEquals(450000L, paid.amount)
            assertNull(page(success))
            val candidate = paid.candidate("installation", 0)
            assertEquals(candidate.idempotencyKey, paid.candidate("installation", 1).idempotencyKey)
            candidate
        }
        assertNotEquals(payments.first().idempotencyKey, payments.last().idempotencyKey)
        assertNull(CmbTransferFlow { now }.onPage("owner", 7, success))
    }

    @Test fun uncertainOrContradictoryResultsNeverConfirm() {
        for (word in listOf("转账已提交", "失败", "处理中", "已受理", "退回", "撤销", "转入", "理财", "基金", "信用卡还款",
            "待确认收款", "待对方收款", "金额不明", "￥45", "转账金额 44元", "42.55", "42.500", "￥42.50 43")) {
            page(form())
            assertNull(page(success + word))
            assertNull(page(success))
        }
        page(form())
        assertNull(page(title + "跨行转账成功"))
        assertNull(page(success))
        page(form())
        val shot = page(title) as CmbTransferFlow.Screenshot
        assertNull(flow.onOcr("owner", shot, listOf("转账已提交", "未收款将退回", "微信通知收款人", "完成")))
        assertNull(page(success))
        assertTrue("successWord=true" in flow.shape(title + "跨行转账成功"))
        for (secret in listOf("林示例", "42.50", "0000", "888.80", "示例银行")) assertFalse(secret in flow.shape(form()))
    }

    @Test fun expiryOwnerChangeAndLateCallbacksCannotReviveATransfer() {
        page(form())
        now += 300_000
        assertNull(page(title))
        page(form())
        assertNull(flow.onPage("other", 7, success))
        page(form())
        val old = page(title) as CmbTransferFlow.Screenshot
        page(form("90"))
        assertNull(flow.onOcr("owner", old, success))
        assertEquals(9000L, (page(success) as CmbTransferFlow.Paid).amount)
        page(form())
        flow.clear()
        assertNull(page(success))
    }

    @Test fun unreadableResultsHaveABoundedRetryBudget() {
        page(form())
        repeat(3) { attempt ->
            val shot = page(title) as CmbTransferFlow.Screenshot
            val result = flow.onOcr("owner", shot, listOf("加载中"))
            if (attempt < 2) assertEquals(CmbTransferFlow.Retry, result) else assertNull(result)
        }
        assertNull(page(title))
    }
}
