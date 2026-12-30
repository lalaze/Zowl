package com.zowl.mobile.capture

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.io.IOException
import java.security.InvalidKeyException
import java.security.KeyStoreException
import java.security.ProviderException
import java.security.UnrecoverableKeyException
import javax.crypto.AEADBadTagException
import javax.crypto.IllegalBlockSizeException

class EncryptedEnvelopeFileTest {
    @get:Rule
    val folder = TemporaryFolder()

    private class FakeCipher : EnvelopeCipher {
        var decryptFailure: Exception? = null
        var encryptFailure: Exception? = null

        override fun encrypt(value: ByteArray): String {
            encryptFailure?.let { throw it }
            return "sealed:" + value.toString(Charsets.UTF_8)
        }

        override fun decrypt(value: String): ByteArray {
            decryptFailure?.let { throw it }
            return value.removePrefix("sealed:").toByteArray(Charsets.UTF_8)
        }
    }

    private val cipher = FakeCipher()
    private var now = System.currentTimeMillis()
    private lateinit var file: File
    private lateinit var envelope: EncryptedEnvelopeFile

    @Before
    fun setUp() {
        file = File(folder.root, "queue.enc")
        envelope = EncryptedEnvelopeFile(file, cipher) { now }
    }

    private fun read() = envelope.read { it }

    private fun store(text: String) {
        read()
        envelope.write(text)
    }

    @Test
    fun keepsTheFileWhenDecryptingFailsForNow() {
        store("payments")
        val failures = listOf(
            ProviderException("The keystore backend has no operation slots available"),
            InvalidKeyException("Keystore operation failed", KeyStoreException("System error")),
            UnrecoverableKeyException("Failed to obtain information about key"),
            IllegalBlockSizeException(),
            IOException("I/O error"),
        )

        for (failure in failures) {
            cipher.decryptFailure = failure
            assertNull(read().current)
            assertTrue("deleted after $failure", file.exists())
            assertTrue(envelope.hasUnread)
        }

        cipher.decryptFailure = null
        assertEquals("payments", read().current)
        assertFalse(envelope.hasUnread)
    }

    @Test
    fun keepsTheFileWhenItCannotBeOpened() {
        store("payments")
        assertTrue(file.setReadable(false))
        assertNull(read().current)
        assertTrue(file.setReadable(true))
        assertEquals("payments", read().current)
    }

    @Test
    fun deletesAFileThatIsLostForGood() {
        store("payments")
        cipher.decryptFailure = LostEnvelopeException("The key no longer exists")
        assertNull(read().current)
        assertFalse(file.exists())
        assertFalse(envelope.hasUnread)
    }

    @Test
    fun deletesAFileWithContentTheQueueRefuses() {
        store("payments")
        assertNull(envelope.read<String> { error("Unsupported queue version") }.current)
        assertFalse(file.exists())
    }

    @Test
    fun aNewPaymentIsStoredWhileOlderOnesCannotBeRead() {
        store("first")
        cipher.decryptFailure = ProviderException("busy")
        store("second")
        store("third")
        cipher.decryptFailure = null

        val contents = read()
        assertEquals("third", contents.current)
        assertEquals(listOf("first", "second"), contents.setAside)

        envelope.write("first second third")
        assertEquals("first second third", read().current)
        assertEquals(listOf("queue.enc"), folder.root.list()!!.toList())
    }

    @Test
    fun keepsTheFileWhenTheNewOneCannotBeEncryptedEither() {
        store("payments")
        cipher.decryptFailure = ProviderException("busy")
        cipher.encryptFailure = ProviderException("busy")
        assertThrows(ProviderException::class.java) { store("new") }
        cipher.decryptFailure = null
        assertEquals("payments", read().current)
    }

