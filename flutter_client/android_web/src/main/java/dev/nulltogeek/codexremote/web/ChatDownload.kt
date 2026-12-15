package dev.nulltogeek.codexremote.web

import java.io.InputStream
import java.io.OutputStream
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive

internal const val MAX_CHAT_DOWNLOAD_BYTES = 10L * 1024 * 1024 * 1024

internal suspend fun copyChatDownload(input: InputStream, output: OutputStream, size: Long) {
    require(size in 0..MAX_CHAT_DOWNLOAD_BYTES) { "Chat downloads support files up to 10 GB." }
    val buffer = ByteArray(64 * 1024)
    var written = 0L
    while (true) {
        currentCoroutineContext().ensureActive()
        val count = input.read(buffer)
        if (count < 0) break
        check(written + count <= size) { "File size changed during download." }
        output.write(buffer, 0, count)
        written += count
    }
    check(written == size) { "Download interrupted. Please try again." }
}
