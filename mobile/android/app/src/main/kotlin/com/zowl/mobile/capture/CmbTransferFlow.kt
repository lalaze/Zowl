package com.zowl.mobile.capture

/** One outgoing transfer. Only a fresh form can arm another result, even in the same WebView. */
internal class CmbTransferFlow(private val now: () -> Long) {
    private class Pending(val owner: String, val amount: Long, val payee: String, val seen: Long) {
        var attempts = 0
        var rereads = 0
        var nextReadAt = 0L
        var nextShotAt = 0L
        var reading: Screenshot? = null
    }

    sealed interface Action
    class Screenshot(val windowId: Int) : Action
    class Paid(val amount: Long, val payee: String) : Action {
        private val session = PaymentPageSession()

        fun candidate(installationId: String, capturedAt: Long) = PaymentPageParser.pageCandidate(
            "cmb", PaymentPageParser.CMB_PACKAGE, installationId, session.id, capturedAt,
            listOf("转账成功", amount.toString(), payee), amount, payee,
        )
    }
    data class Retry(val delay: Long) : Action

    private var pending: Pending? = null

    fun clear() {
        pending = null
    }

    fun isWaiting(owner: String): Boolean = waiting(owner) != null

    /** Whether a window of this Activity is worth reading now. Unlike [onWindow] it changes nothing. */
    fun reads(activity: String?): Boolean = activity == null || activity == ACTIVITY || pending != null

    private fun waiting(owner: String): Pending? {
        val transfer = pending ?: return null
        if (transfer.owner != owner || now() - transfer.seen >= 300_000L) {
            clear()
            return null
        }
        return transfer
    }

    fun onWindow(packageName: String?, activity: String?): Boolean {
        if (packageName != PaymentPageParser.CMB_PACKAGE) return false
        if (activity == MAIN_ACTIVITY) clear()
        return activity == ACTIVITY || pending != null
    }

    fun onPage(
        owner: String,
        windowId: Int,
        lines: List<String>,
        firstCut: Int? = null,
        activity: String? = ACTIVITY,
    ): Action? {
        val transfer = waiting(owner)
        if (activity != ACTIVITY) {
            // A new window's text can arrive before its class does.
            if (activity == null && "转账结果" in lines) return null
            if (transfer != null && ("下一步" in lines || !continues(transfer, body(lines)))) clear()
            return null
        }
        val formFields = "付款卡" in lines && "转账金额" in lines && "收款人" in lines
        // A confirmation of this same transfer repeats the form's labels, but not the card's balance.
        val confirming = transfer != null && "下一步" !in lines && lines.none { it.startsWith("可用余额") } &&
            continues(transfer, body(lines))
        if ("下一步" in lines || (formFields && "转账结果" !in lines && !confirming)) {
            pending = if (firstCut != null && firstCut <= lines.indexOf("下一步")) null else form(owner, lines)
            return null
        }
        if (transfer == null) return null
        val body = body(lines)
        if ("转账结果" !in lines) {
            if (!continues(transfer, body)) clear()
            return null
        }
        if (firstCut != null || "招商银行安全输入" in lines) {
            clear()
            return null
        }
        if (body.isNotEmpty()) return result(transfer, body, ::rereadNodes)
        if (transfer.reading != null || windowId < 0 || transfer.attempts > RETRY_DELAYS.size ||
            now() < transfer.nextShotAt) return null
        transfer.attempts++
        return Screenshot(windowId).also { transfer.reading = it }
    }

    fun onOcr(owner: String, request: Screenshot, lines: List<String>): Action? {
        val transfer = waiting(owner) ?: return null
        if (transfer.reading !== request) return null
        transfer.reading = null
        return result(transfer, body(lines), ::retryScreenshot)
    }

    /** The screenshot was not taken, for example because the screen is off. It does not count. */
    fun onScreenshotSkipped(request: Screenshot) {
        val transfer = pending?.takeIf { it.reading === request } ?: return
        transfer.reading = null
        transfer.attempts--
    }

    // Nodes and screenshots are paced apart: a burst of loading events must not delay the first
    // screenshot or use up its retries.
    private fun rereadNodes(transfer: Pending): Retry? {
        if (now() < transfer.nextReadAt) return null
        val delay = RETRY_DELAYS.getOrNull(transfer.rereads++) ?: return null
        transfer.nextReadAt = now() + delay
        return Retry(delay)
    }

    private fun retryScreenshot(transfer: Pending): Retry? {
        val delay = RETRY_DELAYS.getOrNull(transfer.attempts - 1) ?: return null
        transfer.nextShotAt = now() + delay
        return Retry(delay)
    }

    private fun body(lines: List<String>) = lines.filterIndexed { index, line ->
        val previous = lines.getOrNull(index - 1)
        val unread = previous?.let { titleBar.matchEntire(it)?.groups?.get(1)?.value }
        !titleBar.matches(line) && line != unread
    }

