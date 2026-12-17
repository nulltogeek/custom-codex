package dev.nulltogeek.codexremote.web

import android.Manifest
import android.content.ClipData
import android.content.ClipboardManager
import android.content.ContentResolver
import android.content.Intent
import android.content.ActivityNotFoundException
import android.speech.RecognizerIntent
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.MediaPlayer
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.ResultReceiver
import android.os.SystemClock
import android.view.KeyEvent
import android.view.inputmethod.EditorInfo
import android.widget.EditText
import android.widget.Toast
import androidx.core.view.ContentInfoCompat
import androidx.core.view.ViewCompat
import android.provider.OpenableColumns
import android.webkit.*
import android.widget.FrameLayout
import com.facebook.hermes.reactexecutor.HermesExecutorFactory
import com.facebook.react.ReactInstanceManager
import com.facebook.react.ReactRootView
import com.facebook.react.bridge.Promise
import com.facebook.react.common.LifecycleState
import com.facebook.react.modules.core.DefaultHardwareBackBtnHandler
import com.facebook.react.modules.core.DeviceEventManagerModule
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.cancel
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

/** React renders the workspace. An origin-bound document owns the existing cookies, IndexedDB and RPC connection. */
class ReactWorkspaceActivity : WorkspaceActivity(), DefaultHardwareBackBtnHandler {
    private lateinit var manager: ReactInstanceManager
    private lateinit var root: ReactRootView
    private var port: WebMessagePort? = null
    private var soundPlayer: MediaPlayer? = null
    private var latest: String? = null
    private val pending = mutableMapOf<Int, (JSONObject) -> Unit>()
    private val pasteGrants = mutableMapOf<Int, ContentInfoCompat>()
    private val documents = ConcurrentHashMap<String, Uri>()
    private val uploadScope = MainScope()
    private var serial = 0
    private val origin = configuredServerOrigin()
    private val engine = "$origin/mobile/session.html"
    private val responseNotifications by lazy { ResponseNotifications(this, origin) }
    private var notificationPermission: Promise? = null
    private var notificationTarget: ResponseAlertTarget? = null
    private var activityResumed = false
    private var voiceRequested = false
    private var dictation: Promise? = null
    private var permissionCall: String? = null
    private var serviceCall: String? = null
    private var voiceServiceReady = false
    private var voiceMuted = false

