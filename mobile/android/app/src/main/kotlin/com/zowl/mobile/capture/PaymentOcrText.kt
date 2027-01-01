package com.zowl.mobile.capture

import java.math.BigDecimal

/** Reads payment facts from text recognised in a payment app window's screenshot. Conservative: never guesses. */
object PaymentOcrText {
    /** detail/lines/amounts are content-free hints for diagnostics only. */
    data class Fields(val amount: String?, val merchant: String?, val warning: String?,
        val detail: String? = null, val lines: Int = 0, val amounts: Int = 0)
    private val successMarkers = listOf("支付成功", "付款成功", "交易成功")
    private val cjk = Regex("[\\u4e00-\\u9fff]")
    private val excluded = Regex("退款|转账|红包|账单详情|交易详情|交易单号|商户单号|支付时间|当前状态|交易关闭|支付失败|待支付|切换到按住说话")
    private val foreign = Regex("美元|港币|[$€£]|日元|日币|欧元|英镑|韩元|港元|澳元|加元|新台币|(?<![A-Za-z])(?:JPY|USD|EUR|GBP|HKD|KRW|AUD|CAD|TWD)(?![A-Za-z])", RegexOption.IGNORE_CASE)
    private val separatedComma = Regex("[,，][^\\S\n]{2,}")
    // Plain digits, or strict thousands groups: one to three digits, then three after every comma.
    private const val WHOLE = "(?:[0-9]{1,3}(?:,[0-9]{3})++|[0-9]+)"
    // Cents, or none: then not the first piece of a number whose comma OCR read as a full-width one.
    private const val CENTS = "(?:\\.[0-9]{1,2}|(?!，\\s?[0-9]{3}))"
    // Nor the last piece of a number whose comma OCR read as a full-width one or set apart.
    private const val STARTS = "(?<![0-9.,])(?!(?<=[0-9][,，]\\s?)[0-9]{3}(?![0-9]))"
    // A line holding nothing but a two-decimal amount; OCR may drop the yen sign or read it as "Y".
    private val standalone = Regex("^[¥￥Yy]?[^\\S\n]*($WHOLE\\.[0-9]{2})$", RegexOption.MULTILINE)

    // The heading must stand alone on its line. OCR commonly turns the brand icon beside it
    // into one or two stray symbols or Latin letters, so those are tolerated; CJK text is not.
    private fun isSuccessLine(line: String): Boolean {
        val compact = line.filterNot(Char::isWhitespace)
        return successMarkers.any { marker ->
            val at = compact.indexOf(marker)
            if (at < 0) return@any false
            val before = compact.substring(0, at)
            val after = compact.substring(at + marker.length)
            before.length <= 2 && after.length <= 2 && !cjk.containsMatchIn(before + after)
        }
    }
    private val decimal = Regex("(?<![0-9])$WHOLE\\.[0-9]{2}(?![0-9])")
    private val money = Regex("(?:[¥￥]\\s*($WHOLE$CENTS)(?![0-9.,])|$STARTS($WHOLE$CENTS)\\s*元)")
    private val labelled = Regex("(?:实付金额|支付金额|付款金额|实付款|实付)[：:\\s]*($WHOLE$CENTS)(?![0-9.,])")

    // What a balance, limit, discount or list price says directly before its number, or as a short
    // line of its own above it: a seller's name stands there too. "余额支付" and "优惠后" name a payment.
    private val notPaidBefore = Regex(
        "(?:(?:余额|剩余|可用|额度|限额|最高|优惠|券面额|折扣金额|立减|已减|满减|减免|抵扣|抵用|券|返现|节省|已省|补贴|原价|划线价|市场价|满)" +
            "(?:金额|共|了|为|约)?(?:[（(]元[）)])?[^\\S\n：:]*[：:]?[^\\S\n]*|[-−－–]\\s*)\\z",
    )
    private val notPaidAbove =
        Regex("(?:^|\n)[^0-9\n]{0,4}(?:余额|额度|限额|优惠|券面额|折扣金额|立减|抵扣|原价|订单号|流水号)(?:金额)?(?:[（(]元[）)])?[：:]?\n(?:[¥￥Yy]\n)?\\z")
    private val notPaidAfter =
        Regex("元?[^\\S\n]*(?:可用|余额|额度|优惠|立减|减免|抵扣|券)[^0-9¥￥\n]{0,4}(?=\n|\\z)")

    /** Whether the number at [range] is written as something other than the amount paid. */
    private fun namedNotPaid(page: String, range: IntRange): Boolean {
        // Neither label can cross a digit. Avoid rescanning the page for every amount.
        var start = range.first
        while (start > 0 && page[start - 1] !in '0'..'9') start--
        val before = page.substring(start, range.first)
        return notPaidBefore.containsMatchIn(before) || notPaidAbove.containsMatchIn(before) ||
            notPaidAfter.matchesAt(page, range.last + 1)
    }

    /** A matched number without its thousands separators, in yuan with two decimals. */
    private fun plain(number: String): String? =
        number.replace(",", "").toBigDecimalOrNull()?.setScale(2)?.toPlainString()

