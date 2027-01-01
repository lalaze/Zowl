package com.zowl.mobile.capture

import org.junit.Assert.*
import org.junit.Test

class PaymentOcrTextTest {
    @Test fun groupCollectionUsesOnlyMyPaidLineBeforeTheMemberCounts() {
        val header = "甲发起的群收款\n共￥36.00，均摊为3份，每份金额￥12.00\n活动收款"
        val members = "1人未支付，1人已支付\n乙\n待支付 ￥12.00\n丙\n已支付 ￥12.00"
        fun page(result: String) = "$header\n$result\n$members"
        val paid = page("已支付￥12.00")
        assertNull(PaymentOcrText.parse(paid).amount)
        assertFalse(PaymentOcrText.hasSuccessHeading(paid))
        for (line in listOf("已支付￥12.00", "已 支 付 ¥ 12.00", "已支付\nY12.00", "已支付12.00")) {
            assertEquals("12.00", PaymentOcrText.parse(page(line), collectionReturn = true).amount)
        }
        listOf(
            page(""), page("待支付￥12.00"), page("未支付￥12.00"), page("其他人已支付￥12.00"),
            page("已支付￥0.00"), page("已支付￥1.00\n已支付￥2.00"), page("已支付￥12.345"),
            page("已支付￥36.00"), page("已支付￥12.00\n退款"), page("已支付￥12.00\n支付失败"),
            page("已支付￥12.00\n已取消"), page("已支付￥12.00\n美元"), "账单详情\n$paid",
            "已支付￥12.00\n$members", "$header\n已支付￥12.00\n丙\n已支付￥12.00",
        ).forEach { assertNull(it, PaymentOcrText.parse(it, collectionReturn = true).amount) }
    }

    @Test fun parserRequiresExplicitSuccessAndNeverGuessesMissingFacts() {
        val fields = PaymentOcrText.parse("支付成功\n￥12.80\n收款方：山岚咖啡\n完成")
        assertEquals("12.80", fields.amount)
        assertEquals("山岚咖啡", fields.merchant)
        assertNull(fields.warning)
        assertNull(PaymentOcrText.parse("支付成功\n¥12.80\n完成").merchant)
        assertEquals("missing_amount", PaymentOcrText.parse("付款成功\n完成").warning)
        assertEquals("12.80", PaymentOcrText.parse("付款成功\n实付金额\n12.80\n完成").amount)
    }

    @Test fun parserRejectsHistoricalChatRefundForeignAndEmptyText() {
        assertEquals("empty_text", PaymentOcrText.parse(" \n").warning)
        listOf("好友说支付成功\n￥12.80", "支付成功\n退款\n￥12.80", "交易详情\n支付成功\n￥12.80",
            "支付成功\nUSD 12.80", "支付成功\n港币￥12.80", "切换到按住说话\n支付成功\n￥12.80").forEach {
            assertEquals("unsupported_page", PaymentOcrText.parse(it).warning)
            assertNull(PaymentOcrText.parse(it).amount)
        }
        assertEquals("too_much_text", PaymentOcrText.parse("a".repeat(12001)).warning)
    }

    @Test fun ambiguityNeverRanksAmountsOrMerchants() {
        val fields = PaymentOcrText.parse("支付成功\n实付金额12.80\n优惠￥2.00\n收款方：甲\n收款方：乙")
        assertEquals("multiple_amounts", fields.warning)
        assertNull(fields.amount)
        assertNull(fields.merchant)
        assertEquals("12.80", PaymentOcrText.parse("支付成功\n￥12.80\n12.8元").amount)
        listOf("￥0.00", "￥12.345", "￥999999999999.99").forEach {
            assertNull(PaymentOcrText.parse("支付成功\n$it").amount)
        }
    }

    @Test fun headingToleratesIconNoiseAndBareAmountLinesButNotSurroundingWords() {
        // The WeChat result page as a screenshot: brand icon beside the heading, payee line, bare amount.
        listOf("支付成功", "O 支付成功", "© 支付成功", "✓支付成功", "支 付 成 功", "支付成功 >").forEach { heading ->
            val fields = PaymentOcrText.parse("$heading\n待某某（昵称）确认收款\n¥1.00")
            assertNull(heading, fields.warning)
            assertEquals(heading, "1.00", fields.amount)
        }
        listOf("1.00", "Y1.00", "¥ 1.00", "￥1.00").forEach {
            assertEquals(it, "1.00", PaymentOcrText.parse("支付成功\n$it").amount)
        }
        listOf("好友说支付成功", "支付成功了吗", "ABC支付成功", "等待支付成功通知").forEach {
            val fields = PaymentOcrText.parse("$it\n¥1.00")
            assertEquals(it, "unsupported_page", fields.warning)
            assertEquals(it, "no_success_marker", fields.detail)
        }
        assertEquals("excluded_content", PaymentOcrText.parse("支付成功\n转账给某某\n¥1.00").detail)
        assertEquals("missing_amount", PaymentOcrText.parse("支付成功\n10:30\n1.5").warning)
        assertEquals("multiple_amounts", PaymentOcrText.parse("支付成功\n1.00\n2.00").warning)
    }

