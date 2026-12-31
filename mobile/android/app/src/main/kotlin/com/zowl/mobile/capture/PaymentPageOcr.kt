package com.zowl.mobile.capture

import android.accessibilityservice.AccessibilityService
import android.graphics.Bitmap
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.provider.Settings
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.TextRecognizer
import com.google.mlkit.vision.text.chinese.ChineseTextRecognizerOptions

/**
 * Automatic fallback for payment-page mode when a supported payment app exposes an empty
 * accessibility tree. It screenshots only that app's own window, recognises it with the bundled
 * on-device model and keeps the image and text in memory only. Main thread only.
 */
object PaymentPageOcr {
    private val handler = Handler(Looper.getMainLooper())
    private val sessions = PaymentPageOcrSessions(SystemClock::elapsedRealtime)
    private val cashiers = HashMap<String, ShoppingCashierFlow>()
    private fun cashier(platform: String) =
        cashiers.getOrPut(platform) {
            ShoppingCashierFlow(PaymentPageParser.confirmWindow(platform), SystemClock::elapsedRealtime)
        }
    private var cashierAmountReported: Int? = null
    private var missedRechecks = 0
    private var lastReject: Pair<Int, PaymentNotificationRejectionReason>? = null
    private var pending: Runnable? = null
    private var recognizer: TextRecognizer? = null

    /** Bridges page transitions and system dialogs (e.g. a fingerprint prompt) during a payment. */
    private const val MAX_MISSED_RECHECKS = 8

    /**
     * A scheduled reread could not look at a payment window (no root yet, or another window is
     * briefly on top). Keep the chain alive for a short while instead of waiting for an event.
     */
    fun onRecheckMissed(recheck: () -> Unit) {
        if (sessions.readingActiveWindow() || missedRechecks++ >= MAX_MISSED_RECHECKS) return
        schedule(PaymentPageOcrSessions.FAST_INTERVAL, recheck)
    }

