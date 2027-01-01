package com.zowl.mobile.capture

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Random

/**
 * Model-based and seeded randomized testing of payment text parsing across
 * accessibility node pages, OCR pages, shopping panels, and CMB transfers.
 */
class PaymentTextParsingModelTest {
    private val time = 1_784_100_000_000L

    private fun evalPage(
        packageName: String,
        lines: List<String>,
        session: String = "s-1",
    ) = PaymentPageParser.evaluate(packageName, lines, time, session, "dev-1")

    private fun assertNoUnpairedSurrogates(label: String, text: String?) {
        if (text == null) return
        var i = 0
        while (i < text.length) {
            val ch = text[i]
            if (Character.isHighSurrogate(ch)) {
                assertTrue(
                    "$label contains unpaired high surrogate at $i in length=${text.length}",
                    i + 1 < text.length && Character.isLowSurrogate(text[i + 1]),
                )
                i += 2
            } else {
                assertFalse("$label contains unpaired low surrogate at $i", Character.isLowSurrogate(ch))
                i++
            }
        }
    }

    @Test
    fun accessibilityParserHandlesWeirdValidAmountsAndMerchants() {
        // Thousands separators, half/full-width yen, yuan suffix, split nodes, discounted paid label
        val cases = listOf(
            "grouped yen" to Pair(
                listOf("支付成功", "¥1,234.56", "收款方：☕️山岚咖啡🍰", "完成"),
                123_456L to "☕️山岚咖啡🍰",
            ),
            "fullwidth yen and space" to Pair(
                listOf("付款成功", "￥ 12,345.00", "商户名称：🔥海底捞火锅🌶️", "完成支付"),
                1_234_500L to "🔥海底捞火锅🌶️",
            ),
            "split grouped amount" to Pair(
                listOf("支付成功", "￥", "1,280", ".50", "返回商家"),
                128_050L to null,
            ),
            "rmb prefix" to Pair(
                listOf("支付成功", "人民币 88.80", "完成"),
                8_880L to null,
            ),
            "yuan suffix with nbsp" to Pair(
                listOf("支付成功", "1,000.05\u00A0元", "完成"),
                100_005L to null,
            ),
            "explicit paid label over original and discount" to Pair(
                listOf("支付成功", "原价 ¥30.00", "优惠 -¥6.20", "实付金额：¥23.80", "完成"),
                2_380L to null,
            ),
            "explicit paid label next line" to Pair(
                listOf("支付成功", "订单金额", "¥50.00", "实付款", "¥", "42", ".50", "完成"),
                4_250L to null,
            ),
            "one fen boundary" to Pair(
                listOf("支付成功", "¥0.01", "完成"),
                1L to null,
            ),
            "max amount boundary" to Pair(
                listOf("支付成功", "¥99,999,999.99", "完成"),
                9_999_999_999L to null,
            ),
        )

        for ((label, spec) in cases) {
            val (lines, expected) = spec
            val result = evalPage(PaymentPageParser.ALIPAY_PACKAGE, lines)
            assertTrue("$label should capture, got $result", result is PaymentNotificationEvaluation.Captured)
            val payment = (result as PaymentNotificationEvaluation.Captured).payment
            assertEquals("$label amount", expected.first, payment.amountMinor)
            assertEquals("$label merchant", expected.second, payment.merchantName)
            assertNoUnpairedSurrogates(label, payment.merchantName)
        }
    }

