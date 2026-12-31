package com.builderh7x.pulse

import android.Manifest
import android.annotation.SuppressLint
import android.app.DownloadManager
import android.content.ClipData
import android.content.ClipboardManager
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.provider.MediaStore
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.OnBackPressedCallback
import androidx.appcompat.app.AppCompatActivity
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.webkit.WebViewAssetLoader
import com.yausername.youtubedl_android.YoutubeDL
import com.yausername.youtubedl_android.YoutubeDLRequest
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.Locale
import java.util.UUID
import java.util.concurrent.atomic.AtomicBoolean
import java.util.regex.Pattern

class MainActivity : AppCompatActivity() {

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private lateinit var webView: WebView
    private val prefs by lazy { getSharedPreferences("pulse_settings", Context.MODE_PRIVATE) }
    private val historyFile by lazy { File(filesDir, "history.json") }
    private val historyLock = Any()

    @Volatile private var uiReady = false
    @Volatile private var pendingSharedUrl: String? = null
    @Volatile private var activeJobId: String? = null
    private val cancelledFlag = AtomicBoolean(false)

    private val urlPattern = Pattern.compile("""https?://\S+""", Pattern.CASE_INSENSITIVE)
    private val speedPattern = Pattern.compile("""at\s+([\d.]+\s*\S+/s)""")
    private val sizePattern = Pattern.compile("""of\s+~?\s*([\d.]+\s*[KMGTP]?i?B)""")
    private val downloadedPattern = Pattern.compile("""([\d.]+)%\s+of\s+~?\s*([\d.]+)\s*([KMGTP]?i?B)""")

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        window.statusBarColor = Color.parseColor("#05060C")
        window.navigationBarColor = Color.parseColor("#05060C")

        val assetLoader = WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()

        webView = WebView(this).apply {
            setBackgroundColor(Color.parseColor("#05060C"))
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.mediaPlaybackRequiresUserGesture = false
            settings.allowFileAccess = false
            settings.allowContentAccess = true
            settings.setSupportZoom(false)
            settings.builtInZoomControls = false
            settings.displayZoomControls = false
            webViewClient = object : WebViewClient() {
                override fun shouldInterceptRequest(
                    view: WebView,
                    request: WebResourceRequest
                ): WebResourceResponse? = assetLoader.shouldInterceptRequest(request.url)

                override fun shouldOverrideUrlLoading(
                    view: WebView,
                    request: WebResourceRequest
                ): Boolean {
                    val url = request.url.toString()
                    return !url.startsWith("https://appassets.androidplatform.net/")
                }
            }
            addJavascriptInterface(PulseBridge(), "PulseAndroid")
        }