    /**
     * Called for every settled, empty-tree observation of an enabled payment app window.
     * [recheck] re-runs the caller's full eligibility and window checks before any reread.
     */
    fun onEmptyPage(
        service: AccessibilityService,
        windowId: Int,
        sourcePackage: String,
        platform: String,
        installationId: String,
        role: PaymentPageOcrGate.Role,
        wechatLite: Boolean,
        wechatPayment: WechatPaymentFlow?,
        recheck: () -> Unit,
        deliver: (CapturedPayment) -> Unit,
        recognised: (String) -> Unit = {},
    ) {
        if (Build.VERSION.SDK_INT < 34) return
        missedRechecks = 0
        val attempt = sessions.start(windowId, wechatLite, alongside = platform == "wechat") { schedule(it, recheck) } ?: return
        val wechatRead = wechatPayment?.read(windowId)
        val diagnostics = CaptureDiagnosticsStore(service)
        // Reads repeat several times a second; count a reason once per window state, not per read.
        fun reject(reason: PaymentNotificationRejectionReason) {
            val key = windowId to reason
            if (lastReject == key) return
            lastReject = key
            diagnostics.record(PaymentNotificationEvaluation.Rejected(platform,
                PaymentPageOcrFacts.parserId(platform), PaymentPageOcrFacts.PARSER_VERSION, reason))
        }
        fun current() = sessions.current(attempt)
        fun finish() {
            // Pace from the start of the last attempt, so recognition time is not added on top.
            if (sessions.finish(attempt)) schedule(sessions.delayBeforeAttempt(windowId).coerceAtLeast(30), recheck)
        }
        try {
            service.takeScreenshotOfWindow(windowId, service.mainExecutor,
                object : AccessibilityService.TakeScreenshotCallback {
                    override fun onSuccess(result: AccessibilityService.ScreenshotResult) {
                        val buffer = result.hardwareBuffer
                        val bitmap = try {
                            val hardware = Bitmap.wrapHardwareBuffer(buffer, result.colorSpace)
                            try { hardware?.copy(Bitmap.Config.ARGB_8888, false) } finally { hardware?.recycle() }
                        } catch (_: Exception) { null } finally { buffer.close() }
                        if (!current()) {
                            bitmap?.recycle()
                            return
                        }
                        if (bitmap == null) {
                            reject(PaymentNotificationRejectionReason.PAGE_READ_ERROR)
                            return finish()
                        }
                        recognize(service, bitmap, onText = { text ->
                            if (!current()) return@recognize
                            CaptureTrace.d { "ocr $platform window=$windowId role=$role ${PaymentOcrText.shape(text)}" }
                            recognised(text)
                            // Only whether the overlay has text, which [recognised] has reported.
                            if (role == PaymentPageOcrGate.Role.OVERLAY) return@recognize finish()
                            if (role == PaymentPageOcrGate.Role.ORDER_PANEL) {
                                val lines = text.lines()
                                val kind = when (val page = PaymentPageParser.orderPage(platform, lines)) {
                                    is PaymentPageParser.PinduoduoPage.OrderPanel -> {
                                        onOrderPanelAmount(service, platform, windowId, page.amountMinor,
                                            PaymentPageOcrFacts.parserId(platform))
                                        "order-panel"
                                    }
                                    PaymentPageParser.PinduoduoPage.Ambiguous -> {
                                        onOrderPanelAmbiguous(platform, windowId)
                                        "ambiguous"
                                    }
                                    else -> "other"
                                }
                                CaptureTrace.d { "page $platform window=$windowId kind=$kind ${PaymentPageParser.orderPageShape(platform, lines)}" }
                                sessions.onOtherPage(windowId)
                                return@recognize finish()
                            }
                            if (role == PaymentPageOcrGate.Role.RESULT) {
                                // The result confirms the amount from the cashier or order panel.
                                sessions.onOtherPage(windowId)
                                val confirmed = if (PaymentOcrText.hasSuccessHeading(text)) cashier(platform).onResultSuccess() else null
                                val payment = confirmed?.let {
                                    confirmedCandidate(service, it, platform, sourcePackage, installationId, text)
                                }
                                if (payment != null) deliver(payment)
                                return@recognize finish()
                            }
                            if (role == PaymentPageOcrGate.Role.CASHIER) {
                                val paid = cashierFrame(service, windowId, sourcePackage, platform, installationId, text, read = false)
                                if (paid != null) deliver(paid) else sessions.onOtherPage(windowId)
                                return@recognize finish()
                            }
                            val fields = wechatRead?.parse(text) ?: PaymentOcrText.parse(text)
                            val amount = PaymentPageOcrFacts.amountMinor(fields)
                            if (wechatRead?.collectionReturn == true && amount == null) {
                                CaptureTrace.d { "collection-return ${PaymentOcrText.collectionShape(text)}" }
                            }
                            when {
                                fields.warning == null && amount != null -> {
                                    val generation = sessions.onSuccessPage(windowId, amount)
                                    val payment = generation?.let {
                                        PaymentPageOcrFacts.candidate(fields, text, platform, sourcePackage, installationId,
                                            bootCount(service), windowId, it, System.currentTimeMillis())
                                    }
                                    if (payment != null && wechatRead?.claim() != false) {
                                        lastReject = null
                                        if (wechatRead != null && fields.merchant == null && fields.amount != null) {
                                            CaptureTrace.d { "payee-line $platform window=$windowId above-amount=${PaymentOcrText.linesAboveAmount(text, fields.amount)}" }
                                        }
                                        deliver(payment)
                                    }
                                }
                                fields.warning == "multiple_amounts" -> {
                                    sessions.onAmbiguousSuccessPage(windowId)
                                    reject(PaymentNotificationRejectionReason.MULTIPLE_AMOUNTS)
                                }
                                fields.warning == "missing_amount" -> {
                                    CaptureTrace.d { "amount-line $platform window=$windowId ${PaymentOcrText.amountLineShape(text)}" }
                                    sessions.onAmbiguousSuccessPage(windowId)
                                    reject(PaymentNotificationRejectionReason.MISSING_AMOUNT)
                                }
                                fields.detail == "excluded_content" -> {
                                    sessions.onOtherPage(windowId)
                                    reject(PaymentNotificationRejectionReason.EXCLUDED_SEMANTICS)
                                }
                                else -> {
                                    sessions.onOtherPage(windowId)
                                    reject(if (fields.warning == "empty_text") PaymentNotificationRejectionReason.EMPTY_CONTENT
                                        else PaymentNotificationRejectionReason.UNSUPPORTED_PAYMENT_PAGE)
                                }
                            }
                            finish()
                        }, onError = {
                            if (!current()) return@recognize
                            reject(PaymentNotificationRejectionReason.PAGE_READ_ERROR)
                            finish()
                        })
                    }

                    override fun onFailure(errorCode: Int) {
                        if (!current()) return
                        CaptureTrace.d { "screenshot $platform window=$windowId role=$role failed code=$errorCode" }
                        // A protected window (password entry) is by definition not the success page.
                        if (errorCode == AccessibilityService.ERROR_TAKE_SCREENSHOT_SECURE_WINDOW) {
                            sessions.onOtherPage(windowId)
                            wechatPayment?.onProtected(windowId)
                            reject(PaymentNotificationRejectionReason.PAGE_SCREENSHOT_PROTECTED)
                        } else if (errorCode != AccessibilityService.ERROR_TAKE_SCREENSHOT_INTERVAL_TIME_SHORT) {
                            // "Too soon" from the system is only pacing, not a fact about the page.
                            reject(PaymentNotificationRejectionReason.PAGE_SCREENSHOT_FAILED)
                        }
                        finish()
                    }
                })
        } catch (_: Exception) {
            reject(PaymentNotificationRejectionReason.PAGE_SCREENSHOT_FAILED)
            finish()
        }
    }

