package dev.nulltogeek.codexremote.web

import android.app.DownloadManager
import android.content.Context
import android.net.Uri
import android.os.ParcelFileDescriptor
import java.io.InputStream

internal data class TransferProgress(val status: Int, val bytes: Long)

internal interface UpdateDownloads {
    fun enqueue(url: String, version: String): Long
    fun progress(id: Long): TransferProgress?
    fun open(id: Long): InputStream
    fun remove(id: Long)
}

internal class SystemUpdateDownloads(context: Context) : UpdateDownloads {
    private val manager = context.getSystemService(DownloadManager::class.java)

    override fun enqueue(url: String, version: String): Long =
        manager.enqueue(DownloadManager.Request(Uri.parse(url))
            .setTitle("Codex $version")
            .setDescription("Downloading app update")
            .setMimeType("application/vnd.android.package-archive")
            .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE))

    override fun progress(id: Long): TransferProgress? =
        manager.query(DownloadManager.Query().setFilterById(id))?.use { cursor ->
            if (!cursor.moveToFirst()) return@use null
            TransferProgress(cursor.getInt(cursor.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS)),
                cursor.getLong(cursor.getColumnIndexOrThrow(DownloadManager.COLUMN_BYTES_DOWNLOADED_SO_FAR)))
        }

    override fun open(id: Long): InputStream = ParcelFileDescriptor.AutoCloseInputStream(manager.openDownloadedFile(id))
    override fun remove(id: Long) { manager.remove(id) }
}