    @Test fun misreadYenSignIsAtMostAStrayGlyphBesideTheOnlyNumber() {
        fun amount(line: String) = PaymentOcrText.amountWithMisreadSign("支付成功\n山岚咖啡\n$line\n完成")
        listOf("羊12.80", "半 12.80", "V12.80", "Y=12.80", "\\12.80", "¥12.80.", "12.80").forEach {
            assertEquals(it, "12.80", amount(it))
        }
        listOf("羊1,234.56", "Y=1,234.56", "¥1,234.56.", "1,234.56").forEach {
            assertEquals(it, "1234.56", amount(it))
        }
        listOf(
            "减12.80", "省12.80", "优惠12.80", "余额12.80", "RM12.80", "₩12.80", "-12.80", "：12.80",
            "－12.80", "＋12.80", "，12.80", "(12.80)", "12.80>", "12.80-", "原12.80", "5 12.80", "羊12,34.56", "羊1,23.45", "羊1234,567.89", "羊,234.56", "减1,234.56", "-1,234.56", "1,234.567", "12.345", "12.80%", "12.80起", "羊0.00", "羊12", "图标12.80",
            "羊12.80\n羊12.80", "羊12.80\n减1.00",
        ).forEach { assertNull(it, amount(it)) }
        // On its own it is still no payment: only a WeChat success page read twice may use it.
        assertEquals("missing_amount", PaymentOcrText.parse("支付成功\n羊12.80").warning)
        assertNull(PaymentOcrText.singleAmount("羊12.80"))
    }

    @Test fun amountLineShapeNamesKindsOfCharacterOnly() {
        assertEquals("before=H after=-", PaymentOcrText.amountLineShape("支付成功\n羊12.80\n完成"))
        assertEquals("before=A. after=.", PaymentOcrText.amountLineShape("支付成功\nY=12.80,"))
        assertEquals("before=- after=H", PaymentOcrText.amountLineShape("支付成功\n1,234.56起"))
        assertEquals("before=0. after=H", PaymentOcrText.amountLineShape("支付成功\n1,23.45起"))
        assertEquals("before=HHHH+ after=-", PaymentOcrText.amountLineShape("支付成功\n山岚咖啡馆12.80"))
        assertEquals("none", PaymentOcrText.amountLineShape("支付成功\n完成"))
        assertEquals("none", PaymentOcrText.amountLineShape("支付成功\n羊12.80\n羊2.00"))
    }

    @Test fun billDetailWithASuccessStatusIsNeverANewPayment() {
        listOf("当前状态\n支付成功\n¥12.80", "支付成功\n¥12.80\n支付时间 2026年11月13日", "支付成功\n¥12.80\n交易单号 4200001",
            "支付成功\n¥12.80\n商户单号 88").forEach {
            val fields = PaymentOcrText.parse(it)
            assertEquals(it, "unsupported_page", fields.warning)
            assertEquals(it, "excluded_content", fields.detail)
        }
    }

    @Test fun strictThousandsGroupsAreReadAsOneAmount() {
        mapOf(
            "¥1,234.56" to "1234.56", "￥ 1,234.56" to "1234.56", "¥\n1,234.56" to "1234.56", "Y1,234.56" to "1234.56",
            "1,234.56" to "1234.56", "1,234.56元" to "1234.56", "¥12,345" to "12345.00", "¥123,456.7" to "123456.70",
            "¥1,234,567.89" to "1234567.89", "¥99,999,999.99" to "99999999.99", "实付金额\n1,234.56" to "1234.56",
            "实付款：¥1,234.56" to "1234.56", "¥1,234.56\n1234.56元" to "1234.56",
            "零钱余额支付 ¥1,234.56" to "1234.56", "优惠后 ¥1,234.56" to "1234.56",
            "¥12.80，345号" to "12.80", "共3，12.80元" to "12.80",
        ).forEach { (shown, amount) ->
            assertEquals(shown, amount, PaymentOcrText.parse("支付成功\n$shown\n完成").amount)
            assertEquals(shown, amount, PaymentOcrText.singleAmount(shown))
        }
    }