    @Test
    fun accessibilityParserRejectsNegativeDirectionsForeignMalformedAndAmbiguous() {
        val rejectedCases = listOf(
            // Negative / non-expense directions
            "refund" to listOf("支付成功", "退款", "¥18.80", "完成"),
            "transfer" to listOf("支付成功", "转账", "¥18.80", "完成"),
            "red packet" to listOf("支付成功", "微信红包", "¥18.80", "完成"),
            "incoming receipt" to listOf("收款成功", "¥18.80", "完成"),
            "payment failed" to listOf("支付失败", "¥18.80", "完成"),
            "pending payment" to listOf("待支付", "¥18.80", "完成"),
            "negative sign ascii" to listOf("支付成功", "-¥18.80", "完成"),
            "negative sign unicode minus" to listOf("支付成功", "−¥18.80", "完成"),
            "negative sign fullwidth minus" to listOf("支付成功", "－¥18.80", "完成"),
            "negative yuan suffix" to listOf("支付成功", "-18.80元", "完成"),
            // Foreign currencies (upper, lower, symbols)
            "usd upper" to listOf("支付成功", "USD 12.00", "¥85.00", "完成"),
            "usd lower" to listOf("支付成功", "usd 12.00", "¥85.00", "完成"),
            "jpy upper" to listOf("支付成功", "JPY ¥1000.00", "完成"),
            "jpy lower" to listOf("支付成功", "jpy ¥1000.00", "完成"),
            "yen word" to listOf("支付成功", "日元 ¥1000.00", "完成"),
            "gbp symbol" to listOf("支付成功", "£15.00", "¥135.00", "完成"),
            "gbp code" to listOf("支付成功", "GBP 15.00", "¥135.00", "完成"),
            "gbp word" to listOf("支付成功", "英镑 15.00", "¥135.00", "完成"),
            "eur lower" to listOf("支付成功", "eur 20.00", "¥160.00", "完成"),
            "hkd lower" to listOf("支付成功", "hkd 50.00", "¥45.00", "完成"),
            // Malformed / out of bounds / ambiguous
            "leading comma" to listOf("支付成功", "¥,234.56", "完成"),
            "bad grouping" to listOf("支付成功", "¥1,23.45", "完成"),
            "double comma" to listOf("支付成功", "¥1,,234.56", "完成"),
            "three decimals" to listOf("支付成功", "¥12.345", "完成"),
            "zero amount" to listOf("支付成功", "¥0.00", "完成"),
            "over max" to listOf("支付成功", "¥100,000,000.00", "完成"),
            "multiple different amounts" to listOf("支付成功", "¥18.80", "¥20.00", "完成"),
        )

        val failures = mutableListOf<String>()
        for ((label, lines) in rejectedCases) {
            val result = evalPage(PaymentPageParser.ALIPAY_PACKAGE, lines)
            if (result !is PaymentNotificationEvaluation.Rejected) {
                failures += "$label unexpectedly accepted: $result"
            }
        }
        assertTrue("Expected rejections failed:\n${failures.joinToString("\n")}", failures.isEmpty())
    }

    @Test
    fun ocrParserRejectsForeignCurrenciesAndNegativeDirections() {
        val rejectedOcr = listOf(
            "refund" to "支付成功\n退款\n¥18.80",
            "transfer" to "支付成功\n转账\n¥18.80",
            "red packet" to "支付成功\n红包\n¥18.80",
            "usd" to "支付成功\nUSD 12.80\n¥90.00",
            "usd lower" to "支付成功\nusd 12.80\n¥90.00",
            "hkd" to "支付成功\nHKD 50.00\n¥45.00",
            "jpy upper" to "支付成功\nJPY ¥1000.00",
            "jpy lower" to "支付成功\njpy ¥1000.00",
            "yen word" to "支付成功\n日元 ¥1000.00",
            "eur word" to "支付成功\n欧元 ¥100.00",
            "eur code" to "支付成功\nEUR 20.00\n¥155.00",
            "gbp word" to "支付成功\n英镑 15.00\n¥135.00",
            "gbp code" to "支付成功\nGBP 15.00\n¥135.00",
            "negative ascii" to "支付成功\n-¥18.80",
            "negative unicode" to "支付成功\n−¥18.80",
            "negative bare" to "支付成功\n-18.80",
            "too long" to "支付成功\n¥18.80\n" + "商".repeat(12_001),
            "incoming receipt" to "支付成功\n收款成功\n¥18.80",
        )

        val failures = mutableListOf<String>()
        for ((label, text) in rejectedOcr) {
            val fields = PaymentOcrText.parse(text)
            if (fields.amount != null) {
                failures += "$label unexpectedly parsed amount=${fields.amount} (warning=${fields.warning})"
            }
        }
        assertTrue("OCR rejections failed:\n${failures.joinToString("\n")}", failures.isEmpty())
    }

    @Test
    fun longEmojiMerchantTruncationNeverProducesUnpairedSurrogates() {
        // 119 BMP chars + 1 emoji (2 UTF-16 code units) => 121 chars, take(120) splits the surrogate!
        val merchant119PlusEmoji = "店".repeat(119) + "☕".let { "🍰" } // 🍰 is U+1F370 (surrogate pair)
        val cleaned = PaymentParserSupport.cleanMerchant(merchant119PlusEmoji)
        assertNotNull(cleaned)
        assertNoUnpairedSurrogates("cleanMerchant 119+emoji", cleaned)

        val longEmojiOnly = "🍰".repeat(80) // 160 UTF-16 code units
        val cleanedEmoji = PaymentParserSupport.cleanMerchant(longEmojiOnly)
        assertNotNull(cleanedEmoji)
        assertNoUnpairedSurrogates("cleanMerchant emoji-only", cleanedEmoji)

        val scrubbed = OrderContextScrubber.scrub(listOf("商".repeat(119) + "🍰" + "品"))
        assertNoUnpairedSurrogates("OrderContextScrubber 119+emoji", scrubbed.lines.single())
    }

