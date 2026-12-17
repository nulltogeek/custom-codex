package dev.nulltogeek.codexremote.web

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.Uri
import android.os.IBinder
import android.os.ResultReceiver
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import androidx.core.content.IntentCompat

/** Keeps the workspace's WebRTC microphone eligible for capture after the user leaves the activity. */
class LiveVoiceService : Service() {
    private var callId: String? = null
    private var receiver: ResultReceiver? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val id = intent?.data?.schemeSpecificPart ?: return START_NOT_STICKY
        if (intent.action == START) {
            receiver = IntentCompat.getParcelableExtra(intent, "receiver", ResultReceiver::class.java)
            callId = id
            try {
                val manager = getSystemService(NotificationManager::class.java)
                manager.createNotificationChannel(NotificationChannel(CHANNEL, "Live voice calls", NotificationManager.IMPORTANCE_LOW))
                startForeground(NOTIFICATION, notification(id, intent.getBooleanExtra("muted", false)),
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE)
                receiver?.send(READY, null)
            } catch (_: RuntimeException) {
                receiver?.send(FAILED, null)
                stopSelf(startId)
            }
        } else if (id == callId) {
            when (intent.action) {
                "mute" -> receiver?.send(MUTE, null)
                "unmute" -> receiver?.send(UNMUTE, null)
                "end" -> receiver?.send(END, null)
            }
        } else if (callId == null) stopSelf(startId)
        return START_NOT_STICKY
    }

    companion object {
        const val READY = 1
        const val FAILED = 2
        const val MUTE = 3
        const val UNMUTE = 4
        const val END = 5
        private const val START = "start"
        private const val CHANNEL = "live_voice"
        private const val NOTIFICATION = 7351

        private fun command(context: Context, id: String, action: String) =
            Intent(context, LiveVoiceService::class.java).setAction(action).setData(Uri.fromParts("voice", id, null))

        fun start(context: Context, id: String, muted: Boolean, receiver: ResultReceiver) {
            ContextCompat.startForegroundService(context, command(context, id, START)
                .putExtra("receiver", receiver).putExtra("muted", muted))
        }

        fun update(context: Context, id: String, muted: Boolean) {
            val manager = context.getSystemService(NotificationManager::class.java)
            if (manager.areNotificationsEnabled()) manager.notify(NOTIFICATION, context.notification(id, muted))
        }

        private fun Context.notification(id: String, muted: Boolean): Notification {
            fun action(name: String) = PendingIntent.getService(this, 0, command(this, id, name), PendingIntent.FLAG_IMMUTABLE)
            val open = packageManager.getLaunchIntentForPackage(packageName)!!.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP)
            return NotificationCompat.Builder(this, CHANNEL)
                .setSmallIcon(android.R.drawable.ic_btn_speak_now)
                .setContentTitle("Codex live voice")
                .setContentText(if (muted) "Microphone muted" else "Microphone on")
                .setContentIntent(PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_IMMUTABLE))
                .setOngoing(true).setSilent(true).setOnlyAlertOnce(true)
                .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
                .addAction(0, if (muted) "Unmute" else "Mute", action(if (muted) "unmute" else "mute"))
                .addAction(0, "End voice", action("end"))
                .build()
        }
    }
}