    /**
     * The embedded cashier's text, as accessibility nodes expose it. No screenshot is involved;
     * the same rules apply as when the cashier has to be read by OCR.
     */
    fun onCashierText(
        service: AccessibilityService,
        windowId: Int,
        sourcePackage: String,
        platform: String,
        installationId: String,
        text: String,
        deliver: (CapturedPayment) -> Unit,
    ) {
        CaptureTrace.d { "cashier-text $platform window=$windowId ${PaymentOcrText.shape(text)} offers=${PaymentOcrText.offerLines(text)}" }
        cashierFrame(service, windowId, sourcePackage, platform, installationId, text, read = true)?.let(deliver)
    }

    /**
     * Alipay's own cashier, as accessibility nodes expose it: its one amount is remembered for
     * [onPaidNotice] if the cashier closes with its overlay, and for [paidInCashier] if its own
     * success page repeats it. Never a payment by itself.
     */
    fun onAlipayCashierText(service: AccessibilityService, windowId: Int, text: String) {
        val frame = AlipayCashierText.apply(cashier("alipay"), windowId, text)
        CaptureTrace.d {
            "cashier-text alipay window=$windowId ${PaymentOcrText.shape(text)} offers=${PaymentOcrText.offerLines(text)} " +
                "frame=${frame.name.lowercase()} foreign=${PaymentPageParser.mentionsForeignCurrency(text)} " +
                "paid=${paidInCashier(windowId) != null}"
        }
        if (frame == AlipayCashierText.Frame.AMOUNT && cashierAmountReported != windowId) {
            cashierAmountReported = windowId
            CaptureDiagnosticsStore(service).recordCashierAmount("alipay", "alipay_payment_page_v1")
        }
    }

    /** What Alipay's cashier in this window showed and then reported as paid, until it is recorded. */
    fun paidInCashier(windowId: Int): Long? = cashiers["alipay"]?.paidInCashier(windowId)

    /** A success page of [platform] was captured: no cashier amount waits for confirmation any more. */
    fun onPageCaptured(platform: String, windowId: Int? = null) {
        val cashier = cashiers[platform] ?: return
        if (windowId == null) cashier.clear() else cashier.onPageCaptured(windowId)
    }

    /** An order panel whose pay button shows what is about to be paid. */
    fun onOrderPanelAmount(
        service: AccessibilityService,
        platform: String,
        windowId: Int,
        amountMinor: Long,
        parserId: String = "${platform}_payment_page_v1",
    ) {
        cashier(platform).onCashierAmount(windowId, amountMinor)
        if (cashierAmountReported != windowId) {
            cashierAmountReported = windowId
            CaptureDiagnosticsStore(service).recordCashierAmount(platform, parserId)
        }
    }

