package com.zowl.mobile.capture

import org.junit.Assert.*
import org.junit.Test

class MissingPaymentWatchTest {
    private var now = 0L
    private val watch = MissingPaymentWatch { now }

    @Test fun oneReminderPerFingerprintWindowOnlyWithACashierAmount() {
        assertTrue(watch.start("xianyu", "owner", 17, paidNotice = false))
        now += MissingPaymentWatch.GRACE - 1
        assertFalse(watch.start("xianyu", "owner", 17, paidNotice = false))
        assertNull(watch.takeDue("owner") { true })
        now++
        assertEquals("xianyu", watch.takeDue("owner") { true })
        assertNull(watch.takeDue("owner") { true })
        assertFalse(watch.start("xianyu", "owner", 17, paidNotice = false))
        assertTrue(watch.start("taobao", "owner", 18, paidNotice = false))
        now += MissingPaymentWatch.GRACE
        assertNull(watch.takeDue("owner") { false })
    }

    @Test fun aWalletCaptureOrCancellationSuppressesTheReminder() {
        watch.start("xianyu", "owner", 11, paidNotice = false)
        watch.captured("owner")
        now += MissingPaymentWatch.GRACE
        assertNull(watch.takeDue("owner") { true })
        watch.start("alipay", "owner", 12, paidNotice = false)
        watch.cancel("alipay")
        now += MissingPaymentWatch.GRACE
        assertNull(watch.takeDue("owner") { true })
    }

    @Test fun aPaidNoticeWithoutAnAmountAsksOnceUnlessTheWalletCapturedIt() {
        assertFalse(watch.start("pupu", "owner", 1, paidNotice = true))
        watch.checkout("pupu", "owner")
        assertTrue(watch.start("pupu", "owner", 1, paidNotice = true))
        now += MissingPaymentWatch.GRACE
        assertEquals("pupu", watch.takeDue("owner") { false })
        watch.checkout("pinduoduo", "owner")
        watch.captured("owner")
        assertFalse(watch.start("pinduoduo", "owner", 2, paidNotice = true))
        now += 60_000
        watch.checkout("pinduoduo", "owner")
        assertTrue(watch.start("pinduoduo", "owner", 3, paidNotice = true))
        now += MissingPaymentWatch.GRACE
        assertNull(watch.takeDue("other") { true })
    }
}
