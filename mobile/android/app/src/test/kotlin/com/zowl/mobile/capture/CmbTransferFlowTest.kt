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
        for (other in listOf(listOf("账户余额"), listOf("理财"), listOf("基金"), listOf("信用卡还款"),
            listOf("转入", "转账成功"))) {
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
        for (invalid in listOf(form(""), form("0"), form("42.501"), form("42 43"), form("43").take(9),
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
        for (word in listOf("转账已提交", "失败", "处理中", "已受理", "退回", "撤销", "转入",
            "待确认收款", "待对方收款", "金额：不明", "￥45", "转账金额 44元", "42.55", "42.500", "￥42.50 43")) {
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
        for (delay in listOf(400L, 800L, 1_500L, 3_000L)) {
            val shot = page(title) as CmbTransferFlow.Screenshot
            assertEquals(CmbTransferFlow.Retry(delay), flow.onOcr("owner", shot, listOf("加载中")))
            now += delay - 1
            assertNull(page(title))
            now++
        }
        val last = page(title) as CmbTransferFlow.Screenshot
        assertNull(flow.onOcr("owner", last, listOf("加载中")))
        assertNull(page(title))
    }

    @Test fun transferSequences() {
        val badge = listOf("返回，按钮", "转账结果", "更多,有99条未读消息，按钮", "99")
        val extras = listOf("微信通知收款人", "理财基金推荐", "信用卡还款优惠", "付款卡尾号 0123",
            "2026-01-02 12:34", "具体到账时间以对方银行为准", "如未到账，请查询是否退回")
        val keypad = listOf("招商银行安全输入", "完成", "1", "2", "删除", "转账")
        fun paid(action: CmbTransferFlow.Action?, amount: Long = 4250, name: String = "林示例") {
            assertTrue(action is CmbTransferFlow.Paid)
            action as CmbTransferFlow.Paid
            assertEquals(amount, action.amount)
            assertEquals(name, action.payee)
            assertNull(page(success))
        }
        fun ocr(bar: List<String>) {
            val shot = page(bar) as CmbTransferFlow.Screenshot
            paid(flow.onOcr("owner", shot, success + extras))
        }
        val cases = listOf<Pair<String, () -> Unit>>(
            "fingerprint" to { assertFalse(flow.onWindow("com.android.systemui", "Prompt")); paid(page(success)) },
            "notification" to { assertFalse(flow.onWindow("example.app", "Toast")); paid(page(success)) },
            "face check" to {
                assertTrue(flow.onWindow("cmb.pb", "cmb.pb.FaceActivity"))
                assertNull(flow.onPage("owner", 8, listOf("请完成人脸验证"), activity = "cmb.pb.FaceActivity"))
                paid(page(success))
            },
            "other activity cannot request OCR" to {
                assertNull(flow.onPage("owner", 8, title, activity = "cmb.pb.OtherActivity"))
            },
            "other activity with a new form" to {
                flow.onPage("owner", 8, form("90"), activity = "cmb.pb.OtherActivity")
                assertNull(page(success))
            },
            "no root or another window" to {
                assertFalse(flow.onWindow(null, null))
                assertFalse(flow.onWindow("example.app", CmbTransferFlow.ACTIVITY))
                assertTrue(flow.onWindow("cmb.pb", CmbTransferFlow.ACTIVITY))
                paid(page(success))
            },
            "main screen" to {
                assertFalse(flow.onWindow("cmb.pb", "cmb.pb.app.mainframe.container.PBMainActivity"))
                assertNull(page(title))
                assertNull(page(success))
            },
            "secure keypad" to { assertNull(page(keypad)); ocr(title) },
            "unread messages" to { ocr(badge) },
            "empty and title only" to { page(emptyList()); page(listOf("返回,按钮", "转账")); paid(page(success)) },
            "confirmation" to { page(listOf("确认转账", "林示例")); paid(page(success)) },
            "amount confirmation" to { page(listOf("确认信息", "金额", "￥42.50")); paid(page(success)) },
            "SMS" to { page(listOf("请输入短信验证码")); paid(page(success)) },
            "loading" to { assertTrue(page(title + "正在加载") is CmbTransferFlow.Retry); paid(page(success)) },
            "success" to { paid(page(badge + "转账成功" + extras)) },
            "multiple loading events" to {
                repeat(8) { assertFalse(page(title + "加载中") is CmbTransferFlow.Screenshot) }
                paid(page(success))
            },
            "unread badge in the screenshot" to {
                val shot = page(badge) as CmbTransferFlow.Screenshot
                paid(flow.onOcr("owner", shot, listOf("转账结果", "99", "转账成功") + extras))
            },
            "slow page" to {
                val shot = page(title) as CmbTransferFlow.Screenshot
                val retry = flow.onOcr("owner", shot, listOf("转账结果")) as CmbTransferFlow.Retry
                repeat(9) { assertNull(page(title)) }
                now += retry.delay
                ocr(title)
            },
            "masked payee" to {
                page(listOf("确认转账", "收款人", "*示例", "￥42.50"))
                paid(page(success + listOf("收款人：林**（示例银行 0123）", "￥42.50")))
            },
            "another masked payee" to { assertNull(page(success + "收款人：周**")) },
            "notes that begin like labels" to {
                paid(page(success + listOf("收款人将收到短信通知", "金额以实际到账为准")))
            },
            "labels listed before values" to {
                paid(page(success + listOf("收款人", "转账金额", "到账时间", "林示例", "￥42.50", "实时")))
            },
            "decimals on their own line" to {
                for (split in listOf(listOf("￥42", ".50"), listOf("42", ".50元"), listOf("￥", "42", ".50"))) {
                    page(form())
                    paid(page(success + split))
                    page(form("42"))
                    assertNull(page(success + split))
                }
            },
            "another amount in any form is refused" to {
                for (shown in listOf(
                    listOf("币种", "人民币", "￥45.00"), listOf("币种", "人民币", "转账金额：45.00"),
                    listOf("币种", "人民币", "转账金额", "45"), listOf("人民币", "45", ".00"),
                    listOf("转账金额", "人民币45.00", "￥42.50"), listOf("转账金额", "45.00元（免手续费）"),
                    listOf("转账金额", "￥45.00（实时）"), listOf("转账金额", "45.00美元"), listOf("转账金额", "42.50美元"),
                    listOf("￥45.00 实时到账"), listOf("转账金额 ￥45.00"), listOf("转账金额￥45.00"),
                    listOf("手续费：0.00元", "￥45.00"), listOf("手续费：免手续费", "￥45.00"),
                    listOf("转账金额", "手续费", "￥45.00", "免手续费"),
                    listOf("收款人", "转账金额", "到账时间", "林示例", "45.00元（免手续费）", "实时"),
                    listOf("45.00元 实时到账"), listOf("45.00（实时）"), listOf("42.50美元"),
                    listOf("转账金额人民币45.00"), listOf("转账金额（元）：45.00"), listOf("转账金额(元)", "45"),
                    listOf("转账金额", "美元45.00"), listOf("转账金额", "42.50 USD"),
                )) {
                    page(form())
                    assertNull(shown.toString(), page(success + shown))
                }
            },
            "the same amount in any form is accepted" to {
                for (shown in listOf(
                    listOf("币种", "人民币", "￥42.50"), listOf("币种", "人民币", "转账金额", "42.50"),
                    listOf("人民币", "42", ".50"), listOf("转账金额", "人民币42.50"),
                    listOf("转账金额", "42.50元（免手续费）"), listOf("￥42.50 实时到账"),
                    listOf("转账金额", "3天内到账", "￥42.50"), listOf("到账时间", "2026-01-02"), listOf("12:30"),
                    listOf("手续费", "￥0.00"), listOf("手续费：0.00元"),
                    listOf("手续费：0.00元", "￥42.50"), listOf("转账金额（元）", "42.50"),
                    listOf("转账金额", "手续费", "￥42.50", "免手续费"), listOf("2026.01.02"), listOf("3.5%"),
                )) {
                    page(form())
                    paid(page(success + shown))
                }
            },
            "name with a space" to {
                page(form().toMutableList().apply { this[1] = "Lin Example" })
                assertNull(page(success + listOf("收款人：L** Sample", "￥42.50")))
                page(form().toMutableList().apply { this[1] = "Lin Example" })
                paid(page(success + listOf("收款人：L** Example (0123)", "￥42.50")), name = "Lin Example")
            },
            "burst of loading events" to {
                repeat(6) { page(title + "正在加载"); now += 30 }
                for (delay in listOf(400L, 800L, 1_500L)) {
                    val shot = page(title) as CmbTransferFlow.Screenshot
                    assertEquals(CmbTransferFlow.Retry(delay), flow.onOcr("owner", shot, emptyList()))
                    now += delay
                }
                ocr(title)
            },
            "screen off" to {
                repeat(9) { flow.onScreenshotSkipped(page(title) as CmbTransferFlow.Screenshot) }
                ocr(title)
            },
            "confirmation with the form's labels" to {
                page(listOf("确认转账", "收款人", "林示例", "转账金额", "￥42.50", "付款卡", "示例银行(0000)", "确认"))
                paid(page(success))
            },
            "confirmation of another transfer" to {
                page(listOf("确认转账", "收款人", "周示例", "转账金额", "￥42.50", "付款卡", "示例银行(0000)", "确认"))
                assertNull(page(success))
            },
            "masked payee and bank" to { paid(page(success + listOf("收款人：*示例 示例银行", "￥42.50"))) },
            "label with digits under the amount label" to {
                paid(page(success + listOf("收款人", "转账金额", "2小时内到账", "林示例", "￥42.50")))
            },
            "text before the window class" to {
                assertNull(flow.onPage("owner", 8, success, activity = null))
                paid(page(success))
            },
            "written amount mismatch" to { assertNull(page(title + "45.00" + "转账成功")) },
            "different badge count" to { ocr(listOf("关闭,按钮", "转账结果", "更多，有7条未读消息,按钮", "7", "转账记录")) },
            "submitted" to { assertNull(page(badge + "转账已提交" + extras)); assertNull(page(success)) },
            "conflicting status" to { assertNull(page(success + "转账失败" + extras)); assertNull(page(success)) },
            "another payee" to { assertNull(page(success + "收款人：周示例")) },
            "label takes priority" to { assertNull(page(success + listOf("42.50", "金额", "45.00"))) },
            "bare alternatives" to { paid(page(success + listOf("45.00", "42.50"))) },
            "labelled alternatives" to { paid(page(success + listOf("金额45", "转账金额：42.50", "99.00"))) },
            "phone transfer" to {
                page(listOf("手机号转账", "收款人", "周示例", "金额", "42.50", "下一步"))
                assertNull(page(success))
            },
            "different amount" to { page(listOf("林示例", "转账金额：99")); assertNull(page(success)) },
            "company and memo" to {
                page(form("4,500.00").toMutableList().apply {
                    add(7, "千"); add(8, "肆仟伍佰元整")
                    this[1] = "示例（2）有限公司"; this[indexOf("转账附言") + 1] = "还款"
                })
                paid(page(success + "金额4,500"), 450000, "示例（2）有限公司")
            },
            "typed digits" to { for (n in listOf("4", "45", "450", "4,500")) page(form(n)); paid(page(success), 450000) },
            "equal transfers" to { paid(page(success)); page(form()); paid(page(success)) },
            "foreign currency form" to {
                for (marker in listOf("币种：EUR", "币种：eur", "英镑", "USD 42.50")) {
                    page(form().toMutableList().apply { add(0, marker) })
                    assertNull(marker, page(success))
                }
            },
            "expiry" to { now += 299999; page(keypad); now++; assertNull(page(title)) },
        )
        for ((name, run) in cases) {
            flow.clear()
            assertNull(page(form()))
            try { run() } catch (failure: AssertionError) { throw AssertionError(name, failure) }
        }
    }
}
