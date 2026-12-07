package dev.nulltogeek.codexremote

import java.io.IOException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong
import kotlinx.coroutines.*
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.serialization.json.*
import okhttp3.*
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody.Companion.toRequestBody
import java.net.URLEncoder
import java.io.File

class SessionExpiredException : IOException("Your session expired. Please sign in again.")
class RpcException(val code: Int, message: String) : IOException(message)
class HostHttpException(val statusCode: Int) : IOException("Host returned HTTP $statusCode")
class RpcTimeoutException : IOException("Host response timed out; reconnecting. If you sent a message, check chat history before resending")
class CommandOutputUnsupportedException : IOException("Update the computer's server to disable command output downloads.")
data class LoginSession(val token: String, val username: String, val expiresAt: Long)

class RpcClient(private val connectTimeoutMillis: Long = 20000, private val requestTimeoutMillis: Long = 30000) {
    private val http = OkHttpClient.Builder().connectTimeout(15, TimeUnit.SECONDS).readTimeout(30, TimeUnit.SECONDS)
        .pingInterval(20, TimeUnit.SECONDS).build()
    private val chatDownloads = Semaphore(2)
    private val ids = AtomicLong()
    private val pending = ConcurrentHashMap<Long, CompletableDeferred<JsonObject>>()
    val events = Channel<JsonObject>(1024)
    val status = MutableStateFlow("Offline")
    @Volatile var epoch = ""; private set
    @Volatile var sequence = 0L; private set
    @Volatile private var socket: WebSocket? = null
    private var opened: CompletableDeferred<Unit>? = null
    @Volatile private var endpoint = ""; @Volatile private var token = ""

