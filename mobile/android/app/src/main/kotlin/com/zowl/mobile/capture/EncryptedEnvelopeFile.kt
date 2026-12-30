package com.zowl.mobile.capture

import android.content.Context
import android.util.AtomicFile
import org.json.JSONObject
import java.io.File

/** One versioned JSON envelope, encrypted and replaced atomically. Callers hold [CaptureAccountLock]. */
internal class EncryptedEnvelopeFile(context: Context, name: String, private val version: Int) {
    private val file = File(context.applicationContext.noBackupFilesDir, name)
    private val atomicFile = AtomicFile(file)

    /** Null when there is no file. One that cannot be read, or that [parse] refuses, is deleted. */
    fun <T : Any> read(parse: (JSONObject) -> T): T? {
        if (!file.exists()) return null
        return runCatching {
            val encrypted = atomicFile.openRead().bufferedReader(Charsets.UTF_8).use { it.readText() }
            val envelope = JSONObject(AndroidKeystoreCipher.decrypt(encrypted).toString(Charsets.UTF_8))
            if (envelope.getInt("version") != version) error("Unsupported queue version")
            parse(envelope)
        }.getOrElse {
            delete()
            null
        }
    }

    fun write(content: JSONObject.() -> Unit) {
        val envelope = JSONObject().put("version", version).apply(content)
        val encrypted = AndroidKeystoreCipher.encrypt(envelope.toString().toByteArray(Charsets.UTF_8))
        val output = atomicFile.startWrite()
        try {
            output.write(encrypted.toByteArray(Charsets.UTF_8))
            atomicFile.finishWrite(output)
        } catch (error: Exception) {
            atomicFile.failWrite(output)
            throw error
        }
    }

    fun delete() = atomicFile.delete()
}