    /** The order panel now shows several amounts by its pay button: an earlier one is not confirmed either. */
    fun onOrderPanelAmbiguous(platform: String, windowId: Int) {
        cashiers[platform]?.onCashierAmbiguous(windowId)
    }

    /** [platform]'s order panel showed exactly this amount and nothing has confirmed it yet. */
    fun awaits(platform: String, amountMinor: Long): Boolean = cashiers[platform]?.awaits(amountMinor) == true

    fun awaitsConfirmation(platform: String): Boolean = cashiers[platform]?.awaitsConfirmation() == true

    /** Whether either Xianyu's embedded cashier or Alipay's own cashier has a waiting amount for Xianyu. */
    fun awaitsXianyuConfirmation(): Boolean = XianyuCashierConfirmation.awaits(
        cashiers["xianyu"],
        cashiers["alipay"],
        PaymentPageParser.confirmWindow("xianyu"),
    )

    /**
     * Xianyu's own result page confirms the most recently seen cashier amount (either Xianyu's
     * embedded cashier or the Alipay app's cashier if risk control handed off to it), once.
     */
    fun onXianyuPaidPage(
        service: AccessibilityService,
        sourcePackage: String,
        installationId: String,
    ): CapturedPayment? {
        val confirmed = XianyuCashierConfirmation.confirm(
            cashiers["xianyu"],
            cashiers["alipay"],
            PaymentPageParser.confirmWindow("xianyu"),
        ) ?: return null
        return confirmedCandidate(service, confirmed, "xianyu", sourcePackage, installationId)
    }

    /**
     * The app reports the order as paid without showing an amount (Pinduoduo's paid notice, or
     * Taobao's or Alipay's cashier closing with its payment overlay): the payment is the amount
     * its order panel or cashier showed, once.
     */
    fun onPaidNotice(
        service: AccessibilityService,
        platform: String,
        sourcePackage: String,
        installationId: String,
    ): CapturedPayment? {
        val confirmed = cashier(platform).onResultSuccess() ?: return null
        return confirmedCandidate(service, confirmed, platform, sourcePackage, installationId)
    }

    /**
     * The amount an order panel or cashier showed, once something reported it as paid: a result
     * page read by OCR ([pageText]), or a notice without text worth digesting, whose evidence is
     * the amount it confirms.
     */
    private fun confirmedCandidate(service: AccessibilityService, confirmed: ShoppingCashierFlow.Pending,
        platform: String, sourcePackage: String, installationId: String, pageText: String? = null): CapturedPayment? {
        val payment = PaymentPageOcrFacts.candidate(PaymentPageOcrFacts.fields(confirmed.amountMinor),
            pageText ?: "paid\n${confirmed.amountMinor}", platform, sourcePackage, installationId, bootCount(service),
            confirmed.windowId, 0, System.currentTimeMillis())
        return if (pageText != null) payment
        else payment?.copy(parserId = "${platform}_payment_page_v1", confidenceBasisPoints = 9_000)
    }

    /**
     * One look at the cashier. Its success state with exactly one amount is the payment, returned
     * once per cashier window; before that, the one amount on show is remembered for the result
     * page to confirm. [read] tells node text from OCR, which have separate parser identities.
     * Offer lines ("有立减0.30元可选") are dropped first: an offer is not the amount charged.
     */
    private fun cashierFrame(
        service: AccessibilityService,
        windowId: Int,
        sourcePackage: String,
        platform: String,
        installationId: String,
        shown: String,
        read: Boolean,
    ): CapturedPayment? {
        val text = PaymentOcrText.withoutOffers(shown)
        val fields = PaymentOcrText.parse(text)
        val amount = PaymentPageOcrFacts.amountMinor(fields)
        if (fields.warning == null && amount != null) {
            val generation = sessions.onSuccessPage(windowId, amount) ?: return null
            cashier(platform).onCashierSettled(windowId)
            val payment = PaymentPageOcrFacts.candidate(fields, text, platform, sourcePackage, installationId,
                bootCount(service), windowId, generation, System.currentTimeMillis()) ?: return null
            return if (read) payment.copy(parserId = "${platform}_payment_page_v1", confidenceBasisPoints = 9_000) else payment
        }
        PaymentOcrText.singleAmount(text)?.let(PaymentPageOcrFacts::minor)?.let {
            cashier(platform).onCashierAmount(windowId, it)
            if (cashierAmountReported != windowId) {
                cashierAmountReported = windowId
                CaptureDiagnosticsStore(service).recordCashierAmount(platform)
            }
        }
        return null
    }