    fun configure(endpoint: String, token: String = "") {
        val url = endpoint.toHttpUrlOrNull() ?: throw IllegalArgumentException("Enter a valid HTTPS host URL")
        val localDebug = BuildConfig.DEBUG && url.host in listOf("127.0.0.1", "localhost", "10.0.2.2")
        require(url.scheme == "https" || localDebug) { "Use HTTPS for your private host" }
        require(url.username.isEmpty() && url.password.isEmpty() && url.query == null && url.encodedPath == "/" && url.fragment == null) { "Use a host URL without credentials, path or query" }
        this.endpoint = endpoint.trimEnd('/'); this.token = token
    }
    suspend fun login(endpoint: String, username: String, password: String): LoginSession = authenticate(endpoint, username, password, false)
    suspend fun signup(endpoint: String, username: String, password: String): LoginSession = authenticate(endpoint, username, password, true)
    private suspend fun authenticate(endpoint: String, username: String, password: String, signup: Boolean): LoginSession = withContext(Dispatchers.IO) {
        configure(endpoint)
        require(username.isNotBlank() && password.isNotEmpty()) { "Enter a username and password" }
        val body = buildJsonObject { put("username", username); put("password", password) }
            .toString().toRequestBody("application/json".toMediaType())
        val session = http.newBuilder().followRedirects(false).followSslRedirects(false).build()
            .newCall(Request.Builder().url(this@RpcClient.endpoint + if (signup) "/v1/signup" else "/v1/login")
                .header("X-Codex-Account-Identity", "2").post(body).build()).awaitParsed {
            if (!it.isSuccessful) throw IOException(when (it.code) {
                400 -> if (signup) "Choose a username with 1–64 letters, numbers, dots, underscores or hyphens, and a password of at least 12 characters." else "Enter a username and password"
                401 -> "Username or password was rejected"
                403 -> if (signup) "New registrations are currently closed. Ask the administrator to create your account." else "This account is unavailable. Contact the administrator."
                409 -> "That username is already taken. Choose another."
                426 -> "Update Codex Remote to sign in to this recreated account."
                429 -> "Too many login attempts. Try again later."
                404, 405, 501 -> if (signup) "Update the server to enable account registration." else "Sign-in failed (HTTP ${it.code})"
                else -> if (signup) "Could not create your account (HTTP ${it.code})" else "Sign-in failed (HTTP ${it.code})"
            })
            val result = WireJson.parseToJsonElement(it.body?.string() ?: "{}").jsonObject
            val session = LoginSession(result.text("token"), result.text("username"), result["expiresAt"]?.jsonPrimitive?.longOrNull ?: 0)
            require(session.token.length == 43 && session.expiresAt > System.currentTimeMillis()) { "Invalid sign-in response" }
            session
        }
        token = session.token; epoch = ""; sequence = 0
        while (events.tryReceive().isSuccess) { }
        session
    }
    /** Account management requests use the same private session and never follow redirects. */
    suspend fun accountRequest(path: String, method: String, body: JsonObject = buildJsonObject {}): JsonObject = withContext(Dispatchers.IO) {
        require(path == "/v1/admin/users" || path == "/v1/admin/settings" ||
            Regex("^/v1/admin/users/[A-Za-z0-9._-]+(?:/revoke)?$").matches(path)) { "Invalid account request" }
        require(method in listOf("GET", "POST", "PATCH", "DELETE")) { "Invalid account method" }
        val request = Request.Builder().url(endpoint + path).header("Authorization", "Bearer $token").header("X-Codex-Account-Identity", "2")
        if (method == "GET") request.get() else request.method(method, body.toString().toRequestBody("application/json".toMediaType()))
        http.newBuilder().followRedirects(false).followSslRedirects(false).build().newCall(request.build()).awaitParsed {
            if (it.code == 401) throw SessionExpiredException()
            if (!it.isSuccessful) throw IOException(when (it.code) {
                400 -> "Check the username, password, or requested account change."
                403 -> "This action is available to the administrator. You cannot disable your own administrator account."
                404 -> "The user is no longer available. Refresh the user list."
                409 -> if (method == "POST" && path == "/v1/admin/users")
                    "This username is unavailable. It may already exist, or the server needs an update before a deleted username can be reused."
                    else "That change conflicts with the account state. Refresh the user list and try again."
                429 -> "Too many account requests. Try again later."
                else -> "Could not update users (HTTP ${it.code})"
            })
            WireJson.parseToJsonElement(it.body?.string() ?: "{}").jsonObject
        }
    }
    suspend fun logout() = withContext(Dispatchers.IO) {
        http.newCall(Request.Builder().url(endpoint + "/v1/logout").header("Authorization", "Bearer $token")
            .post("{}".toRequestBody("application/json".toMediaType())).build()).awaitParsed {
            if (!it.isSuccessful && it.code != 401) throw IOException("Sign-out failed (HTTP ${it.code})")
        }
    }
    suspend fun changePassword(currentPassword: String, newPassword: String) = withContext(Dispatchers.IO) {
        val body = jsonObject("currentPassword" to currentPassword, "newPassword" to newPassword)
            .toString().toRequestBody("application/json".toMediaType())
        http.newBuilder().followRedirects(false).followSslRedirects(false).build()
            .newCall(Request.Builder().url(endpoint + "/v1/password").header("Authorization", "Bearer $token").post(body).build())
            .awaitParsed {
                if (it.code == 401) throw SessionExpiredException()
                if (!it.isSuccessful) throw IOException(when (it.code) {
                    400 -> "Use a different password with at least 12 characters and at most 1024 bytes."
                    403 -> "Current password was rejected."
                    429 -> "Too many password attempts. Try again later."
                    409 -> "Another password change occurred. Try again."
                    404, 405, 501 -> "Update the computer's server to enable password changes."
                    else -> "Password change failed (HTTP ${it.code})."
                })
                require(WireJson.parseToJsonElement(it.body?.string() ?: "{}").jsonObject["ok"]?.jsonPrimitive?.booleanOrNull == true) { "Invalid password change response" }
            }
    }
    suspend fun get(path: String): JsonObject = withContext(Dispatchers.IO) {
        http.newCall(Request.Builder().url(endpoint + path).header("Authorization", "Bearer $token").build()).awaitParsed {
            if (it.code == 401) throw SessionExpiredException()
            if (!it.isSuccessful) throw HostHttpException(it.code)
            WireJson.parseToJsonElement(it.body?.string() ?: "{}").jsonObject
        }
    }
    suspend fun files(input: JsonObject): JsonObject = withContext(Dispatchers.IO) {
        val body = input.toString().toRequestBody("application/json".toMediaType())
        http.newBuilder().followRedirects(false).followSslRedirects(false).build().newCall(
            Request.Builder().url(endpoint + "/v1/files").header("Authorization", "Bearer $token").post(body).build()).awaitParsed {
            if (it.code == 401) throw SessionExpiredException()
            if (!it.isSuccessful) throw IOException(when (it.code) {
                400 -> "Invalid file request. Refresh the project and try again."
                403 -> "This file or folder is read-only or outside your project. Links cannot be opened."
                404 -> "The file, folder or project is no longer available. Refresh and try again."
                409 -> "This file changed on the server. Copy your edits, then reload the latest version."
                413 -> "This file or folder is too large. The editor supports text files up to 256 KB."
                415 -> "Only UTF-8 text files can be edited. Binary files and links cannot be opened."
                429 -> "Wait for current file operations to finish, then retry."
                else -> "Project files are unavailable (HTTP ${it.code}). Try again after reconnecting."
            })
            WireJson.parseToJsonElement(it.body?.string() ?: "{}").jsonObject
        }
    }
    suspend fun upload(name: String, mimeType: String, bytes: ByteArray, progress: (Int) -> Unit = {}): Attachment = withContext(Dispatchers.IO) {
        require(bytes.isNotEmpty() && bytes.size <= MAX_UPLOAD_BYTES) { "Select a non-empty file up to 100 MB" }
        val body = object : RequestBody() {
            override fun contentType() = mimeType.toMediaType()
            override fun contentLength() = bytes.size.toLong()
            override fun writeTo(sink: okio.BufferedSink) {
                var offset = 0; var lastPercent = -1
                progress(0)
                while (offset < bytes.size) {
                    val count = minOf(64 * 1024, bytes.size - offset)
                    sink.write(bytes, offset, count); offset += count
                    val percent = (100L * offset / bytes.size).toInt()
                    if (percent != lastPercent) { progress(percent); lastPercent = percent }
                }
            }
        }
        val call = http.newBuilder().writeTimeout(60, TimeUnit.SECONDS).readTimeout(60, TimeUnit.SECONDS).build()
            .newCall(Request.Builder().url(endpoint + "/v1/attachments").header("Authorization", "Bearer $token")
                .header("X-File-Name", URLEncoder.encode(name, "UTF-8").replace("+", "%20")).post(body).build())
        suspendCancellableCoroutine { continuation ->
            continuation.invokeOnCancellation { call.cancel() }
            call.enqueue(object : Callback {
                override fun onFailure(call: Call, e: IOException) { continuation.resumeWith(Result.failure(e)) }
                override fun onResponse(call: Call, response: Response) {
                    continuation.resumeWith(runCatching { response.use {
                        if (it.code == 401) throw SessionExpiredException()
                        if (!it.isSuccessful) throw IOException(if (it.code == 413) "File is larger than 100 MB" else "Attachment upload failed (HTTP ${it.code})")
                        parseAttachment(WireJson.parseToJsonElement(it.body?.string() ?: "{}").jsonObject)
                    } })
                }
            })
        }
    }
    suspend fun downloadAttachmentImage(path: String): ByteArray = withContext(Dispatchers.IO) {
        if (path.startsWith("data:")) {
            val prefix = Regex("^data:image/(png|jpeg|webp|gif);base64,").find(path)
                ?: throw IllegalArgumentException("Image preview unavailable")
            val encoded = path.substring(prefix.value.length)
            require(encoded.length <= ((20 * 1024 * 1024 + 2) / 3) * 4) { "Image preview unavailable" }
            return@withContext java.util.Base64.getDecoder().decode(encoded).also {
                require(it.isNotEmpty() && it.size <= 20 * 1024 * 1024) { "Image preview unavailable" }
            }
        }
        require(path.startsWith("/") && path.length <= 4096 && !path.contains('\u0000')) { "Image preview unavailable" }
        val url = (endpoint + "/v1/attachments/image").toHttpUrlOrNull()!!.newBuilder()
            .addQueryParameter("path", path).build()
        // Only the configured host receives the session, including when a server returns a redirect.
        val call = http.newBuilder().followRedirects(false).followSslRedirects(false).build()
            .newCall(Request.Builder().url(url).header("Authorization", "Bearer $token").build())
        suspendCancellableCoroutine { continuation ->
            continuation.invokeOnCancellation { call.cancel() }
            call.enqueue(object : Callback {
                override fun onFailure(call: Call, e: IOException) { continuation.resumeWith(Result.failure(e)) }
                override fun onResponse(call: Call, response: Response) {
                    continuation.resumeWith(runCatching { response.use {
                        if (it.code == 401) throw SessionExpiredException()
                        if (it.code != 200) throw IOException("Image preview unavailable")
                        val body = it.body ?: throw IOException("Image preview unavailable")
                        val type = body.contentType()?.let { mime -> "${mime.type}/${mime.subtype}" }
                        require(type in setOf("image/png", "image/jpeg", "image/webp", "image/gif")) { "Image preview unavailable" }
                        require(body.contentLength() <= 20 * 1024 * 1024) { "Image preview unavailable" }
                        body.byteStream().use { input -> readAttachmentBytes(input, 20 * 1024 * 1024) }
                    } })
                }
            })
        }
    }
    suspend fun downloadChatArtifact(threadId: String, item: TimelineItem, artifact: ChatArtifact): ByteArray = chatDownloads.withPermit { withContext(Dispatchers.IO) {
        val source = artifact.source
        if (source.startsWith("data:image/")) return@withContext downloadAttachmentImage(source)
        val publicImage = source.startsWith("https://") || source.startsWith("http://")
        val builder = if (publicImage) {
            require(artifact.image && source.startsWith("https://")) { "Only HTTPS image links can be previewed." }
            Request.Builder().url(source)
        } else Request.Builder().url(endpoint + "/v1/chat-file").header("Authorization", "Bearer $token").post(
            jsonObject("threadId" to threadId, "itemId" to item.id, "turnId" to item.turnId, "source" to source)
                .toString().toRequestBody("application/json".toMediaType()))
        // Public image hosts never receive the private server's session or redirect requests.
        http.newBuilder().followRedirects(false).followSslRedirects(false).build().newCall(builder.build()).awaitParsed {
            if (!publicImage && it.code == 401) throw SessionExpiredException()
            if (!it.isSuccessful) throw IOException(when(it.code) {
                403 -> "This output is outside your workspace or is no longer attached to this reply."
                404 -> "This output is no longer available on the server. Ask Codex to recreate it."
                413 -> "Chat downloads support files up to 100 MB."
                else -> "Could not load this output (HTTP ${it.code}). Tap Retry."
            })
            val limit = if (publicImage) 8 * 1024 * 1024 else 100 * 1024 * 1024
            val sizeError = if (publicImage) "Image preview is too large." else "Chat downloads support files up to 100 MB."
            val body = it.body ?: throw IOException("The server returned an empty download.")
            require(body.contentLength() <= limit) { sizeError }
            if (body.contentLength() >= 0) return@awaitParsed body.bytes()
            body.byteStream().use { input ->
                val output = java.io.ByteArrayOutputStream(); val chunk = ByteArray(32768)
                while (true) {
                    val count = input.read(chunk); if (count < 0) break
                    require(output.size() + count <= limit) { sizeError }
                    output.write(chunk, 0, count)
                }
                output.toByteArray()
            }
        }
    }
    }
    suspend fun downloadAppUpdate(update: AppUpdate, directory: File, progress: (Int) -> Unit): File = withContext(Dispatchers.IO) {
        // Keep session headers on this configured host; update metadata cannot redirect downloads.
        val call = http.newBuilder().followRedirects(false).followSslRedirects(false).callTimeout(15, TimeUnit.MINUTES).build()
            .newCall(Request.Builder().url(endpoint + update.downloadPath).header("Authorization", "Bearer $token").build())
        val cancellation = launch(start = CoroutineStart.UNDISPATCHED) {
            try { awaitCancellation() } finally { call.cancel() }
        }
        try { call.execute().use {
                if (it.code == 401) throw SessionExpiredException()
                if (it.code != 200) throw IOException("Update download failed (HTTP ${it.code}). Check for updates and retry.")
                val body = it.body ?: throw IOException("Empty update download")
                if (body.contentLength() >= 0 && body.contentLength() != update.size) throw IOException("Update size did not match")
                body.byteStream().use { input -> receiveAppUpdate(input, directory, update, progress) }
            } } finally { cancellation.cancel() }
    }
    suspend fun connect(loadCommandOutput: Boolean = true, allowLegacyCommandOutput: Boolean = false): JsonObject {
        close(); status.value = "Connecting"; val ready = CompletableDeferred<Unit>(); opened = ready
        val request = Request.Builder().url(endpoint.replaceFirst("https://", "wss://").replaceFirst("http://", "ws://") + "/v1/rpc")
            .header("Authorization", "Bearer $token").build()
        val attempt = synchronized(this) { http.newWebSocket(request, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) { ready.complete(Unit) }
            override fun onMessage(webSocket: WebSocket, text: String) {
                if (webSocket !== socket) return
                try {
                    val message = WireJson.parseToJsonElement(text).jsonObject
                    val id = (message["id"] as? JsonPrimitive)?.longOrNull
                    if (id != null) {
                        val waiting = pending.remove(id)
                        if (message["error"] != null) waiting?.completeExceptionally(RpcException(message.obj("error")["code"]?.jsonPrimitive?.intOrNull ?: -1, message.obj("error").text("message", "Request failed")))
                        else waiting?.complete(JsonObject(message.obj("result") + mapOf("_bridgeSequence" to (message["bridgeSequence"] ?: JsonPrimitive(0)))))
                    } else if (message.text("type") == "event") {
                        val next = (message["sequence"] as? JsonPrimitive)?.longOrNull ?: 0
                        val incomingEpoch = message.text("epoch")
                        if (incomingEpoch == epoch && next <= sequence) return
                        val previousEpoch = epoch; val previousSequence = sequence
                        // A receiver may resume inside trySend. Publish its reconnect
                        // cursor first, but keep undelivered events eligible for replay.
                        epoch = incomingEpoch; sequence = next
                        if (!events.trySend(JsonObject(message.obj("message") + mapOf("_bridgeSequence" to JsonPrimitive(next), "_bridgeEpoch" to JsonPrimitive(incomingEpoch)))).isSuccess) {
                            epoch = previousEpoch; sequence = previousSequence
                            webSocket.close(1013, "Resynchronize"); return
                        }
                    }
                } catch (_: Exception) { webSocket.close(1002, "Invalid host message") }
            }
            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) { abortSocket(webSocket, "Connection lost", response?.code == 401) }
            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) { abortSocket(webSocket, "Offline", code == 1008) }
            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) { webSocket.close(code, reason) }
        }).also { socket = it } }
        try {
            if (withTimeoutOrNull(connectTimeoutMillis) { ready.await() } == null) throw RpcTimeoutException()
            call("initialize", buildJsonObject {})
            socket?.send("{\"method\":\"initialized\",\"params\":{}}")
            // Negotiate before subscribing so an older server cannot replay large outputs
            // when the phone explicitly requested reduced downloads.
            if (!loadCommandOutput) {
                try { setCommandOutput(false) }
                catch (e: CommandOutputUnsupportedException) {
                    if (!allowLegacyCommandOutput) { close(); throw e }
                }
            }
            val snapshot = call("bridge/subscribe", buildJsonObject {
                put("epoch", epoch); put("sequence", sequence); put("loadCommandOutput", loadCommandOutput)
            })
            val cursor = subscriptionCursor(epoch, sequence, snapshot)
            epoch = cursor.first; sequence = cursor.second
            synchronized(this) {
                if (socket !== attempt) throw IOException("Connection lost")
                status.value = "Connected"
            }
            return snapshot
        } catch (e: Exception) {
            // Only this attempt owns cleanup. A delayed old callback must not
            // change the state of a replacement connection.
            abortSocket(attempt, if (e is CancellationException) "Offline" else "Connection lost", e is SessionExpiredException)
            throw e
        }
    }
    suspend fun setCommandOutput(enabled: Boolean) {
        val response = try { call("bridge/commandOutput", buildJsonObject { put("loadCommandOutput", enabled) }) }
        catch (e: RpcException) { if (e.code == -32601) throw CommandOutputUnsupportedException() else throw e }
        if (response["loadCommandOutput"]?.jsonPrimitive?.booleanOrNull != enabled) throw CommandOutputUnsupportedException()
    }
    suspend fun call(method: String, params: JsonObject = buildJsonObject {}): JsonObject {
        val id = ids.incrementAndGet(); val result = CompletableDeferred<JsonObject>(); pending[id] = result
        val activeSocket = socket
        try {
            val message = buildJsonObject { put("id", id); put("method", method); put("params", params) }
            if (activeSocket?.send(message.toString()) != true) throw IOException("Not connected")
            // An internal deadline is a recoverable IO failure, not cancellation
            // of the caller's reconnect, notification or queue coroutine.
            return withTimeoutOrNull(requestTimeoutMillis) { result.await() } ?: run {
                abortSocket(activeSocket, "Connection lost")
                throw RpcTimeoutException()
            }
        } finally { pending.remove(id) }
    }
    private fun fail(message: String, expired: Boolean = false) {
        status.value = if (expired) "Session expired" else message
        opened?.completeExceptionally(if (expired) SessionExpiredException() else IOException(message))
        pending.values.forEach { it.completeExceptionally(IOException("Connection lost; check chat history before resending")) }; pending.clear()
    }
    @Synchronized private fun abortSocket(expected: WebSocket?, message: String, expired: Boolean = false) {
        if (socket !== expected) return
        socket = null
        expected?.cancel()
        fail(message, expired)
    }
    @Synchronized fun close() {
        val previous = socket; socket = null
        previous?.close(1000, "Client paused")
        fail("Offline")
    }
}

/** Keep cancellation attached until the response body has been parsed and closed. */
private suspend fun <T> Call.awaitParsed(parse: (Response) -> T): T = suspendCancellableCoroutine { continuation ->
    continuation.invokeOnCancellation { cancel() }
    enqueue(object : Callback {
        override fun onFailure(call: Call, e: IOException) { continuation.resumeWith(Result.failure(e)) }
        override fun onResponse(call: Call, response: Response) {
            continuation.resumeWith(runCatching { response.use(parse) })
        }
    })
}
