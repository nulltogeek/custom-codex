package dev.nulltogeek.codexremote.web

import android.app.AlertDialog
import android.app.Activity
import android.content.ClipData
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.util.Base64
import android.webkit.CookieManager
import android.webkit.WebView
import android.widget.Toast
import androidx.core.content.FileProvider
import kotlinx.coroutines.*
import org.json.JSONObject
import org.json.JSONTokener
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.util.UUID
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume

/** Exchanges bytes with the trusted top-level workspace. No storage permission or file path is exposed to JavaScript. */
class WorkspaceFiles(private val activity: Activity, private val web: WebView, state: Bundle?) {
    private val scope = MainScope()
    private val root = File(activity.cacheDir, "chat-files")
    private var request: String? = state?.getString("fileRequest")
    private var staged: File? = state?.getString("fileSavePath")?.let(::File)?.takeIf {
        it.parentFile?.parentFile == root && it.isFile
    }

    private var downloadUrl = state?.getString("chatDownloadUrl")
    private var downloadSize = state?.getLong("chatDownloadSize") ?: 0L
    private var pdf: AlertDialog? = null
    private var awaitingDestination = staged != null || downloadUrl != null

    init {
        if (!awaitingDestination) request = null
        scope.launch(Dispatchers.IO) {
            val cutoff = System.currentTimeMillis() - TimeUnit.DAYS.toMillis(1)
            root.listFiles()?.filter { it.lastModified() < cutoff && it != staged?.parentFile }
                ?.forEach { it.deleteRecursively() }
        }
    }

    private fun trusted() = web.url?.let { WorkspaceActivity.trustedOrigin(Uri.parse(it)) } == true

    private suspend fun js(expression: String): Any? {
        check(trusted()) { "The workspace was closed." }
        val value = suspendCancellableCoroutine<String> { continuation ->
            web.evaluateJavascript(expression) { if (continuation.isActive) continuation.resume(it ?: "null") }
        }
        return JSONTokener(value).nextValue()
    }

    fun start(id: String?) {
        if (id == null || !Regex("[0-9a-f]{36}").matches(id) || !trusted()) return
        if (request != null) {
            notifyPage(id, "Finish the current file action first.")
            return
        }
        request = id
        scope.launch {
            try {
                val meta = js("window.codexFileTransfer?.metadata('$id')") as? JSONObject
                    ?: error("Choose the file again.")
                val name = meta.getString("name").substringAfterLast('/').substringAfterLast('\\')
                    .filter { it.code >= 32 && it.code != 127 }.trim().take(180)
                val size = meta.getLong("size")
                require(name.isNotEmpty() && name != "." && name != "..") { "Invalid file." }
                val mime = meta.optString("mime").takeIf { Regex("[A-Za-z0-9.+-]+/[A-Za-z0-9.+-]+").matches(it) } ?: "application/octet-stream"
                if (!meta.isNull("url")) {
                    val url = meta.getString("url")
                    require(validDownload(url) && size in 0..MAX_CHAT_DOWNLOAD_BYTES) { "Invalid chat download." }
                    downloadUrl = url
                    downloadSize = size
                    chooseDestination(name, mime)
                    return@launch
                }
                require(size in 0..100L * 1024 * 1024) { "This in-memory file is too large. Use Download instead." }
                val directory = File(root, UUID.randomUUID().toString())
                val file = File(directory, name)
                staged = file
                withContext(Dispatchers.IO) { check(directory.mkdirs()) }
                file.outputStream().use { out ->
                    var offset = 0L
                    while (offset < size) {
                        val chunk = js("window.codexFileTransfer?.chunk('$id',$offset)") as? String
                            ?: error("File transfer was interrupted.")
                        val length = withContext(Dispatchers.IO) {
                            val data = Base64.decode(chunk, Base64.NO_WRAP)
                            require(data.size.toLong() == minOf(49152L, size - offset))
                            out.write(data)
                            data.size
                        }
                        offset += length
                    }
                }
                if (meta.getBoolean("preview") && mime == "application/pdf") {
                    pdf = previewPdf(activity, scope, file) { pdf = null; finish() }
                } else if (meta.getBoolean("preview")) {
                    val uri = FileProvider.getUriForFile(activity, activity.packageName + ".apkprovider", file)
                    val view = Intent(Intent.ACTION_VIEW).setDataAndType(uri, mime)
                        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                    view.clipData = ClipData.newRawUri("Attachment", uri)
                    activity.startActivity(Intent.createChooser(view, "Open file"))
                    finish(keepPreview = true)
                } else {
                    chooseDestination(name, mime)
                }
            } catch (e: CancellationException) { throw e }
            catch (e: Exception) { finish(e.message ?: "Could not open this file.") }
        }
    }

