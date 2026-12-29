package com.zowl.mobile.capture

/** One outgoing transfer. Only a fresh form can arm another result, even in the same WebView. */
internal class CmbTransferFlow(private val now: () -> Long) {
    private class Pending(val owner: String, val amount: Long, val payee: String, val seen: Long) {
        var attempts = 0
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
    data object Retry : Action

    private var pending: Pending? = null

    fun clear() {
        pending = null
    }

    private fun waiting(owner: String): Pending? {
        val transfer = pending ?: return null
        if (transfer.owner != owner || now() - transfer.seen >= 300_000L) {
            clear()
            return null
        }
        return transfer
    }

    fun onPage(owner: String, windowId: Int, lines: List<String>, firstCut: Int? = null): Action? {
        if ("转账结果" !in lines) {
            pending = if (firstCut != null && firstCut <= lines.indexOf("下一步")) null else form(owner, lines)
            return null
        }
        val transfer = waiting(owner) ?: return null
        if (firstCut != null || "下一步" in lines || "招商银行安全输入" in lines) {
            clear()
            return null
        }
        if (lines.any { it !in titleBar }) return settle(transfer, lines)
        if (transfer.reading != null || windowId < 0) return null
        transfer.attempts++
        return Screenshot(windowId).also { transfer.reading = it }
    }

    fun onOcr(owner: String, request: Screenshot, lines: List<String>): Action? {
        val transfer = waiting(owner) ?: return null
        if (transfer.reading !== request) return null
        transfer.reading = null
        if (transfer.attempts < 3 && "转账成功" !in lines && !negative.containsMatchIn(compact(lines))) return Retry
        return settle(transfer, lines)
    }

    private fun form(owner: String, lines: List<String>): Pending? {
        val label = lines.indexOf("转账金额")
        val recipient = lines.indexOf("收款人")
        val next = lines.indexOf("下一步")
        // The long notice may be clipped. The native title follows it, after the button.
        if (recipient < 0 || label <= recipient + 1 || next <= label + 1 || lines.lastIndexOf("转账") <= next ||
            lines.lastIndexOf("转账金额") != label || lines.lastIndexOf("收款人") != recipient ||
            lines[label + 2] != "付款卡" || lines.take(next).any { excluded.containsMatchIn(it) }) return null
        for (index in 0 until next) {
            val line = lines[index]
            if (index == label + 1 || line.startsWith("可用余额")) continue
            if (resultAmount.matches(line) || PaymentParserSupport.amountTokens(line).isNotEmpty()) return null
        }
        val payee = lines[recipient + 1]
        if (!name.matches(payee) || payee.contains("银行") || payee.endsWith("卡") || payee.none(Char::isLetter)) return null
        val amount = minor(lines[label + 1]) ?: return null
        return Pending(owner, amount, payee, now())
    }

    private fun settle(transfer: Pending, lines: List<String>): Paid? {
        clear()
        val text = compact(lines)
        if ("转账成功" !in lines || negative.containsMatchIn(text)) return null
        if ("金额" in text && lines.none { resultAmount.matches(it) }) return null
        // Even an unlabelled or malformed number could be a conflicting amount. Ignore the status-bar clock.
        for (line in lines) {
            if (clock.matches(line) || line.none { it.isDigit() || it == '¥' || it == '￥' }) continue
            val token = resultAmount.matchEntire(line)?.groupValues?.get(1) ?: return null
            if (minor(token) != transfer.amount) return null
        }
        return Paid(transfer.amount, transfer.payee)
    }

    fun shape(lines: List<String>): String {
        val kind = when {
            "转账结果" in lines -> "result"
            "招商银行安全输入" in lines -> "keypad"
            "转账金额" in lines -> "form"
            else -> "other"
        }
        val text = compact(lines)
        return "kind=$kind waiting=${pending != null} lines=${lines.size} amounts=${lines.count { resultAmount.matches(it) }} " +
            "successLine=${"转账成功" in lines} successWord=${"成功" in text} submitted=${"已提交" in text} " +
            "negative=${negative.containsMatchIn(text)} done=${"完成" in lines}"
    }

    private fun compact(lines: List<String>) = lines.joinToString("").filterNot(Char::isWhitespace)

    private fun minor(value: String) =
        (PaymentParserSupport.evaluateAmounts(listOf(value)) as? AmountEvaluation.Valid)?.amountMinor

    companion object {
        const val ACTIVITY = "cmb.pb.app.h5container.webviewcontainer.PBWebContainerActivity"
        private val titleBar = setOf("转账结果", "返回", "返回，按钮", "关闭", "关闭，按钮", "更多，按钮", "转账记录", "转账记录，按钮")
        private val name = Regex("""[\p{L}·•* ]{2,60}""")
        private val excluded = Regex("转入|转账收入|收到转账|收款到账|收款通知|收款成功|到账通知|理财|基金|还款|招商银行安全输入|美元|港币|日元|外币")
        private val negative = Regex(
            "${excluded.pattern}|失败|处理中|受理|退回|撤销|提交|待|确认收款|通知收款人|取消|未|拒绝|异常|" +
                "退汇|撤回|退款|退还|正在|不成功|不通过|审核中|转账中|预约|已退|退票|冲正",
        )
        private val resultAmount = Regex("""(?:转账金额|金额)?[：:\s]*(?:人民币|[¥￥])?\s*([\d,.]+)\s*元?""")
        private val clock = Regex("""\d{1,2}:\d{2}""")
    }
}