    private fun form(owner: String, lines: List<String>): Pending? {
        val label = lines.indexOf("转账金额")
        val recipient = lines.indexOf("收款人")
        val next = lines.indexOf("下一步")
        val card = lines.indexOf("付款卡")
        // The long notice may be clipped. The native title follows it, after the button.
        if (recipient < 0 || label <= recipient + 1 || card <= label + 1 || next <= card ||
            lines.lastIndexOf("转账") <= next || lines.lastIndexOf("转账金额") != label ||
            lines.lastIndexOf("收款人") != recipient || lines.lastIndexOf("付款卡") != card) return null
        val payee = lines[recipient + 1]
        if (!name.matches(payee) || payee.contains("银行") || payee.endsWith("卡") || payee.none(Char::isLetter)) return null
        val memo = lines.indexOf("转账附言")
        if (lines.drop(next).any(otherTransfer::containsMatchIn)) return null
        for (index in 0 until next) {
            val line = lines[index]
            if (index == recipient + 1 || index in (label + 1) until card || memo > card && index == memo + 1) continue
            if (excluded.containsMatchIn(line) || foreign.containsMatchIn(line) || otherTransfer.containsMatchIn(line)) return null
            if (!line.startsWith("可用余额") && (money.matches(line) || PaymentParserSupport.amountTokens(line).isNotEmpty())) return null
        }
        val field = lines.subList(label + 1, card)
        if (field.any { excluded.containsMatchIn(it) || foreign.containsMatchIn(it) }) return null
        val value = field.singleOrNull { it.any(Char::isDigit) } ?: return null
        val amount = parseMoney(value) ?: return null
        return Pending(owner, amount, payee, now())
    }

    private fun continues(transfer: Pending, body: List<String>): Boolean {
        if (body.isEmpty()) return true
        if (body.any { otherTransfer.containsMatchIn(it) }) return false
        val verifying = body.any { verification.containsMatchIn(it) }
        if (verifying && body.none { amountLabel.matches(it) || recipientLabel.matches(it) }) return true
        val amounts = amounts(body)
        if (differentPayee(transfer, body) || amounts.isNotEmpty() && transfer.amount !in amounts) return false
        return verifying || transfer.amount in amounts || body.any { names(transfer.payee, it) }
    }

    private fun result(transfer: Pending, lines: List<String>, again: (Pending) -> Retry?): Action? {
        if (lines.any(::negativeHeading)) {
            clear()
            return null
        }
        if ("转账成功" !in lines) {
            // The page may still be loading.
            if (lines.none { "成功" in it }) return again(transfer)
            clear()
            return null
        }
        clear()
        if (differentPayee(transfer, lines)) return null
        val amounts = amounts(lines)
        if (amounts.isNotEmpty() && transfer.amount !in amounts) return null
        return Paid(transfer.amount, transfer.payee)
    }

    /** A label names someone else. OCR may list all labels before their values, so a label proves nothing. */
    private fun differentPayee(transfer: Pending, lines: List<String>): Boolean {
        if (lines.any { names(transfer.payee, it) }) return false
        return lines.indices.any { index ->
            val match = recipientLabel.matchEntire(lines[index]) ?: return@any false
            val value = match.groupValues[1].ifEmpty { lines.getOrNull(index + 1).orEmpty() }
            value.any(Char::isLetter) && !anyLabel.matches(value)
        }
    }

    /** Whether [line] shows [payee] in full, or masked as banks do ("*示例", "林**"). */
    private fun names(payee: String, line: String): Boolean {
        if (payee in line) return true
        val shown = recipientLabel.matchEntire(line)?.groupValues?.get(1)?.ifEmpty { null } ?: line
        // The bank or card may follow the name, in brackets or after a space the name does not have.
        val name = shown.trim().split('(', '（', limit = 2).first().trim()
        val masked = (if (' ' in payee) name else name.substringBefore(' ')).replace('＊', '*')
        if ('*' !in masked || masked.none(Char::isLetter)) return false
        return Regex(masked.split(Regex("\\*+")).joinToString(".+") { if (it.isEmpty()) "" else Regex.escape(it) })
            .matches(payee)
    }

    private fun amounts(shown: List<String>): List<Long?> {
        // OCR reads a large whole part and its small decimals as two lines. Never compare half an amount.
        val lines = PaymentPageParser.joinSplitAmounts(shown)
        val labelled = mutableListOf<Long?>()
        val bare = mutableListOf<Long?>()
        for ((index, line) in lines.withIndex()) {
            val match = amountLabel.matchEntire(line)
            if (match != null) {
                val value = match.groupValues[1].ifEmpty { lines.getOrNull(index + 1).orEmpty() }
                if (leadingMoney.containsMatchIn(value) || foreign.containsMatchIn(value) || match.groupValues[1].isNotEmpty()) {
                    labelled.add(readMoney(value))
                }
            } else if (writtenMoney.containsMatchIn(line)) {
                // The fee, usually ￥0.00, is not the transfer. Below both labels the first value is the amount.
                val fee = feeLabel.matches(lines.getOrNull(index - 1).orEmpty()) &&
                    !amountLabel.matches(lines.getOrNull(index - 2).orEmpty())
                if (!fee) bare.add(readMoney(line))
            }
        }
        return labelled.ifEmpty { bare }
    }