    private fun eligibleMicrophone(request: PermissionRequest): Boolean =
        voiceServiceReady && web.url == engine && trustedOrigin(request.origin) &&
            request.resources.contentEquals(arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE)) &&
            notificationState()?.optBoolean("signedIn") == true

    private fun cancelMicrophone() {
        voiceRequested = false
        permissionCall = null
        voiceServiceReady = false
        if (serviceCall != null) {
            stopService(Intent(this, LiveVoiceService::class.java))
            serviceCall = null
        }
    }

    private fun microphoneReply(id: String, error: String? = null) {
        port?.let { send(it, "voiceMicrophoneReady", JSONObject().put("callId", id).put("error", error)) {} }
    }

    private fun prepareMicrophone(id: String) {
        val state = notificationState() ?: return
        if (state.optString("voiceCallId") != id || serviceCall != null || permissionCall != null) return
        if (!activityResumed || !voiceRequested || !state.optBoolean("signedIn")) {
            microphoneReply(id, "Open the workspace to start voice.")
            return
        }
        voiceRequested = false
        permissionCall = id
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == android.content.pm.PackageManager.PERMISSION_GRANTED) {
            startVoiceService()
        } else requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), VOICE_PERMISSION)
    }

    private fun startVoiceService() {
        val id = permissionCall ?: return
        if (!activityResumed || checkSelfPermission(Manifest.permission.RECORD_AUDIO) != android.content.pm.PackageManager.PERMISSION_GRANTED) return
        permissionCall = null
        serviceCall = id
        val muted = voiceMuted
        val receiver = object : ResultReceiver(Handler(Looper.getMainLooper())) {
            override fun onReceiveResult(resultCode: Int, resultData: Bundle?) {
                if (serviceCall != id || isDestroyed) return
                val active = port ?: return
                val params = JSONObject().put("callId", id)
                when (resultCode) {
                    LiveVoiceService.READY -> {
                        voiceServiceReady = true
                        if (muted != voiceMuted) LiveVoiceService.update(this@ReactWorkspaceActivity, id, voiceMuted)
                        microphoneReply(id)
                    }
                    LiveVoiceService.FAILED -> microphoneReply(id, "Android could not start the voice call.")
                    LiveVoiceService.END -> send(active, "voiceStop", params) {}
                    LiveVoiceService.MUTE, LiveVoiceService.UNMUTE ->
                        send(active, "voiceMute", params.put("muted", resultCode == LiveVoiceService.MUTE)) {}
                }
            }
        }
        try {
            LiveVoiceService.start(this, id, muted, receiver)
        } catch (_: RuntimeException) {
            microphoneReply(id, "Android could not start the voice call.")
        }
    }
    private var monitorSettings: Triple<String, String, Boolean>? = null
    private var monitorSynced = false

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        captureNotificationTarget(intent)
        if (notificationTarget == null && state != null) {
            notificationTarget = ResponseNotifications.targetFrom(Intent()
                .setAction(ResponseNotifications.ACTION_OPEN).putExtras(state), origin)
        }
    }

    override fun onSaveInstanceState(state: Bundle) {
        notificationTarget?.let { target ->
            state.putString(ResponseNotifications.EXTRA_THREAD, target.threadId)
            state.putString(ResponseNotifications.EXTRA_ORIGIN, target.origin)
            state.putString(ResponseNotifications.EXTRA_ACCOUNT, target.account)
        }
        super.onSaveInstanceState(state)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        captureNotificationTarget(intent)
        openNotificationTarget()
    }

    private fun captureNotificationTarget(intent: Intent?) {
        notificationTarget = ResponseNotifications.targetFrom(intent, origin)
        if (intent?.action == ResponseNotifications.ACTION_OPEN) {
            intent.removeExtra(ResponseNotifications.EXTRA_THREAD)
            intent.removeExtra(ResponseNotifications.EXTRA_ORIGIN)
            intent.removeExtra(ResponseNotifications.EXTRA_ACCOUNT)
            intent.action = null
        }
    }

    private fun notificationState(): JSONObject? = latest?.let { JSONObject(it) }

    private fun notificationStatus(): JSONObject {
        val state = notificationState()
        return responseNotifications.status(state?.optString("responseSound", "chime") ?: "chime",
            state?.optBoolean("soundEnabled", true) ?: true)
    }

    private fun syncResponseMonitor(state: JSONObject? = notificationState(), retry: Boolean = false) {
        if (state == null || state.optBoolean("starting")) return
        val scope = ResponseNotifications.stateScope(state)
        val sound = state.optString("responseSound", "chime")
        val soundEnabled = state.optBoolean("soundEnabled", true)
        val settings = if (scope?.first == origin && responseNotifications.requested)
            Triple(scope.second, sound, soundEnabled) else null
        if (!retry && monitorSynced && settings == monitorSettings) return
        if (settings == null || !responseNotifications.canMonitor(sound, soundEnabled)) {
            if (!monitorSynced || retry || monitorSettings != null) ResponseMonitorService.stop(this)
            monitorSynced = true
            monitorSettings = null
            return
        }
        // A foreground service must be started while the Activity is visible.
        if (activityResumed && (retry || settings != monitorSettings)) {
            monitorSynced = true
            monitorSettings = settings
            ResponseMonitorService.start(this, settings.first, sound, soundEnabled)
        }
    }

    private fun publishNotificationStatus() {
        if (::manager.isInitialized) manager.currentReactContext
            ?.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
            ?.emit("responseNotificationStatus", notificationStatus().toString())
    }

    private fun openNotificationTarget() {
        val target = notificationTarget ?: return
        val state = notificationState() ?: return
        val active = port ?: return
        if (!state.optBoolean("connected") || web.url != engine) return
        val scope = ResponseNotifications.stateScope(state) ?: return
        if (!ResponseAlertPolicy.matches(target, scope.first, scope.second)) {
            notificationTarget = null
            Toast.makeText(this, "This notification belongs to a different account.", Toast.LENGTH_LONG).show()
            return
        }
        notificationTarget = null
        send(active, "openNotification", JSONObject().put("id", target.threadId)
            .put("origin", target.origin).put("account", target.account).put("_account", target.account)) { reply ->
            if (reply.has("error") && !isDestroyed) Toast.makeText(this,
                "Could not open this conversation. Select it from your chats.", Toast.LENGTH_LONG).show()
        }
    }

    override fun startWorkspace() {
        manager = ReactInstanceManager.builder().setApplication(application)
            .setCurrentActivity(this).setBundleAssetName("index.android.bundle")
            .setJavaScriptExecutorFactory(HermesExecutorFactory())
            .addPackage(WorkspaceUiPackage()).addPackage(WorkspacePackage(this))
            .setUseDeveloperSupport(false).setInitialLifecycleState(LifecycleState.BEFORE_RESUME).build()
        root = ReactRootView(this)
        web.importantForAccessibility = android.view.View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
        frame.addView(web, FrameLayout.LayoutParams(1, 1))
        frame.addView(root)
        root.viewTreeObserver.addOnGlobalFocusChangeListener { _, field ->
            if (field is EditText && field.getTag(com.facebook.react.R.id.view_tag_native_id) == "chat-composer") {
                field.setOnKeyListener { _, code, event ->
                    val enter = code == KeyEvent.KEYCODE_ENTER || code == KeyEvent.KEYCODE_NUMPAD_ENTER
                    if (!enter || event.isAltPressed || event.isMetaPressed) return@setOnKeyListener false
                    if (event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0) {
                        if (event.isCtrlPressed || event.isShiftPressed) {
                            val start = field.selectionStart
                            val end = field.selectionEnd
                            if (start >= 0 && end >= 0) {
                                field.text.replace(minOf(start, end), maxOf(start, end), "\n")
                                field.setSelection(minOf(start, end) + 1)
                            }
                        } else {
                            field.onEditorAction(EditorInfo.IME_ACTION_SEND)
                        }
                    }
                    true
                }
                ViewCompat.setOnReceiveContentListener(field, arrayOf("image/*")) { _, payload ->
                    val parts = payload.partition { imageUri(it) != null }
                    parts.first?.let { pasteContent(it) }
                    parts.second
                }
            }
        }
        web.settings.mediaPlaybackRequiresUserGesture = false
        web.webChromeClient = object : WebChromeClient() {
            override fun onPermissionRequest(request: PermissionRequest) {
                if (eligibleMicrophone(request) && checkSelfPermission(Manifest.permission.RECORD_AUDIO) == android.content.pm.PackageManager.PERMISSION_GRANTED) {
                    request.grant(arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE))
                } else request.deny()
            }
        }
        root.startReactApplication(manager, "CustomCodex", null)
        web.loadUrl(engine)
    }

    override fun allowNavigation(uri: Uri) = false

    override fun workspaceResource(request: WebResourceRequest): WebResourceResponse? {
        val uri = request.url
        if (!trustedOrigin(uri) || request.method != "GET") return null
        val path = uri.path ?: return null
        if (path.startsWith("/mobile/picked/")) {
            val file = documents.remove(path) ?: return WebResourceResponse("text/plain", "utf-8", null)
            return try {
                val stream = contentResolver.openInputStream(file) ?: throw java.io.IOException()
                WebResourceResponse(contentResolver.getType(file) ?: "application/octet-stream", null, stream)
            } catch (_: Exception) {
                WebResourceResponse("text/plain", "utf-8", 404, "File unavailable", emptyMap(), null)
            }
        }
        if (path.startsWith("/mobile/voice-previews/")) {
            val filename = path.removePrefix("/mobile/voice-previews/")
            if (!Regex("[a-z0-9-]+\\.mp3").matches(filename)) return null
            val sample = try { assets.open("voice-previews/$filename") } catch (_: java.io.FileNotFoundException) { null }
            return if (sample != null) WebResourceResponse("audio/mpeg", null, sample)
                else WebResourceResponse("text/plain", "utf-8", 404, "Preview unavailable", emptyMap(), null)
        }
        val asset = when (path) {
            "/mobile/session.html" -> "session.html"
            "/mobile/session.js" -> "session.js"
            "/mobile/voice.js" -> "voice.js"
            "/mobile/runtime.js" -> "runtime.js"
            "/mobile/file_actions.js" -> "file_actions.js"
            else -> return null
        }
        val content = if (asset == "session.html") {
            assets.open(asset).bufferedReader(Charsets.UTF_8).use {
                configuredSessionDocument(it.readText()).byteInputStream(Charsets.UTF_8)
            }
        } else assets.open(asset)
        return WebResourceResponse(if (asset.endsWith(".js")) "application/javascript" else "text/html", "utf-8", content)
    }

    override fun pageReady(url: String) {
        cancelMicrophone()
        if (url != engine || isDestroyed) return
        val channel = web.createWebMessageChannel()
        port?.close()
        port = channel[0]
        channel[0].setWebMessageCallback(object : WebMessagePort.WebMessageCallback() {
            override fun onMessage(port: WebMessagePort, message: WebMessage) {
                if (this@ReactWorkspaceActivity.port != port || isDestroyed || web.url != engine) return
                val data = JSONObject(message.data ?: return)
                if (data.has("voiceMicrophone")) {
                    prepareMicrophone(data.getString("voiceMicrophone"))
                } else if (data.has("fileAction")) {
                    if (this@ReactWorkspaceActivity.port == port && !isDestroyed && web.url == engine) {
                        startFileAction(data.optString("fileAction"))
                    }
                } else if (data.has("uploadFile")) {
                    if (this@ReactWorkspaceActivity.port == port && !isDestroyed && web.url == engine) {
                        uploadDocument(port, data.getJSONObject("uploadFile"))
                    }
                } else if (data.has("completion")) {
                    val completion = data.optJSONObject("completion") ?: return
                    if (responseNotifications.complete(completion, notificationState()) == ResponseAlertRoute.SOUND) {
                        playNotificationSound(completion.optString("sound").takeIf { it in ResponseAlertPolicy.sounds } ?: "chime")
                    }
                } else if (data.has("sound")) {
                    playNotificationSound(data.getString("sound"))
                } else if (data.has("state")) {
                    latest = data.getString("state")
                    val state = JSONObject(latest!!)
                    val id = state.optString("voiceCallId")
                    val muted = state.optBoolean("voiceMuted")
                    val expected = serviceCall ?: permissionCall
                    if (expected != null && expected != id) {
                        cancelMicrophone()
                    } else if (voiceServiceReady && voiceMuted != muted) {
                        LiveVoiceService.update(this@ReactWorkspaceActivity, id, muted)
                    }
                    voiceMuted = muted
                    responseNotifications.updateState(state)
                    syncResponseMonitor(state)
                    manager.currentReactContext?.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
                        ?.emit("workspaceState", latest)
                    openNotificationTarget()
                } else {
                    pending.remove(data.optInt("id"))?.invoke(data)
                }
            }
        })
        // Android creates a message with an opaque sender origin. Bind the port to this
        // locally packaged document with a one-time challenge and an exact target origin.
        val handshake = UUID.randomUUID().toString()
        web.evaluateJavascript("window.workspaceHandshake = " + JSONObject.quote(handshake)) {
            if (!isDestroyed && web.url == engine) {
                web.postWebMessage(WebMessage(handshake, arrayOf(channel[1])), Uri.parse(origin))
            }
        }
    }

    private fun playNotificationSound(name: String) {
        val resource = when (name) {
            "chime" -> R.raw.chime
            "bell" -> R.raw.bell
            "ripple" -> R.raw.ripple
            "marimba" -> R.raw.marimba
            "spark" -> R.raw.spark
            else -> return
        }
        val audio = getSystemService(AudioManager::class.java)
        if (audio.ringerMode != AudioManager.RINGER_MODE_NORMAL) return
        soundPlayer?.release()
        soundPlayer = null
        val attributes = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION_EVENT)
            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build()
        val player = MediaPlayer.create(this, resource, attributes, AudioManager.AUDIO_SESSION_ID_GENERATE) ?: return
        soundPlayer = player
        fun release() {
            if (soundPlayer === player) {
                soundPlayer = null
                player.release()
            }
        }
        player.setOnCompletionListener { release() }
        player.setOnErrorListener { _, _, _ -> release(); true }
        try { player.start() } catch (_: IllegalStateException) { release() }
    }

    fun dispatch(op: String, args: String, promise: Promise) {
        if (op == "dictate") {
            val state = notificationState()
            if (!activityResumed || state?.optBoolean("signedIn") != true || state.optString("voicePhase").isNotEmpty() || dictation != null) {
                promise.reject("dictation", "Open the chat and finish the current voice session first.")
                return
            }
            val language = JSONObject(args).optString("language")
            val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
                .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                .putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
                .putExtra(RecognizerIntent.EXTRA_PROMPT, "Dictate your message")
            if (language.isNotEmpty()) intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, language)
            dictation = promise
            try {
                startActivityForResult(intent, DICTATION_REQUEST)
            } catch (_: ActivityNotFoundException) {
                dictation = null
                promise.reject("dictation", "Install or enable an Android speech recognition app to use dictation.")
            } catch (_: SecurityException) {
                dictation = null
                promise.reject("dictation", "Android blocked speech recognition. Check your voice input settings.")
            }
            return
        }
        if (op == "cancelDictation") {
            if (dictation != null) finishActivity(DICTATION_REQUEST)
            promise.resolve(null)
            return
        }
        if (op == "voiceStart") {
            if (!activityResumed || web.url != engine || notificationState()?.optBoolean("signedIn") != true) {
                promise.reject("voice", "Open the workspace to start voice."); return
            }
            voiceRequested = true
        }
        if (op == "snapshot") { promise.resolve(latest); return }
        if (op == "checkUpdate") { updater.check(true); promise.resolve(null); return }
        if (op == "responseNotificationStatus") { promise.resolve(notificationStatus().toString()); return }
        if (op == "setResponseNotifications") {
            if (notificationPermission != null) { promise.reject("permission", "Wait for the Android permission dialog."); return }
            val enabled = JSONObject(args).optBoolean("enabled")
            responseNotifications.request(enabled)
            if (enabled && responseNotifications.canPrompt()) {
                notificationPermission = promise
                responseNotifications.permissionRequested()
                requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), RESPONSE_PERMISSION)
            } else {
                syncResponseMonitor()
                promise.resolve(notificationStatus().toString())
                publishNotificationStatus()
            }
            return
        }
        if (op == "responseNotificationSettings") {
            val state = notificationState()
            try {
                responseNotifications.openSettings(state?.optString("responseSound", "chime") ?: "chime",
                    state?.optBoolean("soundEnabled", true) ?: true)
                promise.resolve(null)
            } catch (_: RuntimeException) { promise.reject("notifications", "Open Codex notification settings from Android Settings.") }
            return
        }
        if (op == "previewResponseNotification") {
            if (responseNotifications.preview(notificationState())) promise.resolve(notificationStatus().toString())
            else promise.reject("notifications", "Enable response pop-ups and allow notifications in Android settings first.")
            return
        }
        val active = port
        if (active == null || web.url != engine) { promise.reject("closed", "Reconnect to the workspace."); return }
        val params = JSONObject(args)
        val finish: (JSONObject) -> Unit = { reply ->
            if (reply.has("error")) promise.reject("workspace", reply.getString("error"))
            else promise.resolve(reply.optString("result", "null"))
        }
        if (op != "pick") { send(active, op, params, finish); return }
        val source = params.getString("source")
        if (source == "clipboard") {
            try {
                val clipboard = getSystemService(ClipboardManager::class.java)
                val images = imageUris(clipboard.primaryClip)
                require(images.isNotEmpty()) { "Copy an image, then paste it into the message box." }
                sendFiles(images, params, true, null, finish)
            } catch (e: Exception) { promise.reject("clipboard", e) }
        } else chooseFiles(source) { selection ->
            sendFiles(selection.orEmpty().toList(), params, false, null, finish)
        }
    }

    private fun imageUri(item: ClipData.Item): Uri? {
        val uri = item.uri ?: return null
        if (uri.scheme != ContentResolver.SCHEME_CONTENT) return null
        return try { uri.takeIf { contentResolver.getType(it)?.startsWith("image/") == true } }
        catch (_: SecurityException) { null }
    }

    private fun imageUris(clip: ClipData?): List<Uri> =
        if (clip == null) emptyList() else (0 until clip.itemCount).mapNotNull { imageUri(clip.getItemAt(it)) }

    private fun pasteContent(content: ContentInfoCompat) {
        val state = latest?.let { JSONObject(it) } ?: return
        if (!state.optBoolean("signedIn")) return
        val params = JSONObject()
            .put("_account", if (state.isNull("accountId")) state.optString("username") else state.get("accountId"))
            .put("_thread", state.optJSONObject("selected")?.optString("id") ?: "")
            .put("projectId", state.opt("projectId") ?: JSONObject.NULL)
        sendFiles(imageUris(content.clip), params, true, content) { result ->
            if (result.has("error") && !isDestroyed)
                Toast.makeText(this, result.getString("error"), Toast.LENGTH_LONG).show()
        }
    }

    private fun sendFiles(files: List<Uri>, params: JSONObject, pasted: Boolean, grant: ContentInfoCompat?,
                          finish: (JSONObject) -> Unit) {
        val paths = mutableListOf<String>()
        try {
            val active = port ?: error("Reconnect to the workspace.")
            check(web.url == engine) { "Reconnect to the workspace." }
            val descriptors = JSONArray()
            for (uri in files) {
                val mime = contentResolver.getType(uri) ?: "application/octet-stream"
                var name = if (pasted) "Pasted image." + mime.substringAfter('/').substringBefore('+') else "Attachment"
                var size = -1L
                contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use {
                    if (it.moveToFirst()) {
                        val nameColumn = it.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                        val sizeColumn = it.getColumnIndex(OpenableColumns.SIZE)
                        if (nameColumn >= 0 && !it.isNull(nameColumn)) name = it.getString(nameColumn)
                        if (sizeColumn >= 0 && !it.isNull(sizeColumn)) size = it.getLong(sizeColumn)
                    }
                }
                val path = "/mobile/picked/" + UUID.randomUUID()
                paths.add(path)
                documents[path] = uri
                descriptors.put(JSONObject().put("url", path).put("name", name).put("size", size).put("mime", mime))
            }
            params.put("files", descriptors)
            val id = send(active, "pickedFiles", params) { result ->
                paths.forEach { documents.remove(it) }
                finish(result)
            }
            if (grant != null) pasteGrants[id] = grant
        } catch (e: Exception) {
            paths.forEach { documents.remove(it) }
            finish(JSONObject().put("error", e.message ?: "Could not read the attachment."))
        }
    }

    private fun uploadDocument(active: WebMessagePort, request: JSONObject) {
        val id = request.getInt("id")
        fun post(kind: String, result: JSONObject) {
            if (!isDestroyed && port == active && web.url == engine)
                active.postMessage(WebMessage(JSONObject().put(kind, result.put("id", id)).toString()))
        }
        fun reply(result: JSONObject) = post("uploadResult", result)
        val uri = documents.remove(request.optString("path"))
        if (uri == null) {
            reply(JSONObject().put("error", "Choose the file again."))
            return
        }
        val address = "$origin/v1/attachments"
        val cookie = CookieManager.getInstance().getCookie(address)
        val limit = request.optLong("limit").coerceIn(1, 1024L * 1024 * 1024)
        val total = request.optLong("size")
        val name = request.optString("name", "Attachment")
        val mime = request.optString("mime").takeIf { it.matches(Regex("[A-Za-z0-9.+-]+/[A-Za-z0-9.+-]+")) }
            ?: "application/octet-stream"
        uploadScope.launch {
            try {
                if (cookie.isNullOrEmpty()) {
                    reply(JSONObject().put("status", 401))
                    return@launch
                }
                val result = withContext(Dispatchers.IO) {
                    val connection = URL(address).openConnection() as HttpURLConnection
                    try {
                        connection.requestMethod = "POST"
                        connection.instanceFollowRedirects = false
                        connection.connectTimeout = 15000
                        connection.readTimeout = 60000
                        connection.doOutput = true
                        connection.setChunkedStreamingMode(65536)
                        connection.setRequestProperty("Origin", origin)
                        connection.setRequestProperty("Cookie", cookie)
                        connection.setRequestProperty("Content-Type", mime)
                        connection.setRequestProperty("X-File-Name", Uri.encode(name))
                        val buffer = ByteArray(65536)
                        var size = 0L
                        var lastUpdate = SystemClock.elapsedRealtime()
                        suspend fun progress(saving: Boolean) {
                            withContext(Dispatchers.Main) {
                                post("uploadBytes", JSONObject().put("sent", size)
                                    .put("total", if (saving) size else total).put("saving", saving))
                            }
                        }
                        val file = contentResolver.openInputStream(uri) ?: error("Could not open the selected file.")
                        // Abort the connection before closing the chunked request on a partial upload.
                        file.use { input ->
                            val output = connection.outputStream
                            try {
                                while (true) {
                                    ensureActive()
                                    val count = input.read(buffer)
                                    if (count < 0) break
                                    size += count
                                    require(size <= limit) { "The file exceeds the upload limit." }
                                    output.write(buffer, 0, count)
                                    val now = SystemClock.elapsedRealtime()
                                    if (now - lastUpdate >= 250) {
                                        progress(false)
                                        lastUpdate = now
                                    }
                                }
                                require(size > 0) { "Choose a non-empty file." }
                                output.close()
                                progress(true)
                            } catch (e: Exception) {
                                connection.disconnect()
                                throw e
                            }
                        }
                        val status = connection.responseCode
                        val body = if (status == 201) connection.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() } else ""
                        JSONObject().put("status", status).put("body", body)
                    } finally {
                        connection.disconnect()
                    }
                }
                reply(result)
            } catch (e: CancellationException) {
                throw e
            } catch (e: IllegalArgumentException) {
                reply(JSONObject().put("error", e.message ?: "Could not upload the file."))
            } catch (_: Exception) {
                reply(JSONObject().put("error", "Could not upload the file."))
            }
        }
    }

    private fun send(active: WebMessagePort, op: String, params: JSONObject, finish: (JSONObject) -> Unit): Int {
        val id = ++serial
        active.postMessage(WebMessage(JSONObject().put("id", id).put("op", op).put("params", params).toString()))
        pending[id] = { reply -> pasteGrants.remove(id); finish(reply) }
        return id
    }

    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode != DICTATION_REQUEST) return
        val pending = dictation ?: return
        dictation = null
        val text = data?.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS)?.firstOrNull().orEmpty()
        when (resultCode) {
            RESULT_OK -> pending.resolve(JSONObject.quote(text))
            RESULT_CANCELED -> pending.resolve(null)
            else -> pending.reject("dictation", "Speech recognition could not finish. Try again.")
        }
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, results: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, results)
        if (requestCode == VOICE_PERMISSION) {
            if (results.firstOrNull() == android.content.pm.PackageManager.PERMISSION_GRANTED) startVoiceService()
            else permissionCall?.let {
                permissionCall = null
                microphoneReply(it, "Allow microphone access to start a voice call.")
            }
        }
        if (requestCode == RESPONSE_PERMISSION) {
            syncResponseMonitor(retry = true)
            notificationPermission?.resolve(notificationStatus().toString())
            notificationPermission = null
            publishNotificationStatus()
        }
    }

    override fun onResume() {
        super.onResume()
        activityResumed = true
        startVoiceService()
        manager.onHostResume(this, this)
        syncResponseMonitor(retry = true)
        publishNotificationStatus()
        openNotificationTarget()
    }
    override fun onPause() {
        activityResumed = false
        manager.onHostPause(this)
        super.onPause()
    }
    @Deprecated("Android back callback")
    override fun onBackPressed() { manager.onBackPressed() }
    override fun invokeDefaultOnBackPressed() {
        if (voiceServiceReady) moveTaskToBack(true) else super.onBackPressed()
    }
    override fun onStop() {
        if (web.url == engine) web.evaluateJavascript("stopVoicePreview()", null)
        super.onStop()
    }

    override fun onDestroy() {
        dictation?.resolve(null)
        dictation = null
        cancelMicrophone()
        uploadScope.cancel()
        notificationPermission?.reject("closed", "The workspace was closed.")
        notificationPermission = null
        soundPlayer?.release()
        soundPlayer = null
        port?.close()
        pending.values.forEach { it(JSONObject().put("error", "The workspace was closed.")) }
        pasteGrants.clear()
        documents.clear()
        pending.clear()
        root.unmountReactApplication()
        manager.onHostDestroy(this)
        manager.destroy()
        super.onDestroy()
    }

    companion object {
        private const val RESPONSE_PERMISSION = 5104
        private const val VOICE_PERMISSION = 5105
        private const val DICTATION_REQUEST = 5106
    }
}