    @Test fun malformedGroupsDatesAndOrderNumbersAreNeverAmounts() {
        listOf(
            "¥1,23", "1,23元", "¥1,23.45", "¥12,34.5", "12,34.5元", "12,34.56", "¥1234,567.89", "¥1,2345.67",
            "¥,234.56", "¥1,,234.56", "¥1,234,5", "¥1,234,56.78", "¥1,234.567", "¥1,234.", "¥1, 234.56", "¥1，234.56", "1，234.56元", "1, 234.56元", "实付1，234.56",
            "1.234,56元", "¥0,000.00", "¥100,000,000.00", "实付金额1,23", "实付金额 12,34.5",
            "2027,001,01", "2027-01-01 10:30", "2027年1月1日", "订单号 202,701,011,234", "流水 1,234,567",
        ).forEach {
            assertNull(it, PaymentOcrText.parse("支付成功\n$it\n完成").amount)
            assertNull(it, PaymentOcrText.amountWithMisreadSign("支付成功\n$it\n完成"))
        }
    }

    @Test fun groupedBalancesAndDiscountsNeitherBecomeNorHideTheAmountPaid() {
        listOf(
            "优惠券面额¥1,000.00", "优惠券面额：\n¥1,000.00", "折扣金额：¥1,000.00",
            "余额 ¥1,234.56", "账户余额：1,234.56元", "可用余额（元） ¥1,234.56", "零钱余额\n¥1,234.56", "账户余额\n1,234.56",
            "余额宝（剩余¥1,234.56）", "花呗 1,234.56元可用", "单笔限额50,000元", "优惠 -¥1,234.56", "优惠金额：¥1,234.56",
            "-¥1,234.56", "-1,234.56元", "原价 ¥1,234.56", "满1,000元", "¥1,000元优惠券", "立减1,000.00元",
        ).forEach {
            assertNull(it, PaymentOcrText.parse("支付成功\n$it\n完成").amount)
            assertNull(it, PaymentOcrText.amountWithMisreadSign("支付成功\n$it\n完成"))
            assertEquals(it, "12.80", PaymentOcrText.parse("支付成功\n¥12.80\n$it\n完成").amount)
            assertEquals(it, "2345.60", PaymentOcrText.parse("支付成功\n¥2,345.60\n$it\n完成").amount)
        }
        // Two amounts no label tells apart stay ambiguous, whichever of them is grouped.
        listOf("¥1,234.56\n¥12.80", "¥1,234.56\n¥2,345.60", "¥1,234.56\n优惠 ¥20.00", "¥1,234.56 优惠 ¥20.00").forEach {
            assertEquals(it, "multiple_amounts", PaymentOcrText.parse("支付成功\n$it").warning)
        }
    }

    @Test fun groupedNonPaymentsDoNotCompeteWithThePayment() {
        listOf(
            "余额\n¥\n1,234.56", "可用余额约¥1,234.56", "订单号\n1,234.56", "流水号：\n1,234.56",
            "优惠金额\n￥\n1,234.56", "1,  234.56元", "1，  234.56元",
        ).forEach {
            assertNull(it, PaymentOcrText.parse("支付成功\n$it").amount)
            assertNull(it, PaymentOcrText.amountWithMisreadSign("支付成功\n$it"))
            assertEquals(it, "12.80", PaymentOcrText.parse("支付成功\n¥12.80\n$it").amount)
        }
    }

    @Test fun foreignGroupedAmountsAreNotYuan() {
        listOf("日元\n¥1,234.56", "¥1,234.56 JPY", "EUR\n1,234.56", "usd 1,234.56元").forEach {
            assertNull(it, PaymentOcrText.parse("支付成功\n$it").amount)
        }
    }

    @Test(timeout = 1500) fun densePagesStayWithinTheOcrBudget() {
        val text = "支付成功\n" + "¥1,234.56\n".repeat(1199)
        assertEquals("1234.56", PaymentOcrText.parse(text).amount)
        assertEquals("none", PaymentOcrText.amountLineShape("9".repeat(11999)))
    }

    @Test fun aSellerAboveAGroupedAmountIsKeptWhateverItsNameEndsWith() {
        listOf("小满", "山岚咖啡", "通用礼品券", "省心超市").forEach { seller ->
            val page = "支付成功\n$seller\n¥1,234.56\n完成"
            assertEquals(seller, "1234.56", PaymentOcrText.parse(page).amount)
            assertEquals(seller, PaymentOcrText.unlabelledPayee(page, "1234.56"))
        }
    }

    @Test fun aGroupCollectionShareMayBeGrouped() {
        fun page(paid: String, share: String) = "甲发起的群收款\n共￥3,703.68，均摊为3份，每份金额￥$share\n已支付￥$paid\n1人未支付，1人已支付"
        fun amount(text: String) = PaymentOcrText.parse(text, collectionReturn = true).amount
        assertEquals("1234.56", amount(page("1,234.56", "1,234.56")))
        assertEquals("1234.56", amount(page("1,234.56", "1234.56")))
        assertNull(amount(page("1,234.56", "1,234.50")))
        assertNull(amount(page("12,34.56", "1,234.56")))
    }
}
