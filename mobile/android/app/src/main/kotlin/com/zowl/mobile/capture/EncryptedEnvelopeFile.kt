package com.zowl.mobile.capture

import android.content.Context
import android.util.AtomicFile
import java.io.File
import java.io.FileInputStream
import java.io.IOException
import java.util.concurrent.TimeUnit

internal interface EnvelopeCipher {
    fun encrypt(value: ByteArray): String

    /** Throws [LostEnvelopeException] only when the same bytes can never be read again. */
    fun decrypt(value: String): ByteArray
}

internal class LostEnvelopeException(message: String, cause: Throwable? = null) : Exception(message, cause)

/** What could be read: the current file, and older ones that could not be read when they were replaced. */
internal class EnvelopeContents<T>(val current: T?, val setAside: List<T>)

/**
 * One encrypted text, replaced atomically. Callers hold [CaptureAccountLock] and read before they write.
 *
 * A file that is lost for good is deleted. One that cannot be read for now is kept, and moved aside when a
 * new one is written, until it can be read or everything in it has expired.
 */
internal class EncryptedEnvelopeFile(
    private val file: File,
    private val cipher: EnvelopeCipher,
    private val now: () -> Long = System::currentTimeMillis,
) {
    constructor(context: Context, name: String) :
        this(File(context.applicationContext.noBackupFilesDir, name), AndroidKeystoreCipher)

    private val atomicFile = AtomicFile(file)
    private val unread = mutableSetOf<File>()
    private var readAside = emptyList<File>()

    /** Whether the last read left a file for a later attempt. */
    val hasUnread: Boolean get() = unread.isNotEmpty()

    fun <T : Any> read(parse: (String) -> T): EnvelopeContents<T> {
        unread.clear()
        val aside = asideFiles().map { it to load(it, { FileInputStream(it) }, { it.delete() }, parse) }
        readAside = aside.filter { it.second != null }.map { it.first }
        val current = if (file.exists()) load(file, atomicFile::openRead, atomicFile::delete, parse) else null
        return EnvelopeContents(current, aside.mapNotNull { it.second })
    }

    /** Replaces everything the last read returned. */
    fun write(text: String) {
        val encrypted = cipher.encrypt(text.toByteArray(Charsets.UTF_8))
        setAsideUnread()
        val output = atomicFile.startWrite()
        try {
            output.write(encrypted.toByteArray(Charsets.UTF_8))
            atomicFile.finishWrite(output)
        } catch (error: Exception) {
            atomicFile.failWrite(output)
            throw error
        }
        readAside.forEach(File::delete)
    }

    /** Deletes everything the last read returned. */
    fun deleteRead() {
        if (file !in unread) atomicFile.delete()
        readAside.forEach(File::delete)
    }

    fun setAsideUnread() {
        if (file !in unread) return
        val number = (asideFiles().lastOrNull()?.let(::asideNumber) ?: 0) + 1
        val target = File(file.path + ASIDE_SUFFIX + number)
        if (!file.renameTo(target)) throw IOException("Cannot set the unread queue aside")
        unread -= file
        unread += target
    }

    fun delete() {
        atomicFile.delete()
        asideFiles().forEach(File::delete)
    }

    private fun <T : Any> load(source: File, open: () -> FileInputStream, delete: () -> Unit, parse: (String) -> T): T? =
        try {
            val encrypted = open().bufferedReader(Charsets.UTF_8).use { it.readText() }
            val text = cipher.decrypt(encrypted).toString(Charsets.UTF_8)
            try {
                parse(text)
            } catch (error: Exception) {
                throw LostEnvelopeException("Unsupported queue content", error)
            }
        } catch (_: LostEnvelopeException) {
            delete()
            null
        } catch (_: Exception) {
            if (isExpired(source)) delete() else unread += source
            null
        }

    /** No entry is newer than the last write. A time of 0 means that it could not be read. */
    private fun isExpired(source: File): Boolean =
        source.lastModified().let { it > 0 && it < now() - RETENTION_MILLIS }

    private fun asideFiles(): List<File> =
        file.absoluteFile.parentFile
            ?.listFiles { candidate -> asideNumber(candidate) != null }
            .orEmpty()
            .sortedBy(::asideNumber)

    private fun asideNumber(candidate: File): Int? =
        candidate.name.takeIf { it.startsWith(file.name + ASIDE_SUFFIX) }
            ?.removePrefix(file.name + ASIDE_SUFFIX)
            ?.toIntOrNull()

    companion object {
        val RETENTION_MILLIS = TimeUnit.DAYS.toMillis(7)
        private const val ASIDE_SUFFIX = ".unread-"
    }
}
