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
        listOf("￥0.00", "￥12.345", "￥1,234.56", "1,234.56元", "￥999999999999.99").forEach {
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
        listOf(
            "减12.80", "省12.80", "优惠12.80", "余额12.80", "RM12.80", "₩12.80", "-12.80", "：12.80",
            "－12.80", "＋12.80", "，12.80", "(12.80)", "12.80>", "12.80-", "原12.80", "5 12.80", "1,234.56", "￥1,234.56", "12.345", "12.80%", "12.80起", "羊0.00", "羊12", "图标12.80",
            "羊12.80\n羊12.80", "羊12.80\n减1.00",
        ).forEach { assertNull(it, amount(it)) }
        // On its own it is still no payment: only a WeChat success page read twice may use it.
        assertEquals("missing_amount", PaymentOcrText.parse("支付成功\n羊12.80").warning)
        assertNull(PaymentOcrText.singleAmount("羊12.80"))
    }

    @Test fun amountLineShapeNamesKindsOfCharacterOnly() {
        assertEquals("before=H after=-", PaymentOcrText.amountLineShape("支付成功\n羊12.80\n完成"))
        assertEquals("before=A. after=.", PaymentOcrText.amountLineShape("支付成功\nY=12.80,"))
        assertEquals("before=0. after=H", PaymentOcrText.amountLineShape("支付成功\n1,234.56起"))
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

    @Test fun parserRejectsAdditionalForeignCurrenciesIncomingReceiptsAndNegativeAmounts() {
        listOf(
            "支付成功\nJPY ¥1000.00",
            "支付成功\njpy ¥1000.00",
            "支付成功\n日元 ¥1000.00",
            "支付成功\nEUR 20.00\n¥155.00",
            "支付成功\n欧元 ¥100.00",
            "支付成功\nGBP 15.00\n¥135.00",
            "支付成功\n英镑 15.00\n¥135.00",
            "支付成功\nusd 12.80\n¥90.00",
            "支付成功\n收款成功\n¥18.80",
            "支付成功\n收款到账\n¥18.80",
        ).forEach {
            val fields = PaymentOcrText.parse(it)
            assertEquals(it, "unsupported_page", fields.warning)
            assertEquals(it, "excluded_content", fields.detail)
            assertNull(it, fields.amount)
        }
        listOf("支付成功\n-¥18.80", "支付成功\n−¥18.80", "支付成功\n－¥18.80", "支付成功\n-18.80元").forEach {
            val fields = PaymentOcrText.parse(it)
            assertEquals(it, "missing_amount", fields.warning)
            assertNull(it, fields.amount)
        }
        // Word boundaries keep ordinary English merchant names containing currency letters unaffected.
        val cafe = PaymentOcrText.parse("支付成功\n¥18.80\n收款方：Euronews Cafe")
        assertEquals("18.80", cafe.amount)
        assertEquals("Euronews Cafe", cafe.merchant)
    }
}