        setContentView(webView)

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (webView.canGoBack()) {
                    webView.goBack()
                } else {
                    isEnabled = false
                    onBackPressedDispatcher.onBackPressed()
                }
            }
        })

        handleShareIntent(intent)
        webView.loadUrl("https://appassets.androidplatform.net/assets/ui/index.html")
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleShareIntent(intent)
    }

    override fun onDestroy() {
        activeJobId?.let { id ->
            runCatching { YoutubeDL.getInstance().destroyProcessById(id) }
        }
        scope.cancel()
        webView.destroy()
        super.onDestroy()
    }

    private fun handleShareIntent(intent: Intent?) {
        if (intent == null) return
        if (intent.action == Intent.ACTION_SEND && intent.type?.startsWith("text/") == true) {
            val sharedText = intent.getStringExtra(Intent.EXTRA_TEXT) ?: return
            val m = urlPattern.matcher(sharedText)
            if (m.find()) {
                val url = m.group().trimEnd('.', ',', ')', ']')
                if (uiReady) {
                    sendToJs(JSONObject().put("type", "shared_url").put("url", url))
                } else {
                    pendingSharedUrl = url
                }
            }
        }
    }

    private fun sendToJs(obj: JSONObject) {
        val quoted = JSONObject.quote(obj.toString())
        runOnUiThread {
            if (!isDestroyed) {
                webView.evaluateJavascript("window.__pulseNative && window.__pulseNative($quoted)", null)
            }
        }
    }

    private fun sendResponse(id: Any?, data: JSONObject) {
        val obj = JSONObject()
            .put("type", "response")
            .put("id", id)
            .put("ok", true)
            .put("data", data)
        sendToJs(obj)
    }

    private fun sendError(id: Any?, message: String) {
        val obj = JSONObject()
            .put("type", "response")
            .put("id", id)
            .put("ok", false)
            .put("error", message)
        sendToJs(obj)
    }

    private fun sendEvent(payload: JSONObject) {
        sendToJs(JSONObject().put("type", "event").put("payload", payload))
    }

    private fun setKeepScreenOn(on: Boolean) {
        runOnUiThread {
            if (on) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        }
    }

    private fun ensureLegacyStoragePermission() {
        if (Build.VERSION.SDK_INT <= Build.VERSION_CODES.P) {
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.WRITE_EXTERNAL_STORAGE)
                != PackageManager.PERMISSION_GRANTED
            ) {
                ActivityCompat.requestPermissions(
                    this,
                    arrayOf(Manifest.permission.WRITE_EXTERNAL_STORAGE),
                    1001
                )
            }
        }
    }

    private suspend fun awaitEngine(): String? {
        return (application as PulseApp).engineReady.await()
    }

    inner class PulseBridge {
        @JavascriptInterface
        fun postMessage(rawJson: String) {
            val req = runCatching { JSONObject(rawJson) }.getOrNull() ?: return
            val cmd = req.optString("cmd")
            val id: Any? = if (req.has("id")) req.opt("id") else null

            when (cmd) {
                "ui_ready" -> {
                    uiReady = true
                    val pending = pendingSharedUrl
                    pendingSharedUrl = null
                    if (pending != null) {
                        sendToJs(JSONObject().put("type", "shared_url").put("url", pending))
                    }
                    ensureLegacyStoragePermission()
                }
                "win_minimize", "win_toggle_maximize", "win_close", "win_drag" -> Unit
                "settings_fast" -> sendResponse(id, getSettings())
                "settings_set" -> {
                    val updates = req.optJSONObject("updates") ?: JSONObject()
                    if (updates.has("sound_enabled")) {
                        prefs.edit().putBoolean("sound_enabled", updates.optBoolean("sound_enabled", true)).apply()
                    }
                    if (updates.has("music_enabled")) {
                        prefs.edit().putBoolean("music_enabled", updates.optBoolean("music_enabled", true)).apply()
                    }
                    if (updates.has("music_volume")) {
                        val v = updates.optDouble("music_volume", 0.38).coerceIn(0.0, 1.0).toFloat()
                        prefs.edit().putFloat("music_volume", v).apply()
                    }
                    sendResponse(id, getSettings())
                }
                "history_fast" -> sendResponse(id, JSONObject().put("items", loadHistory()))
                "history_remove" -> {
                    val itemId = req.optString("item_id")
                    sendResponse(id, JSONObject().put("items", removeHistoryItem(itemId)))
                }
                "history_clear" -> {
                    saveHistory(JSONArray())
                    sendResponse(id, JSONObject().put("items", JSONArray()))
                }
                "read_clipboard" -> {
                    runOnUiThread {
                        val text = runCatching {
                            val cm = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                            cm.primaryClip?.getItemAt(0)?.coerceToText(this@MainActivity)?.toString() ?: ""
                        }.getOrDefault("")
                        sendResponse(id, JSONObject().put("text", text))
                    }
                }
                "pick_folder" -> sendResponse(id, JSONObject().put("chosen", JSONObject.NULL))
                "open_folder" -> {
                    runCatching {
                        val i = Intent(DownloadManager.ACTION_VIEW_DOWNLOADS).apply {
                            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                        }
                        startActivity(i)
                    }
                    sendResponse(id, JSONObject().put("ok", true))
                }
                "open_file", "reveal_file" -> {
                    val path = req.optString("path")
                    val ok = openContentUri(path)
                    sendResponse(id, JSONObject().put("ok", ok))
                }
                "info" -> {
                    val url = req.optString("url")
                    scope.launch(Dispatchers.IO) { fetchInfo(id, url) }
                }
                "download" -> {
                    val url = req.optString("url")
                    val format = req.optString("format", "mp4_1080p")
                    val meta = req.optJSONObject("meta") ?: JSONObject()
                    startDownload(id, url, format, meta)
                }
                "cancel" -> {
                    cancelledFlag.set(true)
                    activeJobId?.let { jid ->
                        scope.launch(Dispatchers.IO) {
                            runCatching { YoutubeDL.getInstance().destroyProcessById(jid) }
                        }
                    }
                    sendResponse(id, JSONObject().put("ok", activeJobId != null))
                }
            }
        }
    }

    private fun getSettings(): JSONObject {
        return JSONObject()
            .put("download_dir", "Download/PULSE")
            .put("sound_enabled", prefs.getBoolean("sound_enabled", true))
            .put("music_enabled", prefs.getBoolean("music_enabled", true))
            .put("music_volume", prefs.getFloat("music_volume", 0.38f).toDouble())
            .put("embed_metadata", true)
    }

    private fun loadHistory(): JSONArray = synchronized(historyLock) {
        return runCatching {
            if (historyFile.exists()) JSONArray(historyFile.readText(Charsets.UTF_8)) else JSONArray()
        }.getOrDefault(JSONArray())
    }

    private fun saveHistory(arr: JSONArray) = synchronized(historyLock) {
        runCatching { historyFile.writeText(arr.toString(), Charsets.UTF_8) }
    }

    private fun addHistoryItem(entry: JSONObject) = synchronized(historyLock) {
        val old = loadHistory()
        val next = JSONArray()
        next.put(entry)
        val limit = minOf(old.length(), 59)
        for (i in 0 until limit) next.put(old.get(i))
        saveHistory(next)
    }

    private fun removeHistoryItem(itemId: String): JSONArray = synchronized(historyLock) {
        val old = loadHistory()
        val next = JSONArray()
        for (i in 0 until old.length()) {
            val o = old.optJSONObject(i) ?: continue
            if (o.optString("id") != itemId) next.put(o)
        }
        saveHistory(next)
        return next
    }

    private fun openContentUri(uriStr: String): Boolean {
        if (uriStr.isBlank()) return false
        return runCatching {
            val uri = Uri.parse(uriStr)
            val mime = contentResolver.getType(uri)
                ?: if (uriStr.lowercase(Locale.US).endsWith(".mp3")) "audio/mpeg" else "video/mp4"
            val intent = Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(uri, mime)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            startActivity(intent)
            true
        }.getOrDefault(false)
    }

    private suspend fun fetchInfo(reqId: Any?, rawUrl: String) {
        val initErr = awaitEngine()
        if (initErr != null) {
            sendError(reqId, "Engine error: $initErr")
            return
        }
        try {
            val info = YoutubeDL.getInstance().getInfo(rawUrl)
            val duration = info.duration.toLong()
            val formats = info.formats.orEmpty()

            var maxSourceH = 0
            var bestVideoH = 0
            var bestVideoSize = 0L
            var bestAudioSize = 0L
            var bestAudioAbr = 0.0

            for (f in formats) {
                val hasVideo = !f.vcodec.isNullOrBlank() && f.vcodec != "none"
                val hasAudio = !f.acodec.isNullOrBlank() && f.acodec != "none"
                val sz = if (f.fileSize > 0L) f.fileSize else f.fileSizeApproximate
                if (hasVideo) {
                    val h = f.height
                    if (h > maxSourceH) maxSourceH = h
                    if (h in 1..1080) {
                        val isMp4 = f.ext == "mp4"
                        if (h > bestVideoH || (h == bestVideoH && isMp4 && sz > 0L)) {
                            bestVideoH = h
                            if (sz > 0L) bestVideoSize = sz
                            else if (duration > 0 && f.tbr > 0) {
                                bestVideoSize = (duration * (f.tbr * 1000.0 / 8.0)).toLong()
                            }
                        }
                    }
                } else if (hasAudio) {
                    val abr = if (f.abr > 0) f.abr.toDouble() else f.tbr.toDouble()
                    if (abr >= bestAudioAbr) {
                        bestAudioAbr = abr
                        if (sz > 0L) bestAudioSize = sz
                        else if (duration > 0 && abr > 0) {
                            bestAudioSize = (duration * (abr * 1000.0 / 8.0)).toLong()
                        }
                    }
                }
            }

            val effH = if (maxSourceH > 0) minOf(maxSourceH, 1080) else bestVideoH
            val videoEst = bestVideoSize + bestAudioSize
            val mp3Est = if (duration > 0) duration * 40_000L else 0L
            val thumb = info.thumbnail ?: ""
            val viewCount = info.viewCount?.toLongOrNull()

            val data = JSONObject()
                .put("id", info.id ?: "")
                .put("url", info.webpageUrl ?: rawUrl)
                .put("title", info.title ?: "Untitled Video")
                .put("channel", info.uploader ?: info.extractor ?: "YouTube Creator")
                .put("duration", duration)
                .put("duration_text", formatDuration(duration))
                .put("views", viewCount ?: JSONObject.NULL)
                .put("views_text", formatViews(viewCount))
                .put("upload_date_text", formatUploadDate(info.uploadDate))
                .put("thumbnail", thumb)
                .put("thumbnail_proxy", thumb)
                .put("is_live", false)
                .put("max_resolution", effH)
                .put("resolution_label", if (effH > 0) "${effH}p" else "HD")
                .put("video_size_est", formatBytes(videoEst))
                .put("mp3_size_est", formatBytes(mp3Est))
                .put("has_1080p", effH >= 1080)

            sendResponse(reqId, data)
        } catch (e: Throwable) {
            sendError(reqId, friendlyError(e))
        }
    }

    private fun startDownload(reqId: Any?, rawUrl: String, fmt: String, meta: JSONObject) {
        if (activeJobId != null) {
            sendError(reqId, "A download is already in progress.")
            return
        }
        val jobId = UUID.randomUUID().toString().replace("-", "").take(10)
        activeJobId = jobId
        cancelledFlag.set(false)
        setKeepScreenOn(true)

        sendResponse(reqId, JSONObject().put("ok", true).put("job_id", jobId))

        val title = meta.optString("title", "YouTube Media")
        val thumb = meta.optString("thumbnail", "")
        val channel = meta.optString("channel", "")
        val durationText = meta.optString("duration_text", "")
        val maxRes = meta.optInt("max_resolution", 0)
        val isMp3 = fmt == "mp3"
        val suffix = when {
            isMp3 -> "MP3"
            maxRes in 1..1079 -> "${maxRes}p"
            else -> "1080p"
        }
        val formatLabel = if (isMp3) "MP3 320k" else "$suffix MP4"

        sendEvent(
            JSONObject()
                .put("type", "preparing")
                .put("job_id", jobId)
                .put("format", fmt)
                .put("percent", 0.0)
                .put("speed_bytes", 0)
                .put("speed_text", "—")
                .put("eta_text", "Starting...")
                .put("downloaded_text", "0 B")
                .put("total_text", "—")
                .put("stage", "Connecting to YouTube...")
                .put("title", title)
        )

        scope.launch(Dispatchers.IO) {
            val tmpDir = File(cacheDir, "dl/$jobId").apply { mkdirs() }
            try {
                val initErr = awaitEngine()
                if (initErr != null) throw RuntimeException("Engine error: $initErr")

                val request = YoutubeDLRequest(rawUrl).apply {
                    addOption("--no-playlist")
                    addOption("--embed-metadata")
                    addOption("--newline")
                    addOption("-o", "${tmpDir.absolutePath}/%(title).150B [$suffix].%(ext)s")
                    if (isMp3) {
                        addOption("-f", "bestaudio/best")
                        addOption("-x")
                        addOption("--audio-format", "mp3")
                        addOption("--audio-quality", "320K")
                    } else {
                        addOption(
                            "-f",
                            "bestvideo[height<=1080][vcodec^=avc1][ext=mp4]+bestaudio[ext=m4a]/" +
                                "bestvideo[height<=1080][ext=mp4]+bestaudio[ext=m4a]/" +
                                "bestvideo[height<=1080]+bestaudio/" +
                                "best[height<=1080]/best"
                        )
                        addOption("--merge-output-format", "mp4")
                        addOption("--postprocessor-args", "Merger:-movflags +faststart")
                    }
                }

                var streamCount = 0
                var lastEmit = 0L

                YoutubeDL.getInstance().execute(request, jobId) { progress, etaInSeconds, line ->
                    if (cancelledFlag.get()) return@execute

                    if (line.contains("[download] Destination:")) {
                        streamCount++
                    }
                    if (line.contains("[ExtractAudio]") || line.contains("[Merger]") || line.contains("[Metadata]")) {
                        val (stage, pct) = when {
                            line.contains("[ExtractAudio]") -> "Encoding 320 kbps MP3..." to 91.0
                            line.contains("[Merger]") -> "Muxing $suffix MP4 with FFmpeg..." to 96.5
                            else -> "Embedding media metadata..." to 98.5
                        }
                        sendEvent(
                            JSONObject()
                                .put("type", "converting")
                                .put("job_id", jobId)
                                .put("format", fmt)
                                .put("percent", pct)
                                .put("speed_bytes", 0)
                                .put("speed_text", "FFmpeg")
                                .put("eta_text", "Finishing")
                                .put("downloaded_text", "Processing")
                                .put("total_text", "—")
                                .put("stage", stage)
                                .put("title", title)
                        )
                        return@execute
                    }

                    val now = System.currentTimeMillis()
                    if (now - lastEmit < 100L) return@execute
                    if (progress < 0f && !line.contains("[download]")) return@execute
                    lastEmit = now

                    val rawPct = progress.toDouble().coerceIn(0.0, 100.0)
                    val (displayPct, stage) = if (isMp3) {
                        (rawPct * 0.85).coerceAtMost(85.0) to "Downloading master audio..."
                    } else if (streamCount <= 1) {
                        (rawPct * 0.78).coerceAtMost(78.0) to "Downloading $suffix video..."
                    } else {
                        (78.0 + rawPct * 0.17).coerceAtMost(95.0) to "Downloading HD audio..."
                    }

                    val speedMatch = speedPattern.matcher(line)
                    val speedText = if (speedMatch.find()) speedMatch.group(1) else "—"
                    val speedBytes = parseSpeedBytes(speedText)

                    val dlMatch = downloadedPattern.matcher(line)
                    val (dlText, totalText) = if (dlMatch.find()) {
                        val pctVal = dlMatch.group(1)?.toDoubleOrNull() ?: rawPct
                        val totVal = dlMatch.group(2)?.toDoubleOrNull() ?: 0.0
                        val unit = dlMatch.group(3) ?: "MB"
                        val dlVal = totVal * (pctVal / 100.0)
                        String.format(Locale.US, "%.1f %s", dlVal, unit) to
                            String.format(Locale.US, "%.1f %s", totVal, unit)
                    } else {
                        val sm = sizePattern.matcher(line)
                        val t = if (sm.find()) sm.group(1) else "—"
                        String.format(Locale.US, "%.0f%%", rawPct) to t
                    }

                    val etaText = if (etaInSeconds >= 0) {
                        if (etaInSeconds < 60) "${etaInSeconds}s"
                        else "${etaInSeconds / 60}m ${String.format(Locale.US, "%02d", etaInSeconds % 60)}s"
                    } else "—"

                    sendEvent(
                        JSONObject()
                            .put("type", "downloading")
                            .put("job_id", jobId)
                            .put("format", fmt)
                            .put("percent", Math.round(displayPct * 10.0) / 10.0)
                            .put("speed_bytes", speedBytes)
                            .put("speed_text", speedText)
                            .put("eta_text", etaText)
                            .put("downloaded_text", dlText)
                            .put("total_text", totalText)
                            .put("stage", stage)
                            .put("title", title)
                    )
                }

                if (cancelledFlag.get()) {
                    sendEvent(
                        JSONObject()
                            .put("type", "cancelled")
                            .put("job_id", jobId)
                            .put("format", fmt)
                            .put("message", "Download cancelled.")
                    )
                    return@launch
                }

                val expectedExt = if (isMp3) "mp3" else "mp4"
                val outFile = tmpDir.listFiles()
                    ?.filter { it.isFile && it.extension.equals(expectedExt, ignoreCase = true) }
                    ?.maxByOrNull { it.lastModified() }
                    ?: tmpDir.listFiles()?.filter { it.isFile }?.maxByOrNull { it.lastModified() }
                    ?: throw RuntimeException("Output file was not created.")

                val mime = if (isMp3) "audio/mpeg" else "video/mp4"
                val savedUri = saveToPublicDownloads(outFile, mime)
                val sizeText = formatBytes(outFile.length())

                val entry = JSONObject()
                    .put("id", jobId)
                    .put("url", rawUrl)
                    .put("title", title.ifBlank { outFile.name })
                    .put("channel", channel)
                    .put("duration_text", durationText)
                    .put("thumbnail_proxy", thumb)
                    .put("format", fmt)
                    .put("format_label", formatLabel)
                    .put("file_name", outFile.name)
                    .put("file_path", savedUri.toString())
                    .put("file_size", outFile.length())
                    .put("file_size_text", sizeText)
                    .put("timestamp", System.currentTimeMillis() / 1000.0)
                    .put("exists", true)

                addHistoryItem(entry)

                sendEvent(
                    JSONObject()
                        .put("type", "complete")
                        .put("job_id", jobId)
                        .put("format", fmt)
                        .put("percent", 100.0)
                        .put("title", entry.getString("title"))
                        .put("file_name", outFile.name)
                        .put("file_path", savedUri.toString())
                        .put("file_size_text", sizeText)
                        .put("format_label", formatLabel)
                        .put("entry", entry)
                )
            } catch (e: Throwable) {
                if (cancelledFlag.get()) {
                    sendEvent(
                        JSONObject()
                            .put("type", "cancelled")
                            .put("job_id", jobId)
                            .put("format", fmt)
                            .put("message", "Download cancelled.")
                    )
                } else {
                    sendEvent(
                        JSONObject()
                            .put("type", "error")
                            .put("job_id", jobId)
                            .put("format", fmt)
                            .put("message", friendlyError(e))
                    )
                }
            } finally {
                runCatching { tmpDir.deleteRecursively() }
                activeJobId = null
                setKeepScreenOn(false)
            }
        }
    }

    private fun saveToPublicDownloads(source: File, mime: String): Uri {
        val cleanName = source.name.replace(Regex("""[\\/:*?"<>|]"""), "_")
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val values = ContentValues().apply {
                put(MediaStore.Downloads.DISPLAY_NAME, cleanName)
                put(MediaStore.Downloads.MIME_TYPE, mime)
                put(MediaStore.Downloads.RELATIVE_PATH, "${Environment.DIRECTORY_DOWNLOADS}/PULSE")
                put(MediaStore.Downloads.IS_PENDING, 1)
            }
            val uri = contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
                ?: throw RuntimeException("Could not create file in Downloads/PULSE.")
            contentResolver.openOutputStream(uri)?.use { out ->
                source.inputStream().use { inp -> inp.copyTo(out) }
            } ?: throw RuntimeException("Could not write file to Downloads/PULSE.")
            val done = ContentValues().apply { put(MediaStore.Downloads.IS_PENDING, 0) }
            contentResolver.update(uri, done, null, null)
            return uri
        } else {
            @Suppress("DEPRECATION")
            val dir = File(
                Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS),
                "PULSE"
            ).apply { mkdirs() }
            val dest = File(dir, cleanName)
            source.copyTo(dest, overwrite = true)
            return Uri.fromFile(dest)
        }
    }

    private fun parseSpeedBytes(speedText: String): Double {
        val m = Pattern.compile("""([\d.]+)\s*([KMG]?i?B)/s""", Pattern.CASE_INSENSITIVE).matcher(speedText)
        if (!m.find()) return 0.0
        val v = m.group(1)?.toDoubleOrNull() ?: return 0.0
        return when ((m.group(2) ?: "").uppercase(Locale.US)) {
            "GIB", "GB" -> v * 1024 * 1024 * 1024
            "MIB", "MB" -> v * 1024 * 1024
            "KIB", "KB" -> v * 1024
            else -> v
        }
    }

    private fun formatBytes(bytes: Long): String {
        if (bytes <= 0L) return "—"
        val units = arrayOf("B", "KB", "MB", "GB")
        var v = bytes.toDouble()
        var idx = 0
        while (v >= 1024.0 && idx < units.lastIndex) {
            v /= 1024.0
            idx++
        }
        return if (idx == 0) "${bytes} B" else String.format(Locale.US, "%.1f %s", v, units[idx])
    }

    private fun formatDuration(seconds: Long): String {
        if (seconds <= 0L) return "LIVE"
        val h = seconds / 3600
        val m = (seconds % 3600) / 60
        val s = seconds % 60
        return if (h > 0) String.format(Locale.US, "%d:%02d:%02d", h, m, s)
        else String.format(Locale.US, "%d:%02d", m, s)
    }

    private fun formatViews(count: Long?): String {
        if (count == null) return "—"
        return when {
            count >= 1_000_000_000L -> String.format(Locale.US, "%.1fB views", count / 1e9)
            count >= 1_000_000L -> String.format(Locale.US, "%.1fM views", count / 1e6)
            count >= 1_000L -> String.format(Locale.US, "%.1fK views", count / 1e3)
            else -> "$count views"
        }
    }

    private fun formatUploadDate(raw: String?): String {
        if (raw == null || raw.length != 8) return ""
        val months = arrayOf("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")
        return runCatching {
            val y = raw.substring(0, 4)
            val mo = months[raw.substring(4, 6).toInt() - 1]
            val d = raw.substring(6, 8).toInt()
            "$mo $d, $y"
        }.getOrDefault("")
    }

    private fun friendlyError(e: Throwable): String {
        var msg = (e.message ?: "An unexpected error occurred.")
            .replace(Regex("""\x1b\[[0-9;]*m"""), "")
        val low = msg.lowercase(Locale.US)
        return when {
            "private video" in low -> "This video is private and cannot be downloaded."
            "video unavailable" in low -> "This video is unavailable or has been removed."
            "age-restricted" in low || "confirm your age" in low -> "This video is age-restricted and requires YouTube sign-in."
            "sign in to confirm" in low && "bot" in low -> "YouTube requested bot verification. Try again in a moment."
            "copyright" in low -> "This video is blocked due to copyright restrictions."
            "geo" in low || "not available in your country" in low -> "This video is region-locked in your country."
            "unsupported url" in low || "not a valid url" in low -> "That doesn't look like a valid YouTube link."
            "no space left" in low -> "Not enough storage space on your device."
            "timed out" in low || "network" in low || "unable to resolve host" in low -> "Network error while contacting YouTube. Check your connection."
            else -> msg.replace("ERROR: ", "").trim().take(220).ifBlank { "An unexpected error occurred." }
        }
    }
}