    private fun chooseDestination(name: String, mime: String) {
        val intent = Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
            .setType(mime).putExtra(Intent.EXTRA_TITLE, name)
        awaitingDestination = true
        activity.startActivityForResult(intent, SAVE_FILE)
    }

    private fun validDownload(url: String): Boolean {
        val uri = Uri.parse(url)
        return WorkspaceActivity.trustedOrigin(uri) && uri.encodedPath == "/v1/chat-file" && !uri.encodedQuery.isNullOrEmpty()
    }

    fun saveResult(result: Int, uri: Uri?) {
        awaitingDestination = false
        val file = staged
        if (result != Activity.RESULT_OK) { finish(); return }
        scope.launch {
            try {
                require(uri != null && uri.scheme == "content") { "Select a destination and try again." }
                val url = downloadUrl
                if (url != null) {
                    require(validDownload(url)) { "Invalid download address." }
                    val cookie = CookieManager.getInstance().getCookie(url) ?: error("Sign in to download this file.")
                    val size = downloadSize
                    withContext(Dispatchers.IO) {
                        val connection = URL(url).openConnection() as HttpURLConnection
                        try {
                            connection.instanceFollowRedirects = false
                            connection.connectTimeout = 30000
                            connection.readTimeout = 60000
                            connection.setRequestProperty("Cookie", cookie)
                            connection.setRequestProperty("Accept-Encoding", "identity")
                            check(connection.responseCode == 200) { "Download failed (HTTP ${connection.responseCode})." }
                            check(connection.contentLengthLong == size) { "File size changed. Choose Download again." }
                            connection.inputStream.use { input ->
                                val output = activity.contentResolver.openOutputStream(uri, "wt") ?: error("Could not write the file.")
                                try {
                                    output.use { copyChatDownload(input, it, size) }
                                } catch (e: Exception) {
                                    // Clear incomplete bytes on providers that support truncation.
                                    runCatching { activity.contentResolver.openOutputStream(uri, "wt")?.close() }
                                    throw e
                                }
                            }
                        } finally { connection.disconnect() }
                    }
                } else {
                    require(file != null) { "Select the file again." }
                    withContext(Dispatchers.IO) {
                        val output = activity.contentResolver.openOutputStream(uri, "wt") ?: error("Could not write the file.")
                        output.use { out -> file.inputStream().use { input -> input.copyTo(out) } }
                    }
                }
                Toast.makeText(activity, "File saved", Toast.LENGTH_SHORT).show()
                finish()
            } catch (e: CancellationException) { throw e }
            catch (e: Exception) { finish(e.message ?: "Could not save this file.") }
        }
    }

    private fun notifyPage(id: String, error: String?) {
        if (trusted()) web.evaluateJavascript("window.codexFileTransfer?.finish('$id',${error?.let(JSONObject::quote) ?: "null"})", null)
    }

    private fun finish(error: String? = null, keepPreview: Boolean = false) {
        val id = request
        val directory = staged?.parentFile
        awaitingDestination = false
        staged = null
        downloadUrl = null
        downloadSize = 0L
        request = null
        if (!keepPreview && directory != null) scope.launch(Dispatchers.IO) { directory.deleteRecursively() }
        if (id != null) notifyPage(id, error)
    }

    fun save(state: Bundle) {
        if (!awaitingDestination) return
        state.putString("fileRequest", request)
        state.putString("fileSavePath", staged?.absolutePath)
        state.putString("chatDownloadUrl", downloadUrl)
        state.putLong("chatDownloadSize", downloadSize)
    }

    fun close() { pdf?.dismiss(); scope.cancel() }

    companion object { const val SAVE_FILE = 14 }
}
