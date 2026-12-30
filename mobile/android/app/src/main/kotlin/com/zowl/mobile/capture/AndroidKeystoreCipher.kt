package com.zowl.mobile.capture

import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.InvalidAlgorithmParameterException
import java.security.KeyStore
import java.security.KeyStoreException
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import android.security.KeyStoreException as AndroidKeyStoreException

internal object AndroidKeystoreCipher : EnvelopeCipher {
    // Kept from the zeMoney name: renaming it would lose access to existing queued captures.
    private const val KEY_ALIAS = "zemoney-payment-capture-v1"
    private const val TRANSFORMATION = "AES/GCM/NoPadding"

    private fun existingKey(): SecretKey? =
        KeyStore.getInstance("AndroidKeyStore").apply { load(null) }.getKey(KEY_ALIAS, null) as? SecretKey

    @Synchronized
    private fun key(): SecretKey {
        existingKey()?.let { return it }
        val generator =
            KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        generator.init(
            KeyGenParameterSpec
                .Builder(
                    KEY_ALIAS,
                    KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
                ).setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setRandomizedEncryptionRequired(true)
                .build(),
        )
        return generator.generateKey()
    }

    override fun encrypt(value: ByteArray): String {
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, key())
        val payload = ByteArray(1 + cipher.iv.size + cipher.getOutputSize(value.size))
        payload[0] = cipher.iv.size.toByte()
        cipher.iv.copyInto(payload, 1)
        val encrypted = cipher.doFinal(value)
        encrypted.copyInto(payload, 1 + cipher.iv.size)
        return Base64.encodeToString(payload.copyOf(1 + cipher.iv.size + encrypted.size), Base64.NO_WRAP)
    }

    override fun decrypt(value: String): ByteArray {
        val (iv, encrypted) = try {
            split(Base64.decode(value, Base64.NO_WRAP))
        } catch (error: IllegalArgumentException) {
            throw LostEnvelopeException("Encrypted payload is malformed", error)
        }
        try {
            val key = existingKey() ?: throw missingKey()
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, iv))
            return cipher.doFinal(encrypted)
        } catch (error: Exception) {
            if (isPermanentDecryptFailure(error)) throw LostEnvelopeException("The payload cannot be decrypted", error)
            throw error
        }
    }

    // Before Android 12 a key store that goes away while it is asked also answers that there is no key. The file
    // then stays: once a new key exists it fails to decrypt for good, and until then it expires after seven days.
    private fun missingKey(): Exception =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) LostEnvelopeException("The key no longer exists")
        else KeyStoreException("The key was not found")

    private fun split(payload: ByteArray): Pair<ByteArray, ByteArray> {
        require(payload.isNotEmpty()) { "Encrypted payload is empty" }
        val ivLength = payload[0].toInt() and 0xff
        require(ivLength in 12..32 && payload.size > 1 + ivLength) {
            "Encrypted payload is malformed"
        }
        return payload.copyOfRange(1, 1 + ivLength) to payload.copyOfRange(1 + ivLength, payload.size)
    }
}

/**
 * Whether decrypting the same payload again must fail: the data does not match the key (a changed payload or
 * a replaced key), its IV is not valid, or the key store says that the key is gone or corrupt. Any other
 * failure may pass. That includes a lost connection to the key store, which `isTransientFailure` does not report.
 */
internal fun isPermanentDecryptFailure(error: Throwable): Boolean =
    generateSequence(error) { it.cause }.take(8).any { cause ->
        cause is AEADBadTagException ||
            cause is InvalidAlgorithmParameterException ||
            cause is KeyPermanentlyInvalidatedException ||
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            cause is AndroidKeyStoreException &&
            cause.numericErrorCode in
            setOf(AndroidKeyStoreException.ERROR_KEY_DOES_NOT_EXIST, AndroidKeyStoreException.ERROR_KEY_CORRUPTED)
    }
