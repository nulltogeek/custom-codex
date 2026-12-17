package dev.nulltogeek.codexremote.web

import android.app.DownloadManager
import android.view.View
import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.widget.ProgressBar
import android.widget.TextView
import android.text.format.Formatter
import dev.nulltogeek.codexremote.AppUpdate
import dev.nulltogeek.codexremote.apkInstallerIntent
import dev.nulltogeek.codexremote.parseAppUpdate
import dev.nulltogeek.codexremote.receiveAppUpdate
import dev.nulltogeek.codexremote.verifyUpdateApk
import dev.nulltogeek.codexremote.config.ServerOrigin
import kotlinx.coroutines.*
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.TimeUnit

/** Android owns the version comparison, download verification and installer handoff. */
class WebApkUpdater internal constructor(
    private val activity: Activity,
    saved: Bundle?,
    private val downloads: UpdateDownloads,
    private val openConnection: (URL) -> HttpURLConnection
) {
    constructor(activity: Activity, saved: Bundle?) : this(activity, saved, SystemUpdateDownloads(activity),
        { it.openConnection() as HttpURLConnection })

    private val server = ServerOrigin.parse(BuildConfig.CODEX_SERVER_ORIGIN)
    private val scope = MainScope()
    private val prefs = activity.getSharedPreferences("apk_updates", Activity.MODE_PRIVATE)
    private val cache = File(activity.cacheDir, "apk-updates")
    private val installed = activity.packageManager.getPackageInfo(activity.packageName, 0)
    private var work: Job? = null
    private var poll: Job? = null
    private var monitor: Job? = null
    private var progressContent: View? = null
    private val downloadId: Long get() = prefs.getLong("downloadId", -1)
    private var checking = false
    private var checkingDialog: AlertDialog? = null
    private var manual = false
    private var foreground = false
    private var nextAttempt = 0L
    private var dialog: AlertDialog? = null
    private var waitingForPermission: String? = saved?.getString("apkUpdatePermission")

    private var readyUpdate: String? = prefs.getString("ready", null) ?: saved?.getString("apkUpdateReady")

    val version: String get() = installed.versionName.orEmpty()

    fun resume() {
        foreground = true
        if (downloadId != -1L) trackDownload(showProgress = dialog?.isShowing != true)
        poll?.cancel()
        poll = scope.launch {
            while (isActive) {
                val now = System.currentTimeMillis()
                if (downloadId == -1L && waitingForPermission == null && readyUpdate == null && dialog?.isShowing != true &&
                    now - prefs.getLong("lastCheck", 0) !in 0 until TimeUnit.MINUTES.toMillis(1) &&
                    now >= nextAttempt) check(false)
                delay(TimeUnit.MINUTES.toMillis(5))
            }
        }
        if (waitingForPermission == null && dialog?.isShowing != true) readyUpdate?.let { showReady(it) }
    }

    fun pause() { foreground = false; poll?.cancel(); monitor?.cancel() }
    fun save(state: Bundle) {
        state.putString("apkUpdatePermission", waitingForPermission)
        state.putString("apkUpdateReady", readyUpdate)
    }
    fun close() { scope.cancel(); dialog?.dismiss() }

    private fun progressView(): View = activity.layoutInflater.inflate(R.layout.update_download, null)

    fun check(requested: Boolean) {
        if (downloadId != -1L) { if (requested) trackDownload(showProgress = true); return }
        if (work?.isActive == true && !checking) return
        manual = manual || requested
        if (requested && foreground && checkingDialog?.isShowing != true) {
            val view = progressView()
            view.findViewById<ProgressBar>(R.id.update_progress).isIndeterminate = true
            view.findViewById<TextView>(R.id.update_status).setText(R.string.checking_update)
            show(AlertDialog.Builder(activity).setTitle("App updates").setView(view)
                .setOnCancelListener { manual = false; work?.cancel() }
                .setNegativeButton("Cancel") { _, _ -> manual = false; work?.cancel() })
            checkingDialog = dialog
        }
        if (checking) return
        checking = true
        nextAttempt = System.currentTimeMillis() + TimeUnit.MINUTES.toMillis(1)
        work = scope.launch(start = CoroutineStart.UNDISPATCHED) {
            try {
                val raw = withContext(Dispatchers.IO) {
                    fetch("web.json") { connection ->
                        connection.inputStream.use {
                            val out = java.io.ByteArrayOutputStream()
                            val buffer = ByteArray(4096)
                            while (true) {
                                val count = it.read(buffer)
                                if (count < 0) break
                                require(out.size() + count <= 65536) { "Invalid update information" }
                                out.write(buffer, 0, count)
                            }
                            out.toString("UTF-8")
                        }
                    }
                }
                val update = parse(raw)
                if (!foreground) return@launch
                prefs.edit().putLong("lastCheck", System.currentTimeMillis()).apply()
                if (update.versionCode > installed.longVersionCode) {
                    if (!manual && prefs.getLong("deferredVersion", 0) == update.versionCode &&
                        prefs.getLong("deferredUntil", 0) > System.currentTimeMillis()) return@launch
                    fun later() {
                        prefs.edit().putLong("deferredVersion", update.versionCode)
                            .putLong("deferredUntil", System.currentTimeMillis() + TimeUnit.DAYS.toMillis(1)).apply()
                    }
                    show(AlertDialog.Builder(activity).setTitle("Update available · ${update.versionName}")
                        .setMessage("Installed: $version\n\n${update.notes}")
                        .setOnCancelListener { later() }
                        .setNegativeButton("Later") { _, _ -> later() }
                        .setPositiveButton("Download update") { _, _ -> download(raw, update) })
                } else if (manual) {
                    message("App updates", "Codex $version is up to date.")
                }
            } catch (e: Exception) {
                if (e is CancellationException) throw e
                if (foreground && manual) message("Couldn’t check for updates", e.message ?: "Check WireGuard and try again.")
            } finally {
                checkingDialog?.dismiss()
                checkingDialog = null
                checking = false
                manual = false
            }
        }
    }

    private fun parse(raw: String) = parseAppUpdate(Json.parseToJsonElement(raw).jsonObject, activity.packageName, Build.VERSION.SDK_INT)

    private fun download(raw: String, update: AppUpdate) {
        if (prefs.getString("verifiedDigest", null) == update.sha256 && File(cache, update.sha256 + ".apk").isFile) {
            markReady(raw)
            return
        }
        try {
            val id = downloads.enqueue(server.downloadUrl(update.sha256 + ".apk"), update.versionName)
            if (!prefs.edit().putLong("downloadId", id).putString("downloadManifest", raw).commit()) {
                downloads.remove(id)
                error("Could not save the update download.")
            }
            trackDownload(showProgress = true)
        } catch (e: Exception) {
            message("Couldn’t start download", e.message ?: "Try again.")
        }
    }

    private fun trackDownload(showProgress: Boolean) {
        val id = downloadId
        val raw = prefs.getString("downloadManifest", null) ?: return
        val update = parse(raw)
        if (update.versionCode <= installed.longVersionCode) { forgetDownload(id); return }
        if (showProgress && progressContent == null) {
            val view = progressView()
            progressContent = view
            view.findViewById<TextView>(R.id.update_status).text = activity.getString(R.string.update_waiting)
            show(AlertDialog.Builder(activity).setTitle("Downloading Codex ${update.versionName}").setView(view)
                .setOnDismissListener { if (progressContent === view) progressContent = null }
                .setNegativeButton("Cancel download") { _, _ -> monitor?.cancel(); forgetDownload(id) }
                .setPositiveButton("Hide") { _, _ -> })
        }
        if (monitor?.isActive == true) return
        monitor = scope.launch {
            try {
                while (isActive && foreground && downloadId == id) {
                    val transfer = withContext(Dispatchers.IO) { downloads.progress(id) }
                    when (transfer?.status) {
                        DownloadManager.STATUS_SUCCESSFUL -> {
                            renderProgress(update, transfer)
                            withContext(Dispatchers.IO) {
                                val file = downloads.open(id).use { receiveAppUpdate(it, cache, update) {} }
                                verifyUpdateApk(activity, file, update)
                            }
                            prefs.edit().putString("verifiedDigest", update.sha256).putString("ready", raw).apply()
                            forgetDownload(id)
                            markReady(raw)
                            return@launch
                        }
                        null, DownloadManager.STATUS_FAILED -> error("Android could not finish the download. Check your connection and available storage, then try again.")
                        else -> renderProgress(update, transfer)
                    }
                    delay(450)
                }
            } catch (e: CancellationException) { throw e }
            catch (e: Exception) {
                forgetDownload(id)
                if (foreground) message("Download failed", e.message ?: "Try again.")
            }
        }
    }

    private fun renderProgress(update: AppUpdate, transfer: TransferProgress) {
        val view = progressContent ?: return
        val bytes = transfer.bytes.coerceIn(0, update.size)
        val percent = (100 * bytes / update.size).toInt()
        val bar = view.findViewById<ProgressBar>(R.id.update_progress)
        val badge = view.findViewById<TextView>(R.id.update_percentage)
        val verifying = transfer.status == DownloadManager.STATUS_SUCCESSFUL
        bar.isIndeterminate = verifying || (bytes == 0L && transfer.status == DownloadManager.STATUS_PENDING)
        if (!bar.isIndeterminate) bar.setProgress(percent, bar.progress != 0)
        badge.visibility = if (bar.isIndeterminate) View.GONE else View.VISIBLE
        badge.text = activity.getString(R.string.update_percent, percent)
        val status = view.findViewById<TextView>(R.id.update_status)
        status.text = when {
            verifying -> activity.getString(R.string.verifying_update)
            transfer.status == DownloadManager.STATUS_PAUSED -> activity.getString(R.string.update_paused)
            transfer.status == DownloadManager.STATUS_PENDING -> activity.getString(R.string.update_waiting)
            else -> activity.getString(R.string.update_size, Formatter.formatShortFileSize(activity, bytes),
                Formatter.formatShortFileSize(activity, update.size))
        }
    }

    private fun forgetDownload(id: Long) {
        if (downloadId != id) return
        prefs.edit().remove("downloadId").remove("downloadManifest").apply()
        downloads.remove(id)
    }

    private fun markReady(raw: String) {
        readyUpdate = raw
        prefs.edit().putString("ready", raw).apply()
        if (foreground) showReady(raw)
    }

    private fun dismissReady() {
        readyUpdate = null
        prefs.edit().remove("ready").apply()
    }

    private fun showReady(raw: String) {
        val update = parse(raw)
        if (update.versionCode <= installed.longVersionCode) {
            dismissReady()
            return
        }
        show(AlertDialog.Builder(activity).setTitle("Update ready")
            .setMessage("Install Codex ${update.versionName}?")
            .setOnCancelListener { dismissReady() }
            .setNegativeButton("Later") { _, _ -> dismissReady() }
            .setPositiveButton("Install update") { _, _ ->
                dismissReady()
                install(raw)
            })
    }

    private fun install(raw: String) {
        work = scope.launch {
            try {
                val update = parse(raw)
                require(update.versionCode > installed.longVersionCode) { "This version is already installed." }
                val file = File(cache, update.sha256 + ".apk")
                withContext(Dispatchers.IO) { verifyUpdateApk(activity, file, update) }
                if (!foreground) return@launch
                if (!activity.packageManager.canRequestPackageInstalls()) {
                    waitingForPermission = raw
                    activity.startActivityForResult(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        Uri.parse("package:" + activity.packageName)), PERMISSION_REQUEST)
                } else activity.startActivity(apkInstallerIntent(activity, file))
            } catch (e: Exception) {
                if (e is CancellationException) throw e
                prefs.edit().remove("verifiedDigest").apply()
                waitingForPermission = null
                if (foreground) message("Couldn’t install update", e.message ?: "Try again.")
            }
        }
    }

    // Activity results arrive before onResume. Defer the handoff until the activity is visible.
    fun permissionReturned() {
        val raw = waitingForPermission ?: return
        waitingForPermission = null
        activity.window.decorView.post {
            if (activity.isFinishing || activity.isDestroyed) return@post
            if (activity.packageManager.canRequestPackageInstalls()) install(raw)
            else message("Installation permission needed", "Allow installs from Codex to install this update.")
        }
    }

    private fun message(title: String, text: String) = show(AlertDialog.Builder(activity)
        .setTitle(title).setMessage(text).setPositiveButton("OK", null))

    private fun show(builder: AlertDialog.Builder) {
        dialog?.dismiss()
        dialog = builder.show()
    }

    private fun connect(filename: String): HttpURLConnection {
        val connection = openConnection(URL(server.downloadUrl(filename)))
        connection.instanceFollowRedirects = false
        connection.useCaches = false
        connection.connectTimeout = 10000
        connection.readTimeout = 30000
        try {
            check(connection.responseCode == 200) { "Update server returned HTTP ${connection.responseCode}. Check your WireGuard connection." }
            return connection
        } catch (e: Exception) { connection.disconnect(); throw e }
    }

    private inline fun <T> fetch(filename: String, read: (HttpURLConnection) -> T): T {
        val connection = connect(filename)
        return try { read(connection) } finally { connection.disconnect() }
    }

    companion object { const val PERMISSION_REQUEST = 11 }
}
