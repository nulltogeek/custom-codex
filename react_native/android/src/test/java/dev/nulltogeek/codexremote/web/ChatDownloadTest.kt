package dev.nulltogeek.codexremote.web

import java.io.InputStream
import java.io.OutputStream
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test

class ChatDownloadTest {
    @Test fun countsTenGiBWithoutBufferingTheFile() {
        val size = 10L * 1024 * 1024 * 1024
        var remaining = size
        var written = 0L
        val input = object : InputStream() {
            override fun read(): Int = error("Expected a buffered read")
            override fun read(buffer: ByteArray, off: Int, len: Int): Int {
                if (remaining == 0L) return -1
                val count = minOf(len.toLong(), remaining).toInt()
                remaining -= count
                return count
            }
        }
        val output = object : OutputStream() {
            override fun write(b: Int) = error("Expected a buffered write")
            override fun write(b: ByteArray, off: Int, len: Int) { written += len }
        }
        runBlocking { copyChatDownload(input, output, size) }
        assertEquals(size, written)
        assertThrows(IllegalArgumentException::class.java) { runBlocking { copyChatDownload(input, output, size + 1) } }
        assertThrows(IllegalStateException::class.java) { runBlocking { copyChatDownload(input, output, 1) } }
        assertThrows(IllegalStateException::class.java) { runBlocking { copyChatDownload(byteArrayOf(1).inputStream(), output, 0) } }
    }
}