    /** The one amount a value starts with, whatever note follows it; null when that is not yuan or not clear. */
    private fun readMoney(value: String): Long? {
        val match = leadingMoney.find(value) ?: return null
        val rest = value.substring(match.range.last + 1)
        if (foreign.containsMatchIn(rest) || moneySign.containsMatchIn(rest)) return null
        return parseMoney(match.groupValues[1])
    }

    private fun parseMoney(line: String): Long? {
        val value = money.matchEntire(line)?.groupValues?.get(1) ?: return null
        return (PaymentParserSupport.evaluateAmounts(listOf(value)) as? AmountEvaluation.Valid)?.amountMinor
    }

    private fun negativeHeading(line: String) = negative.matches(line.filterNot(Char::isWhitespace))

    fun shape(lines: List<String>): String {
        val kind = when {
            "转账结果" in lines -> "result"
            "招商银行安全输入" in lines -> "keypad"
            "转账金额" in lines -> "form"
            else -> "other"
        }
        return "kind=$kind waiting=${pending != null} lines=${lines.size} amounts=${amounts(lines).size} " +
            "successLine=${"转账成功" in lines} successWord=${lines.any { "成功" in it }} submitted=${lines.any { "已提交" in it }} " +
            "negative=${lines.any(::negativeHeading)} done=${"完成" in lines}"
    }

    companion object {
        const val ACTIVITY = "cmb.pb.app.h5container.webviewcontainer.PBWebContainerActivity"
        private const val MAIN_ACTIVITY = "cmb.pb.app.mainframe.container.PBMainActivity"
        private val titleBar = Regex("""(?:转账结果|转账|返回|关闭|转账记录|更多(?:[,，]有(\d+\+?)条未读消息)?)(?:[,，]按钮)?""")
        private val name = Regex("""[\p{L}\p{N}\p{P}·•*＆& ]{2,60}""")
        private val excluded = Regex("转入|转账收入|收到转账|收款到账|收款通知|收款成功|到账通知|理财|基金|还款|招商银行安全输入|美元|港币|日元|外币")
        private val foreign = Regex(
            """美元|港币|日元|欧元|英镑|外币|(?<![A-Za-z])(?:USD|HKD|JPY|EUR|GBP)(?![A-Za-z])|[$€£]""",
            RegexOption.IGNORE_CASE,
        )
        private val feeLabel = Regex("""手续费\s*[：:]?""")
        private val otherTransfer = Regex("手机号转账|转账到手机号|转到手机号")
        private val verification = Regex("安全输入|密码|验证码|人脸|刷脸|指纹|加载中|正在加载|请稍候|请稍后")
        private val negative = Regex(
            "(?:(?:转账|交易)?状态[：:]?)?(?:转账|交易|汇款)?(?:已)?(?:提交|失败|处理中|受理中?|退回|撤销|取消|拒绝|异常|" +
                "退汇|撤回|退款|退还|不成功|不通过|审核中|转账中|预约|退票|冲正|待确认收款|待对方收款|转入|收款成功|转账收入)(?:[，,！!。].*)?",
        )
        // A value needs a separator: "收款人将收到短信" and "金额以到账为准" are notes, not fields.
        private val recipientLabel = Regex("""收款人(?:姓名)?(?:\s*[：:]\s*|\s+|$)(.*)""")
        private val amountLabel = Regex("""(?:转账)?金额(?:[（(](?:元|人民币)[）)])?(?:\s*[：:]\s*|\s+|(?=[\d¥￥]|人民币)|$)(.*)""")
        private val anyLabel = Regex("""(?:收款|付款|转账|到账|开户|交易|手续)\S{0,6}[：:]?""")
        private val moneySign = Regex("""[¥￥]|人民币""")
        // Not "2小时内到账", "3天", "12:30" or a date: those start with a number that is no amount.
        private val leadingMoney = Regex("""^(?:人民币|[¥￥])?\s*(\d[\d,.]*(?:\s+\d[\d,.]*)*)(?!\s*(?:[\d,.]|小时|分钟|秒|天|日|月|年|个|笔|张|次|折|[:：/-]))""")
        private val money = Regex("""(?:人民币|[¥￥])?\s*([\d,.]+)\s*元?""")
        // A lone plain integer is as likely the unread badge as an amount.
        private val writtenMoney = Regex(
            """^(?:(?:人民币|[¥￥])\s*\d|\d[\d,.]*\s*元|\d[\d,]*\.\d+(?![\d.%])|\d{1,3}(?:,\d{3})+(?!\d))""",
        )
        private val RETRY_DELAYS = listOf(400L, 800L, 1_500L, 3_000L)
    }
}