    /** Every two-decimal number in [text] that stands on its own, without thousands separators. */
    fun decimals(text: String): List<String> = resultDecimal.findAll(text).mapNotNull { plain(it.value) }.toList()
    private val resultDecimal = Regex("(?<![0-9.,])$WHOLE\\.[0-9]{2}(?![0-9.,])")

    private val merchant = Regex("^(?:商户名称|收款商户|收款方)[：:]\\s*(.{1,120})$")
    // WeChat's result page for a transfer awaiting receipt names only the payee.
    private val pendingPayee = Regex("^待\\s*(.{1,60}?)\\s*确认收款$")

    private val notAPayee = Regex("金额|实付|付款方式|支付方式|确认收款")

    /** The lines a success page shows between its heading and [amount]; null when either is missing. */
    private fun aboveAmount(text: String, amount: String): List<String>? {
        val lines = lines(text)
        val heading = lines.indexOfFirst(::isSuccessLine)
        val paid = lines.indexOfFirst { line -> decimal.findAll(line).any { plain(it.value) == amount } }
        return if (heading in 0 until paid) lines.subList(heading + 1, paid) else null
    }

    /**
     * WeChat's result page names the seller without a label, on the one line between its heading and
     * the amount. Null when that place holds no line, several, or one that is not a name; a single
     * character is more likely the yen sign, read apart from its amount.
     */
    fun unlabelledPayee(text: String, amount: String): String? = aboveAmount(text, amount)?.singleOrNull()
        ?.takeIf { it.length in 2..120 && it.any(Char::isLetter) && !notAPayee.containsMatchIn(it.filterNot(Char::isWhitespace)) }

    /** How many lines stand where [unlabelledPayee] expects one, for developer tracing only. */
    fun linesAboveAmount(text: String, amount: String): Int? = aboveAmount(text, amount)?.size

    /**
     * A grouped number a balance or discount label names is left out. An ungrouped one still counts
     * and makes the page ambiguous, as it always has.
     */
    private fun amountValues(lines: List<String>): Set<String> {
        val page = separatedComma.replace(lines.joinToString("\n")) { "${it.value.first()} " }
        val shown = (money.findAll(page) + standalone.findAll(page))
            .filterNot { ',' in it.value && namedNotPaid(page, it.range) }
            .map { match -> match.groupValues.drop(1).first(String::isNotEmpty) }
        return (shown + labelled.findAll(page).map { it.groupValues[1] }).mapNotNull(::plain).toSet()
    }

    private fun lines(text: String) = text.lines().map(String::trim).filter(String::isNotEmpty)

    /** A success heading standing alone on its line, whatever else the page shows. */
    fun hasSuccessHeading(text: String): Boolean = text.length <= 12_000 && lines(text).any(::isSuccessLine)

    /** Content-free outline of recognised text, for developer tracing only. */
    fun shape(text: String): String {
        val lines = lines(text)
        return "chars=${text.length} lines=${lines.size} amounts=${amountValues(lines).size} " +
            "numbers=${decimal.findAll(text).count()} success=${lines.any(::isSuccessLine)} " +
            "excluded=${excluded.containsMatchIn(text) || foreign.containsMatchIn(text)}"
    }

    // A cashier's offer: "有立减0.50元可选" under the amount. Not what is charged.
    private val offer = Regex("减|优惠|红包|抵扣|返现|券|可选")

    /** A cashier's text without its offer lines; the amount it charges stands on a line of its own. */
    fun withoutOffers(text: String): String = text.lines().filterNot(offer::containsMatchIn).joinToString("\n")

    /** How many offer lines [withoutOffers] drops, for developer tracing only. */
    fun offerLines(text: String): Int = text.lines().count(offer::containsMatchIn)

    /** How many distinct amounts a page shows. */
    /** Every amount a page shows, in yuan with two decimals. */
    fun amounts(text: String): Set<String> = amountValues(lines(text))

    /** The one amount a page shows, in yuan with two decimals; null when it shows none or several. */
    fun singleAmount(text: String): String? {
        if (text.length > 12_000) return null
        return amountValues(lines(text)).singleOrNull()
            ?.takeIf { it.toBigDecimal() > BigDecimal.ZERO && it.toBigDecimal() <= BigDecimal("99999999.99") }
    }

    private class AmountLine(val before: String, val amount: String, val after: String, val paid: Boolean)

    /** The line around the page's only two-decimal number; null when it shows none or several. */
    private fun amountLine(text: String): AmountLine? {
        if (text.length > 12_000) return null
        val page = lines(text).joinToString("\n")
        val match = decimal.findAll(page).singleOrNull() ?: return null
        val line = page.substring(0, match.range.first).substringAfterLast('\n') to
            page.substring(match.range.last + 1).substringBefore('\n')
        fun beside(part: String) = part.filterNot(Char::isWhitespace)
        val paid = ',' !in match.value || (!foreign.containsMatchIn(page) &&
            !namedNotPaid(page, match.range.first - line.first.length..match.range.last))
        return AmountLine(beside(line.first), match.value, beside(line.second), paid)
    }

