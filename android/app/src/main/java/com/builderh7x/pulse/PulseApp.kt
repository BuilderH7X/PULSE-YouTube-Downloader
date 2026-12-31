package com.builderh7x.pulse

import android.app.Application
import android.util.Log
import com.yausername.ffmpeg.FFmpeg
import com.yausername.youtubedl_android.YoutubeDL
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

class PulseApp : Application() {
    private val appScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    /** Completes with null on success or an error message if engine init failed. */
    val engineReady = CompletableDeferred<String?>()

    override fun onCreate() {
        super.onCreate()
        appScope.launch {
            try {
                YoutubeDL.getInstance().init(this@PulseApp)
                FFmpeg.getInstance().init(this@PulseApp)
                engineReady.complete(null)
            } catch (e: Throwable) {
                Log.e("PULSE", "Engine init failed", e)
                engineReady.complete(e.message ?: "Failed to initialize download engine")
                return@launch
            }
            // Best-effort non-blocking yt-dlp update so extraction keeps working
            try {
                YoutubeDL.getInstance().updateYoutubeDL(this@PulseApp, YoutubeDL.UpdateChannel.STABLE)
            } catch (e: Throwable) {
                Log.w("PULSE", "yt-dlp update skipped: ${e.message}")
            }
        }
    }
}