    @Test
    fun seededRandomizedWeirdTextFuzzingPreservesAmountAndDirectionInvariants() {
        val rng = Random(20270101L)
        val signs = listOf("¥", "￥", "¥ ", "￥ ", "人民币", "人民币 ")
        val emojis = listOf("☕", "🍰", "🔥", "🌶️", "🍜", "🛒", "👍")
        val excludedMarkers = listOf("退款", "转账", "红包", "收款成功", "支付失败", "待支付", "账单详情", "交易详情")
        val foreignMarkers = listOf("USD", "HKD", "EUR", "JPY", "$", "€", "美元", "港币", "欧元", "日元")

        var checked = 0
        repeat(500) { iter ->
            val yuan = rng.nextInt(999_999) + 1
            val fen = rng.nextInt(100)
            val expectedMinor = yuan * 100L + fen
            val rawDecimal = if (rng.nextBoolean()) {
                // with thousands separator
                val intStr = yuan.toString()
                val grouped = intStr.reversed().chunked(3).joinToString(",").reversed()
                "$grouped.${fen.toString().padStart(2, '0')}"
            } else {
                "$yuan.${fen.toString().padStart(2, '0')}"
            }
            val sign = signs[rng.nextInt(signs.size)]
            val amountStr = if (rng.nextInt(4) == 0) "${rawDecimal}元" else "$sign$rawDecimal"

            val emoji = emojis[rng.nextInt(emojis.size)]
            val merchantRaw = if (rng.nextInt(5) == 0) {
                "商".repeat(110 + rng.nextInt(25)) + emoji + "店"
            } else {
                "${emoji}测试商户_${iter % 17}$emoji"
            }

            when (rng.nextInt(5)) {
                0 -> {
                    // Clean valid page
                    val lines = listOf("支付成功", amountStr, "收款方：$merchantRaw", "完成")
                    val res = evalPage(PaymentPageParser.ALIPAY_PACKAGE, lines, session = "rand-$iter")
                    assertTrue("iter=$iter clean valid should capture: $lines -> $res", res is PaymentNotificationEvaluation.Captured)
                    val p = (res as PaymentNotificationEvaluation.Captured).payment
                    assertEquals("iter=$iter amount", expectedMinor, p.amountMinor)
                    assertNoUnpairedSurrogates("iter=$iter merchant", p.merchantName)
                }
                1 -> {
                    // Discounted page with explicit paid label
                    val extra = (yuan + rng.nextInt(50) + 1)
                    val orig = "¥$extra.${fen.toString().padStart(2, '0')}"
                    val lines = listOf("支付成功", "原价 $orig", "实付金额：$amountStr", "收款方：$merchantRaw", "完成")
                    val res = evalPage(PaymentPageParser.WECHAT_PACKAGE, lines, session = "rand-$iter")
                    assertTrue("iter=$iter labelled paid should capture: $lines -> $res", res is PaymentNotificationEvaluation.Captured)
                    assertEquals(expectedMinor, (res as PaymentNotificationEvaluation.Captured).payment.amountMinor)
                }
                2 -> {
                    // Excluded direction: must NEVER capture
                    val mark = excludedMarkers[rng.nextInt(excludedMarkers.size)]
                    val lines = listOf("支付成功", mark, amountStr, "完成")
                    val res = evalPage(PaymentPageParser.ALIPAY_PACKAGE, lines, session = "rand-$iter")
                    assertTrue("iter=$iter excluded '$mark' must reject: $res", res is PaymentNotificationEvaluation.Rejected)
                }
                3 -> {
                    // Foreign currency: must NEVER capture
                    val mark = foreignMarkers[rng.nextInt(foreignMarkers.size)]
                    val lines = listOf("支付成功", "$mark $rawDecimal", amountStr, "完成")
                    val res = evalPage(PaymentPageParser.ALIPAY_PACKAGE, lines, session = "rand-$iter")
                    assertTrue("iter=$iter foreign '$mark' must reject: $res", res is PaymentNotificationEvaluation.Rejected)
                }
                4 -> {
                    // Multiple distinct unlabelled amounts: must NEVER guess
                    val otherMinor = expectedMinor + 100L + rng.nextInt(500)
                    val otherStr = "¥${otherMinor / 100}.${(otherMinor % 100).toString().padStart(2, '0')}"
                    val lines = listOf("支付成功", amountStr, otherStr, "完成")
                    val res = evalPage(PaymentPageParser.ALIPAY_PACKAGE, lines, session = "rand-$iter")
                    assertTrue("iter=$iter multiple unlabelled amounts must reject: $res", res is PaymentNotificationEvaluation.Rejected)
                }
            }
            checked++
        }
        assertEquals(500, checked)
    }
}