    // One character that names a discount, refund or balance rather than standing in for the sign.
    private const val AMOUNT_LABELS = "减省惠券折返退赠送领奖余共满抵优原立补免扣充赚"
    private const val NEVER_A_SIGN = ".,:+-−–—．，：＋－()（）[]【】"
    private const val STRAY_MARKS = ".,'·•。，"

    private fun otherCurrency(char: Char) = char.category == CharCategory.CURRENCY_SYMBOL && char !in "¥￥"

    /**
     * The page's only two-decimal number when OCR read the yen sign beside it as something else:
     * at most two characters before it, no more than one a letter or CJK character, and at most one
     * stray mark after it. Weaker than [singleAmount], so callers must have a success page and ask twice.
     */
    fun amountWithMisreadSign(text: String): String? {
        val line = amountLine(text) ?: return null
        val sign = line.before.length <= 2 && line.before.count(Char::isLetter) <= 1 &&
            line.before.none { it.isDigit() || it in NEVER_A_SIGN || it in AMOUNT_LABELS || otherCurrency(it) }
        val end = line.after.length <= 1 && line.after.all { it in STRAY_MARKS }
        return if (sign && end && line.paid) singleAmount(line.amount) else null
    }

    /** What stands beside the page's only two-decimal number, as kinds of character only. */
    fun amountLineShape(text: String): String {
        val line = amountLine(text) ?: return "none"
        fun kinds(part: String) = part.take(4).map {
            when {
                it.isDigit() -> '0'
                cjk.matches(it.toString()) -> 'H'
                it.isLetter() -> 'A'
                else -> '.'
            }
        }.joinToString("").ifEmpty { "-" } + if (part.length > 4) "+" else ""
        return "before=${kinds(line.before)} after=${kinds(line.after)}"
    }

    // The member list repeats "已支付" for other people. Only the summary above its counts is ours.
    private val memberCount = Regex("[0-9]+人(?:未支付|已支付)")
    private val myPayment = Regex("^已支付[¥￥Yy]?($WHOLE[.][0-9]{2})$")
    private val share = Regex("每份金额[：:]?[¥￥Yy]?($WHOLE[.][0-9]{2})(?![0-9.])")

    private class CollectionSummary(lines: List<String>) {
        private val compact = lines.map { line -> line.filterNot(Char::isWhitespace) }
        private val counts = compact.indexOfFirst(memberCount::containsMatchIn)
        private val summary = if (counts < 0) compact else compact.take(counts)
        private val heading = summary.indexOfFirst { it.endsWith("发起的群收款") }
        private val paid = summary.indices.singleOrNull { summary[it].startsWith("已支付") }
        private val header = summary.joinToString("")
        private val perPerson = share.find(header)?.groupValues?.get(1)
        private val ownAmount = if (paid != null && counts > 0 && paid >= counts - 2) {
            myPayment.matchEntire(summary.drop(paid).joinToString(""))?.groupValues?.get(1)
        } else null

        fun amount(): String? {
            if (heading < 0 || paid == null || paid <= heading || ownAmount == null) return null
            if (excluded.containsMatchIn(header) || foreign.containsMatchIn(header) || "已取消" in header || "未支付" in header) return null
            if (perPerson != null && plain(ownAmount) != plain(perPerson)) return null
            return singleAmount(ownAmount)
        }

        fun shape() = "heading=${heading >= 0} memberCounts=${counts >= 0}" +
            " ownPaid=${ownAmount != null} share=${perPerson != null}"
    }

    fun collectionShape(text: String) = CollectionSummary(lines(text)).shape()

    fun parse(text: String, collectionReturn: Boolean = false): Fields {
        if (text.isBlank()) return Fields(null, null, "empty_text")
        if (text.length > 12_000) return Fields(null, null, "too_much_text")
        val lines = lines(text)
        if (collectionReturn) {
            CollectionSummary(lines).amount()?.let { return Fields(it, null, null, lines = lines.size, amounts = 1) }
        }
        if (lines.none(::isSuccessLine)) return Fields(null, null, "unsupported_page", "no_success_marker", lines.size)
        if (excluded.containsMatchIn(text) || foreign.containsMatchIn(text)) return Fields(null, null, "unsupported_page", "excluded_content", lines.size)
        val values = amountValues(lines)
        // Discounts/balances are deliberately not ranked: a page with several amounts yields none.
        val amount = values.singleOrNull()?.takeIf { it.toBigDecimal() > BigDecimal.ZERO && it.toBigDecimal() <= BigDecimal("99999999.99") }
        val merchants = lines.mapNotNull {
            (merchant.matchEntire(it) ?: pendingPayee.matchEntire(it))?.groupValues?.get(1)?.trim()?.ifBlank { null }
        }.toSet()
        return Fields(amount, merchants.singleOrNull(), when {
            values.size > 1 -> "multiple_amounts"
            amount == null -> "missing_amount"
            else -> null
        }, null, lines.size, values.size)
    }
}