    @Test
    fun deletingWhatWasReadKeepsWhatWasNot() {
        store("payments")
        cipher.decryptFailure = ProviderException("busy")
        read()
        envelope.deleteRead()
        cipher.decryptFailure = null
        assertEquals("payments", read().current)
        envelope.deleteRead()
        assertTrue(folder.root.list()!!.isEmpty())
    }

    @Test
    fun switchingAccountsDeletesUnreadFilesToo() {
        store("first")
        cipher.decryptFailure = ProviderException("busy")
        store("second")
        envelope.delete()
        assertTrue(folder.root.list()!!.isEmpty())
    }

    @Test
    fun givesUpOnAnUnreadFileOnceItsPaymentsHaveExpired() {
        store("payments")
        cipher.decryptFailure = ProviderException("busy")
        store("newer")
        now += EncryptedEnvelopeFile.RETENTION_MILLIS + 60_000
        read()
        assertTrue(folder.root.list()!!.isEmpty())
        assertFalse(envelope.hasUnread)
    }

    @Test
    fun onlyAFailureThatMustRepeatIsPermanent() {
        assertTrue(isPermanentDecryptFailure(AEADBadTagException()))
        assertFalse(isPermanentDecryptFailure(ProviderException("busy")))
        assertFalse(isPermanentDecryptFailure(UnrecoverableKeyException("Failed to obtain information about key")))
        assertFalse(isPermanentDecryptFailure(InvalidKeyException("failed", KeyStoreException("System error"))))
        assertFalse(isPermanentDecryptFailure(IllegalBlockSizeException()))
    }

    @Test
    fun setAsidePaymentsReturnOnlyToTheirOwnAccount() {
        val pages = OrderContext(listOf(OrderContextPage("order", listOf("line"))))
        val merged = mergeSetAside(
            EnvelopeContents(
                CaptureQueueSnapshot("user-a", listOf(payment("2"), payment("3"))),
                listOf(
                    CaptureQueueSnapshot("user-a", listOf(payment("1").copy(orderContext = pages), payment("2"))),
                    CaptureQueueSnapshot("user-b", listOf(payment("4"))),
                ),
            ),
        )!!
        assertEquals("user-a", merged.ownerUserId)
        assertEquals(listOf(payment("1"), payment("2"), payment("3")), merged.events)
        assertNull(mergeSetAside(EnvelopeContents<CaptureQueueSnapshot>(null, emptyList())))
        assertEquals(
            CaptureQueueSnapshot("user-b", listOf(payment("4"))),
            mergeSetAside(EnvelopeContents(null, listOf(CaptureQueueSnapshot("user-b", listOf(payment("4")))))),
        )
    }

    @Test
    fun theLatestQuickConfirmAnswerCounts() {
        val older = QuickConfirmAction.create(captureId = "a", ownerUserId = "user", merchantName = "Old")
        val other = QuickConfirmAction.create(captureId = "b", ownerUserId = "user")
        val newer = QuickConfirmAction.create(captureId = "a", ownerUserId = "user", merchantName = "New")
        assertEquals(listOf(other, newer), mergeSetAside(EnvelopeContents(listOf(newer), listOf(listOf(older, other)))))
    }

    @Test
    fun workStopsRetryingAnUnreadQueueAfterAWhile() {
        assertTrue(CaptureWork.retriesUnread(hasUnread = true, runAttemptCount = 0))
        assertFalse(CaptureWork.retriesUnread(hasUnread = true, runAttemptCount = 5))
        assertFalse(CaptureWork.retriesUnread(hasUnread = false, runAttemptCount = 0))
    }

    private fun payment(key: String) =
        CapturedPayment(
            idempotencyKey = key,
            platform = "alipay",
            sourcePackage = PaymentPageParser.ALIPAY_PACKAGE,
            postedAt = "2026-07-15T04:30:00Z",
            parserId = "alipay_payment_page_v1",
            parserVersion = 1,
            evidenceDigest = "digest",
            confidenceBasisPoints = 9_000,
            amountMinor = 3_580,
            merchantName = null,
        )
}
