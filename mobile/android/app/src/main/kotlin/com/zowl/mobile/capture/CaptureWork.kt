package com.zowl.mobile.capture

import android.content.Context
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequest
import androidx.work.WorkManager
import com.zowl.mobile.NativeLanguage
import java.net.HttpURLConnection
import java.util.concurrent.TimeUnit

/** What the capture workers share: how their work waits for the network and how they call the server. */
internal object CaptureWork {
    // About a quarter of an hour of backoff. Later captures, logins and syncs start new work that tries again.
    private const val MAX_UNREAD_ATTEMPTS = 5

    /** Whether to come back for a queue that could not be read, without holding up later work for hours. */
    fun retriesUnread(hasUnread: Boolean, runAttemptCount: Int) = hasUnread && runAttemptCount < MAX_UNREAD_ATTEMPTS

    fun enqueue(
        context: Context,
        uniqueName: String,
        policy: ExistingWorkPolicy,
        request: OneTimeWorkRequest.Builder,
    ) {
        val constraints = Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()
        WorkManager
            .getInstance(context.applicationContext)
            .enqueueUniqueWork(
                uniqueName,
                policy,
                request
                    .setConstraints(constraints)
                    .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS)
                    .build(),
            )
    }

    fun cancel(
        context: Context,
        uniqueName: String,
    ) {
        WorkManager.getInstance(context.applicationContext).cancelUniqueWork(uniqueName)
    }

    fun prepareJsonPost(
        connection: HttpURLConnection,
        context: Context,
        session: CaptureSession,
        readTimeoutMillis: Int,
    ) {
        connection.requestMethod = "POST"
        connection.connectTimeout = 15_000
        connection.readTimeout = readTimeoutMillis
        connection.doOutput = true
        connection.setRequestProperty("Accept", "application/json")
        connection.setRequestProperty("Content-Type", "application/json; charset=utf-8")
        connection.setRequestProperty("Authorization", "Bearer ${session.token}")
        // The server writes transactions' text and its errors in this language.
        connection.setRequestProperty("Accept-Language", NativeLanguage.acceptLanguage(context))
    }
}