    /**
     * One on-device read of the screen a shopping app's cashier was opened from, so the payment
     * can say what it bought (ADR-0014). It is never evidence of a payment and takes no part in
     * the payment-page reads above. The image is recycled once recognised; [onText] gets the text.
     */
    fun readOrderPage(service: AccessibilityService, platform: String, windowId: Int, retry: Boolean = true, onText: (String) -> Unit) {
        readWindow(service, windowId, onError = { errorCode ->
            CaptureTrace.d { "order-page $platform window=$windowId read failed code=$errorCode" }
            if (retry && errorCode == AccessibilityService.ERROR_TAKE_SCREENSHOT_INTERVAL_TIME_SHORT) {
                handler.postDelayed({ readOrderPage(service, platform, windowId, retry = false, onText) },
                    PaymentPageOcrSessions.FAST_INTERVAL)
            }
        }) { text ->
            CaptureTrace.d { "order-page $platform window=$windowId ${PaymentOcrText.shape(text)}" }
            onText(text)
        }
    }

    /** One attempt only. A bank retry must first recheck the active window and its title. */
    internal fun readWindow(
        service: AccessibilityService,
        windowId: Int,
        onError: (Int?) -> Unit,
        onText: (String) -> Unit,
    ) {
        if (Build.VERSION.SDK_INT < 34) return
        try {
            service.takeScreenshotOfWindow(windowId, service.mainExecutor,
                object : AccessibilityService.TakeScreenshotCallback {
                    override fun onSuccess(result: AccessibilityService.ScreenshotResult) {
                        val buffer = result.hardwareBuffer
                        val bitmap = try {
                            val hardware = Bitmap.wrapHardwareBuffer(buffer, result.colorSpace)
                            try { hardware?.copy(Bitmap.Config.ARGB_8888, false) } finally { hardware?.recycle() }
                        } catch (_: Exception) { null } finally { buffer.close() }
                        if (bitmap == null) return onError(null)
                        recognize(service, bitmap, onText) { onError(null) }
                    }

                    override fun onFailure(errorCode: Int) = onError(errorCode)
                })
        } catch (_: Exception) {
            onError(null)
        }
    }

    private fun recognize(service: AccessibilityService, bitmap: Bitmap, onText: (String) -> Unit, onError: () -> Unit) {
        try {
            val client = recognizer ?: TextRecognition.getClient(ChineseTextRecognizerOptions.Builder().build())
                .also { recognizer = it }
            client.process(InputImage.fromBitmap(bitmap, 0))
                .addOnSuccessListener(service.mainExecutor) { onText(it.text) }
                .addOnFailureListener(service.mainExecutor) { onError() }
                .addOnCompleteListener(service.mainExecutor) { bitmap.recycle() }
        } catch (_: Exception) {
            bitmap.recycle()
            onError()
        }
    }

    private fun schedule(delay: Long, recheck: () -> Unit) {
        pending?.let(handler::removeCallbacks)
        pending = Runnable {
            pending = null
            recheck()
        }.also { handler.postDelayed(it, delay) }
    }

    private fun bootCount(service: AccessibilityService): Int =
        try { Settings.Global.getInt(service.contentResolver, Settings.Global.BOOT_COUNT, 0) } catch (_: Exception) { 0 }

    fun cancel() {
        pending?.let(handler::removeCallbacks)
        pending = null
        missedRechecks = 0
        lastReject = null
        cashierAmountReported = null
        cashiers.clear()
        sessions.clear()
        try { recognizer?.close() } catch (_: Exception) { }
        recognizer = null
    }
}
