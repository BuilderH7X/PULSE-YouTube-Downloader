/* ============================================================================
   PULSE — Frontend State Machine, SSE Streaming & Desktop Bridge
   ============================================================================ */

(function () {
  "use strict";

  const YT_REGEX = /^(https?:\/\/)?(www\.|m\.|music\.)?(youtube\.com\/(watch\?.*v=|shorts\/|embed\/|live\/)|youtu\.be\/)[\w\-]{6,}/i;
  const RING_CIRCUMFERENCE = 2 * Math.PI * 88; // 552.92

  // DOM Elements
  const body = document.body;
  const statusText = document.getElementById("status-text");
  const heroAccentWord = document.getElementById("hero-accent-word");

  const omnibarWrap = document.getElementById("omnibar-wrap");
  const urlForm = document.getElementById("url-form");
  const urlInput = document.getElementById("url-input");
  const clearBtn = document.getElementById("clear-btn");
  const pasteBtn = document.getElementById("paste-btn");
  const fetchBtn = document.getElementById("fetch-btn");
  const fetchLabel = fetchBtn.querySelector(".fetch-label");
  const fetchSpinner = fetchBtn.querySelector(".fetch-spinner");
  const errorBanner = document.getElementById("error-banner");
  const errorText = document.getElementById("error-text");

  const skeletonCard = document.getElementById("skeleton-card");
  const workspacePanel = document.getElementById("workspace-panel");
  const previewCard = document.getElementById("preview-card");
  const cardGlare = document.getElementById("card-glare");
  const videoThumb = document.getElementById("video-thumb");
  const videoDuration = document.getElementById("video-duration");
  const videoResBadge = document.getElementById("video-res-badge");
  const videoTitle = document.getElementById("video-title");
  const videoChannel = document.getElementById("video-channel");
  const videoViews = document.getElementById("video-views");
  const videoDate = document.getElementById("video-date");
  const videoDateSep = document.getElementById("video-date-sep");
  const resNote = document.getElementById("res-note");

  const formatVideoBtn = document.getElementById("format-video");
  const formatAudioBtn = document.getElementById("format-audio");
  const videoFormatDesc = document.getElementById("video-format-desc");
  const videoSizeEst = document.getElementById("video-size-est");
  const mp3SizeEst = document.getElementById("mp3-size-est");
  const downloadBtn = document.getElementById("download-btn");
  const downloadBtnText = document.getElementById("download-btn-text");

  const progressPanel = document.getElementById("progress-panel");
  const ringProgress = document.getElementById("ring-progress");
  const ringSpark = document.getElementById("ring-spark");
  const gradStop1 = document.getElementById("grad-stop-1");
  const gradStop2 = document.getElementById("grad-stop-2");
  const gradStop3 = document.getElementById("grad-stop-3");
  const corePercent = document.getElementById("core-percent");
  const coreFormatTag = document.getElementById("core-format-tag");
  const stageText = document.getElementById("stage-text");
  const progressTitle = document.getElementById("progress-title");
  const linearBarFill = document.getElementById("linear-bar-fill");
  const telSpeed = document.getElementById("tel-speed");
  const telData = document.getElementById("tel-data");
  const telEta = document.getElementById("tel-eta");
  const cancelBtn = document.getElementById("cancel-btn");

  const completePanel = document.getElementById("complete-panel");
  const completeFormatLabel = document.getElementById("complete-format-label");
  const completeTitle = document.getElementById("complete-title");
  const completeFile = document.getElementById("complete-file");
  const completeSize = document.getElementById("complete-size");
  const openFileBtn = document.getElementById("open-file-btn");
  const revealFileBtn = document.getElementById("reveal-file-btn");
  const newDownloadBtn = document.getElementById("new-download-btn");

  const folderPicker = document.getElementById("folder-picker");
  const folderPathEl = document.getElementById("folder-path");
  const openFolderBtn = document.getElementById("open-folder-btn");

  const bgMusic = document.getElementById("bg-music");
  const musicToggleBtn = document.getElementById("music-toggle-btn");
  const musicVolumeSlider = document.getElementById("music-volume");

  const soundToggleBtn = document.getElementById("sound-toggle-btn");
  const soundOnIcon = document.getElementById("sound-on-icon");
  const soundOffIcon = document.getElementById("sound-off-icon");

  const historyToggleBtn = document.getElementById("history-toggle-btn");
  const historyBadge = document.getElementById("history-badge");
  const historyDrawer = document.getElementById("history-drawer");
  const drawerBackdrop = document.getElementById("drawer-backdrop");
  const closeDrawerBtn = document.getElementById("close-drawer-btn");
  const clearHistoryBtn = document.getElementById("clear-history-btn");
  const drawerCount = document.getElementById("drawer-count");
  const historyList = document.getElementById("history-list");

  const winControls = document.getElementById("win-controls");
  const winMinBtn = document.getElementById("win-min-btn");
  const winMaxBtn = document.getElementById("win-max-btn");
  const winCloseBtn = document.getElementById("win-close-btn");

  const toastStack = document.getElementById("toast-stack");

  // Initialize VFX Engine
  const vfx = new window.PULSE_VFX.AmbientCanvas(document.getElementById("vfx-canvas"));
  const spectrum = new window.PULSE_VFX.SpectrumVisualizer(document.getElementById("spectrum-canvas"));
  new window.PULSE_VFX.TiltController(previewCard, cardGlare);
  const sfx = new window.PULSE_VFX.SoundEngine();

  // State
  let selectedFormat = "mp4_1080p"; // "mp4_1080p" | "mp3"
  let currentInfo = null;
  let lastSavedPath = "";
  let targetPercent = 0;
  let displayedPercent = 0;
  let isDownloading = false;
  let settings = { download_dir: "", sound_enabled: true };
  let historyItems = [];
  let eventSource = null;

  // Smooth eased percentage animation loop
  function animatePercentLoop() {
    if (isDownloading) {
      const diff = targetPercent - displayedPercent;
      displayedPercent += diff * 0.16;
      if (Math.abs(diff) < 0.05) displayedPercent = targetPercent;
      renderProgressVisuals(displayedPercent);
    }
    requestAnimationFrame(animatePercentLoop);
  }
  requestAnimationFrame(animatePercentLoop);

  function renderProgressVisuals(pct) {
    const clamped = Math.max(0, Math.min(100, pct));
    const offset = RING_CIRCUMFERENCE * (1 - clamped / 100);
    ringProgress.style.strokeDashoffset = offset.toFixed(2);
    linearBarFill.style.width = `${clamped.toFixed(1)}%`;

    // Position glowing tip spark on circle radius=88 center=(110,110)
    const angle = (clamped / 100) * Math.PI * 2;
    const sx = 110 + 88 * Math.cos(angle);
    const sy = 110 + 88 * Math.sin(angle);
    ringSpark.setAttribute("cx", sx.toFixed(2));
    ringSpark.setAttribute("cy", sy.toFixed(2));
    ringSpark.style.opacity = clamped > 0.3 ? "1" : "0";

    corePercent.innerHTML = `${Math.round(clamped)}<span class="pct-sym">%</span>`;
  }

  function applyTheme(theme) {
    body.setAttribute("data-theme", theme);
    vfx.setTheme(theme);
    if (theme === "audio") {
      gradStop1.setAttribute("stop-color", "#ff2e88");
      gradStop2.setAttribute("stop-color", "#ff9f1c");
      gradStop3.setAttribute("stop-color", "#a855f7");
      heroAccentWord.textContent = "320k MP3";
    } else if (theme === "complete") {
      gradStop1.setAttribute("stop-color", "#10f5a0");
      gradStop2.setAttribute("stop-color", "#00f0ff");
      gradStop3.setAttribute("stop-color", "#ffd166");
    } else {
      gradStop1.setAttribute("stop-color", "#00f0ff");
      gradStop2.setAttribute("stop-color", "#4f7cff");
      gradStop3.setAttribute("stop-color", "#8b5cf6");
      heroAccentWord.textContent = "Pure 1080p";
    }
  }

  function setAppState(state, statusLabel) {
    body.setAttribute("data-state", state);
    if (statusLabel) statusText.textContent = statusLabel;
    skeletonCard.classList.toggle("hidden", state !== "loading");
    workspacePanel.classList.toggle("hidden", state !== "ready");
    progressPanel.classList.toggle("hidden", state !== "downloading");
    completePanel.classList.toggle("hidden", state !== "complete");

    if (state === "downloading") {
      vfx.setMode("downloading");
      spectrum.setState(true, 0.3, selectedFormat === "mp3" ? "audio" : "video");
    } else if (state === "complete") {
      vfx.setMode("complete");
      spectrum.setState(false, 0, "complete");
    } else if (state === "loading") {
      vfx.setMode("loading");
      spectrum.setState(false, 0);
    } else {
      vfx.setMode("idle");
      spectrum.setState(false, 0);
    }
  }

  function showError(msg) {
    if (!msg) {
      errorBanner.classList.add("hidden");
      errorText.textContent = "";
      return;
    }
    errorText.textContent = msg;
    errorBanner.classList.remove("hidden");
    sfx.error();
  }

  function toast(msg, type = "info") {
    const el = document.createElement("div");
    el.className = `toast ${type}`;
    el.textContent = msg;
    toastStack.appendChild(el);
    setTimeout(() => {
      el.classList.add("leaving");
      setTimeout(() => el.remove(), 300);
    }, 3200);
  }

  function sparksFromEvent(e, count = 14) {
    if (!e || typeof e.clientX !== "number") return;
    vfx.triggerClickSparks(e.clientX, e.clientY, count);
  }

  // ---- Dual Transport Layer: Native C++ WebView2 / Android WebView IPC or HTTP/SSE fallback ----
  const isWin = !!(window.chrome && window.chrome.webview);
  const isAndroid = !!window.PulseAndroid;
  const isNative = isWin || isAndroid;
  let ipcSeq = 1;
  const ipcPending = new Map();

  function nativePost(obj) {
    if (isWin) window.chrome.webview.postMessage(obj);
    else window.PulseAndroid.postMessage(JSON.stringify(obj));
  }

  function ipcCall(cmd, payload = {}) {
    return new Promise((resolve, reject) => {
      const id = ipcSeq++;
      ipcPending.set(id, { resolve, reject });
      nativePost({ id, cmd, ...payload });
    });
  }

  function ipcFire(cmd, payload = {}) {
    nativePost({ cmd, ...payload });
  }

  function handleNativeMessage(msg) {
    if (!msg || typeof msg !== "object") return;
    if (msg.type === "event" && msg.payload) {
      handleDownloadEvent(msg.payload);
    } else if (msg.type === "shared_url" && msg.url) {
      urlInput.value = msg.url;
      updateUrlState();
      showError("");
      fetchVideoInfo(msg.url);
    } else if (msg.type === "response" && ipcPending.has(msg.id)) {
      const { resolve, reject } = ipcPending.get(msg.id);
      ipcPending.delete(msg.id);
      if (msg.ok) resolve(msg.data || {});
      else reject(new Error(msg.error || "Operation failed"));
    }
  }

  if (isWin) {
    window.chrome.webview.addEventListener("message", (ev) => handleNativeMessage(ev.data));
  }

  window.__pulseNative = (raw) => {
    try {
      handleNativeMessage(typeof raw === "string" ? JSON.parse(raw) : raw);
    } catch (_) {}
  };

  // ---- API Helpers ----
  async function apiGet(path) {
    if (isNative) {
      if (path === "/api/settings") return ipcCall("settings_fast");
      if (path === "/api/history") return ipcCall("history_fast");
      if (path === "/api/clipboard") return ipcCall("read_clipboard");
      throw new Error("Unsupported native GET: " + path);
    }
    const res = await fetch(path, { cache: "no-store" });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
    return data;
  }

  async function apiPost(path, bodyObj = {}) {
    if (isNative) {
      if (path === "/api/info") return ipcCall("info", { url: bodyObj.url });
      if (path === "/api/download") return ipcCall("download", bodyObj);
      if (path === "/api/cancel") return ipcCall("cancel");
      if (path === "/api/settings") return ipcCall("settings_set", { updates: bodyObj });
      if (path === "/api/pick-folder") return ipcCall("pick_folder", { initial_dir: settings.download_dir || "" });
      if (path === "/api/open-file") return ipcCall("open_file", { path: bodyObj.path || "" });
      if (path === "/api/reveal-file") return ipcCall("reveal_file", { path: bodyObj.path || "" });
      if (path === "/api/open-folder") return ipcCall("open_folder", { path: bodyObj.path || settings.download_dir || "" });
      if (path === "/api/history/remove") return ipcCall("history_remove", { item_id: bodyObj.id || "" });
      if (path === "/api/history/clear") return ipcCall("history_clear");
      throw new Error("Unsupported native POST: " + path);
    }
    const res = await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(bodyObj),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
    return data;
  }

  // ---- URL Validation ----
  function updateUrlState() {
    const val = urlInput.value.trim();
    clearBtn.classList.toggle("hidden", val.length === 0);
    omnibarWrap.classList.toggle("valid", YT_REGEX.test(val));
  }

  urlInput.addEventListener("input", () => {
    updateUrlState();
    showError("");
  });

  clearBtn.addEventListener("click", (e) => {
    sparksFromEvent(e, 8);
    sfx.click();
    urlInput.value = "";
    currentInfo = null;
    updateUrlState();
    showError("");
    applyTheme(selectedFormat === "mp3" ? "audio" : "video");
    setAppState("idle", "READY");
    urlInput.focus();
  });

  async function readClipboardText() {
    if (navigator.clipboard && navigator.clipboard.readText) {
      try {
        const txt = await navigator.clipboard.readText();
        if (txt) return txt.trim();
      } catch (_) {}
    }
    try {
      const data = await apiGet("/api/clipboard");
      return (data.text || "").trim();
    } catch (_) {
      return "";
    }
  }

  pasteBtn.addEventListener("click", async (e) => {
    sparksFromEvent(e, 10);
    sfx.click();
    const txt = await readClipboardText();
    if (!txt) {
      toast("Clipboard is empty", "info");
      return;
    }
    urlInput.value = txt;
    updateUrlState();
    showError("");
    if (YT_REGEX.test(txt)) {
      toast("YouTube link detected — analyzing!", "success");
      fetchVideoInfo(txt);
    } else {
      toast("Pasted clipboard text", "info");
    }
  });

  // ---- Fetch Video Info ----
  async function fetchVideoInfo(rawUrl) {
    const url = (rawUrl ?? urlInput.value).trim();
    if (!url) {
      showError("Paste a YouTube link first.");
      return;
    }
    if (!YT_REGEX.test(url)) {
      showError("Please enter a valid YouTube URL (watch, shorts, live, or youtu.be).");
      return;
    }

    showError("");
    fetchBtn.disabled = true;
    fetchLabel.classList.add("hidden");
    fetchSpinner.classList.remove("hidden");
    setAppState("loading", "ANALYZING");

    try {
      const info = await apiPost("/api/info", { url });
      currentInfo = info;
      populatePreview(info);
      applyTheme(selectedFormat === "mp3" ? "audio" : "video");
      setAppState("ready", "READY");
      sfx.fetched();
      vfx.triggerShockwave(window.innerWidth * 0.5, 210, 420);
    } catch (err) {
      setAppState("idle", "READY");
      showError(err.message || "Could not fetch video information.");
    } finally {
      fetchBtn.disabled = false;
      fetchLabel.classList.remove("hidden");
      fetchSpinner.classList.add("hidden");
    }
  }

  function populatePreview(info) {
    videoThumb.style.visibility = "visible";
    const fallbacks = info.id
      ? [
          `https://i.ytimg.com/vi/${encodeURIComponent(info.id)}/sddefault.jpg`,
          `https://i.ytimg.com/vi/${encodeURIComponent(info.id)}/hqdefault.jpg`,
          `https://i.ytimg.com/vi/${encodeURIComponent(info.id)}/mqdefault.jpg`,
          `https://i.ytimg.com/vi/${encodeURIComponent(info.id)}/0.jpg`,
        ]
      : [];
    let fbIdx = 0;
    videoThumb.onerror = () => {
      if (fbIdx < fallbacks.length) {
        videoThumb.src = fallbacks[fbIdx++];
      } else {
        videoThumb.style.visibility = "hidden";
      }
    };
    videoThumb.src = info.thumbnail_proxy || info.thumbnail || "";
    videoTitle.textContent = info.title || "Untitled Video";
    videoChannel.textContent = info.channel || "YouTube Creator";
    videoViews.textContent = info.views_text || "— views";
    videoDuration.textContent = info.duration_text || "0:00";

    if (info.upload_date_text) {
      videoDate.textContent = info.upload_date_text;
      videoDateSep.classList.remove("hidden");
      videoDate.classList.remove("hidden");
    } else {
      videoDateSep.classList.add("hidden");
      videoDate.classList.add("hidden");
    }

    videoResBadge.textContent = info.has_1080p ? "1080p HD" : `${info.resolution_label} MAX`;
    videoSizeEst.textContent = `Est. ${info.video_size_est || "—"}`;
    mp3SizeEst.textContent = `Est. ${info.mp3_size_est || "—"}`;

    if (info.is_live) {
      resNote.textContent = "Live stream detected — download may capture the current buffer.";
      resNote.classList.remove("hidden");
    } else if (!info.has_1080p && info.max_resolution > 0) {
      resNote.textContent = `Source maxes at ${info.max_resolution}p — highest available quality will be saved.`;
      resNote.classList.remove("hidden");
      videoFormatDesc.textContent = `${info.max_resolution}p MP4 • Best Audio`;
    } else {
      resNote.classList.add("hidden");
      videoFormatDesc.textContent = "Full HD H.264 • Best Audio";
    }

    updateCtaLabel();
  }

  urlForm.addEventListener("submit", (e) => {
    e.preventDefault();
    sfx.click();
    fetchVideoInfo();
  });

  // ---- Format Selection ----
  function selectFormat(fmt, e) {
    if (selectedFormat === fmt) return;
    selectedFormat = fmt;
    const isAudio = fmt === "mp3";
    formatVideoBtn.classList.toggle("active", !isAudio);
    formatAudioBtn.classList.toggle("active", isAudio);
    applyTheme(isAudio ? "audio" : "video");
    updateCtaLabel();
    sfx.switchFormat(isAudio);
    if (e) {
      sparksFromEvent(e, 16);
      vfx.triggerShockwave(e.clientX, e.clientY, 300);
    }
  }

  function updateCtaLabel() {
    if (selectedFormat === "mp3") {
      downloadBtnText.textContent = "Extract 320 kbps MP3";
    } else {
      const label = currentInfo && !currentInfo.has_1080p && currentInfo.max_resolution
        ? `${currentInfo.max_resolution}p`
        : "1080p";
      downloadBtnText.textContent = `Download ${label} MP4`;
    }
  }

  formatVideoBtn.addEventListener("click", (e) => selectFormat("mp4_1080p", e));
  formatAudioBtn.addEventListener("click", (e) => selectFormat("mp3", e));

  // ---- Download Flow ----
  downloadBtn.addEventListener("click", async (e) => {
    if (!currentInfo || isDownloading) return;
    sparksFromEvent(e, 24);
    vfx.triggerShockwave(e.clientX, e.clientY, 520);
    sfx.start();

    isDownloading = true;
    targetPercent = 0;
    displayedPercent = 0;
    renderProgressVisuals(0);

    coreFormatTag.textContent =
      selectedFormat === "mp3"
        ? "MP3 320K"
        : !currentInfo.has_1080p && currentInfo.max_resolution
          ? `${currentInfo.max_resolution}p MP4`
          : "1080p MP4";
    stageText.textContent = "Connecting to YouTube...";
    progressTitle.textContent = currentInfo.title;
    telSpeed.textContent = "—";
    telData.textContent = "0 B / —";
    telEta.textContent = "Starting...";

    setAppState("downloading", "DOWNLOADING");

    try {
      await apiPost("/api/download", {
        url: currentInfo.url,
        format: selectedFormat,
        meta: {
          title: currentInfo.title,
          thumbnail: currentInfo.thumbnail,
          channel: currentInfo.channel,
          duration_text: currentInfo.duration_text,
          max_resolution: currentInfo.max_resolution,
        },
      });
    } catch (err) {
      isDownloading = false;
      setAppState("ready", "READY");
      showError(err.message || "Failed to start download.");
    }
  });

  cancelBtn.addEventListener("click", async (e) => {
    sparksFromEvent(e, 10);
    sfx.click();
    cancelBtn.disabled = true;
    cancelBtn.textContent = "Cancelling...";
    try {
      await apiPost("/api/cancel");
    } catch (_) {}
  });

  // ---- SSE Event Stream (HTTP fallback only; native uses WebView2 IPC) ----
  function connectEvents() {
    if (isNative) return;
    if (eventSource) eventSource.close();
    eventSource = new EventSource("/api/events");
    eventSource.onmessage = (ev) => {
      try {
        const data = JSON.parse(ev.data);
        handleDownloadEvent(data);
      } catch (_) {}
    };
    eventSource.onerror = () => {
      // Browser auto-reconnects SSE
    };
  }

  function handleDownloadEvent(ev) {
    const type = ev.type;
    if (type === "preparing" || type === "downloading" || type === "converting") {
      if (!isDownloading) {
        isDownloading = true;
        selectedFormat = ev.format || selectedFormat;
        applyTheme(selectedFormat === "mp3" ? "audio" : "video");
        coreFormatTag.textContent =
          selectedFormat === "mp3"
            ? "MP3 320K"
            : currentInfo && !currentInfo.has_1080p && currentInfo.max_resolution
              ? `${currentInfo.max_resolution}p MP4`
              : "1080p MP4";
        setAppState("downloading", "DOWNLOADING");
      }
      targetPercent = Number(ev.percent || 0);
      stageText.textContent = ev.stage || "Downloading...";
      if (ev.title) progressTitle.textContent = ev.title;
      telSpeed.textContent = ev.speed_text || "—";
      telData.textContent =
        ev.total_text && ev.total_text !== "—"
          ? `${ev.downloaded_text} / ${ev.total_text}`
          : ev.downloaded_text || "—";
      telEta.textContent = ev.eta_text || "—";

      // Drive background warp & spectrum energy from real download speed (0..18 MB/s)
      const speedMB = (ev.speed_bytes || 0) / (1024 * 1024);
      const normEnergy = type === "converting" ? 0.65 : Math.min(1, 0.16 + speedMB / 14);
      vfx.setEnergy(normEnergy);
      spectrum.setState(true, normEnergy, selectedFormat === "mp3" ? "audio" : "video");
    } else if (type === "complete") {
      isDownloading = false;
      targetPercent = 100;
      displayedPercent = 100;
      renderProgressVisuals(100);
      cancelBtn.disabled = false;
      cancelBtn.textContent = "Cancel Download";

      lastSavedPath = ev.file_path || "";
      completeFormatLabel.textContent = `${ev.format_label || "MEDIA"} • READY`;
      completeTitle.textContent = ev.title || "Download Complete";
      completeFile.textContent = ev.file_name || "";
      completeSize.textContent = ev.file_size_text || "";

      applyTheme("complete");
      setAppState("complete", "COMPLETE");
      sfx.complete();
      vfx.triggerCelebration(window.innerWidth * 0.5, window.innerHeight * 0.44);
      toast("Saved successfully!", "success");

      if (ev.entry) {
        historyItems.unshift(ev.entry);
        renderHistory();
      } else {
        loadHistory();
      }
    } else if (type === "cancelled") {
      isDownloading = false;
      cancelBtn.disabled = false;
      cancelBtn.textContent = "Cancel Download";
      setAppState(currentInfo ? "ready" : "idle", "READY");
      toast("Download cancelled", "info");
    } else if (type === "error") {
      isDownloading = false;
      cancelBtn.disabled = false;
      cancelBtn.textContent = "Cancel Download";
      setAppState(currentInfo ? "ready" : "idle", "READY");
      showError(ev.message || "Download failed.");
      toast(ev.message || "Download failed", "error");
    }
  }

  // ---- Complete Actions ----
  openFileBtn.addEventListener("click", async (e) => {
    sparksFromEvent(e, 14);
    sfx.click();
    if (!lastSavedPath) return;
    await apiPost("/api/open-file", { path: lastSavedPath });
  });

  revealFileBtn.addEventListener("click", async (e) => {
    sparksFromEvent(e, 12);
    sfx.click();
    if (!lastSavedPath) return;
    await apiPost("/api/reveal-file", { path: lastSavedPath });
  });

  newDownloadBtn.addEventListener("click", (e) => {
    sparksFromEvent(e, 12);
    sfx.click();
    urlInput.value = "";
    currentInfo = null;
    updateUrlState();
    applyTheme(selectedFormat === "mp3" ? "audio" : "video");
    setAppState("idle", "READY");
    urlInput.focus();
  });

  // ---- Output Folder ----
  function displayFolderPath(p) {
    if (!p) return "Downloads\\PULSE";
    return p.length > 48 ? "…" + p.slice(-46) : p;
  }

  async function chooseFolder() {
    sfx.click();
    try {
      let res;
      if (window.pywebview && window.pywebview.api && window.pywebview.api.pick_folder) {
        res = await window.pywebview.api.pick_folder();
      } else {
        res = await apiPost("/api/pick-folder");
      }
      if (res && res.chosen) {
        settings = res.settings || { ...settings, download_dir: res.chosen };
        folderPathEl.textContent = displayFolderPath(settings.download_dir);
        folderPathEl.title = settings.download_dir;
        toast("Download folder updated", "success");
      }
    } catch (err) {
      toast("Could not change folder", "error");
    }
  }

  folderPicker.addEventListener("click", chooseFolder);
  folderPicker.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") chooseFolder();
  });

  openFolderBtn.addEventListener("click", async (e) => {
    sparksFromEvent(e, 8);
    sfx.click();
    await apiPost("/api/open-folder", { path: settings.download_dir });
  });

  // ---- Sound Toggle ----
  function updateSoundUI() {
    sfx.enabled = !!settings.sound_enabled;
    soundOnIcon.classList.toggle("hidden", !sfx.enabled);
    soundOffIcon.classList.toggle("hidden", sfx.enabled);
  }

  soundToggleBtn.addEventListener("click", async (e) => {
    sparksFromEvent(e, 8);
    settings.sound_enabled = !settings.sound_enabled;
    updateSoundUI();
    if (settings.sound_enabled) sfx.click();
    try {
      await apiPost("/api/settings", { sound_enabled: settings.sound_enabled });
    } catch (_) {}
  });

  // ---- History Drawer ----
  function openDrawer() {
    historyDrawer.classList.add("open");
    drawerBackdrop.classList.remove("hidden");
    historyDrawer.setAttribute("aria-hidden", "false");
    loadHistory();
  }

  function closeDrawer() {
    historyDrawer.classList.remove("open");
    drawerBackdrop.classList.add("hidden");
    historyDrawer.setAttribute("aria-hidden", "true");
  }

  historyToggleBtn.addEventListener("click", (e) => {
    sparksFromEvent(e, 8);
    sfx.click();
    if (historyDrawer.classList.contains("open")) closeDrawer();
    else openDrawer();
  });
  closeDrawerBtn.addEventListener("click", closeDrawer);
  drawerBackdrop.addEventListener("click", closeDrawer);

  clearHistoryBtn.addEventListener("click", async () => {
    sfx.click();
    const res = await apiPost("/api/history/clear");
    historyItems = res.items || [];
    renderHistory();
    toast("History cleared", "info");
  });

  function renderHistory() {
    const count = historyItems.length;
    drawerCount.textContent = `${count} ${count === 1 ? "item" : "items"}`;
    historyBadge.textContent = String(count);
    historyBadge.classList.toggle("hidden", count === 0);

    if (count === 0) {
      historyList.innerHTML = '<div class="history-empty">No downloads yet. Paste a YouTube link to begin.</div>';
      return;
    }

    historyList.innerHTML = "";
    for (const item of historyItems) {
      const card = document.createElement("div");
      card.className = "history-item";
      const fmtClass = item.format === "mp3" ? "mp3" : "mp4";
      const fmtText = item.format === "mp3" ? "MP3 320k" : "1080p MP4";
      const thumbSrc = item.thumbnail_proxy || "";

      card.innerHTML = `
        <img class="history-thumb" src="${thumbSrc}" alt="" loading="lazy" />
        <div class="history-info">
          <div class="history-title" title="${escapeHtml(item.title)}">${escapeHtml(item.title)}</div>
          <div class="history-meta">
            <span class="history-fmt ${fmtClass}">${fmtText}</span>
            <span>${escapeHtml(item.file_size_text || "")}</span>
            ${item.exists === false ? '<span style="color:#ff8a9e">• Moved</span>' : ""}
          </div>
          <div class="history-actions">
            <button type="button" class="mini-action open">Open</button>
            <button type="button" class="mini-action folder">Folder</button>
            <button type="button" class="mini-action delete">Remove</button>
          </div>
        </div>
      `;

      card.querySelector(".open").addEventListener("click", () => {
        sfx.click();
        apiPost("/api/open-file", { path: item.file_path });
      });
      card.querySelector(".folder").addEventListener("click", () => {
        sfx.click();
        apiPost("/api/reveal-file", { path: item.file_path });
      });
      card.querySelector(".delete").addEventListener("click", async () => {
        sfx.click();
        const res = await apiPost("/api/history/remove", { id: item.id });
        historyItems = res.items || [];
        renderHistory();
      });

      historyList.appendChild(card);
    }
  }

  function escapeHtml(str) {
    return String(str || "").replace(/[&<>"']/g, (ch) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    }[ch]));
  }

  // ---- Window Controls (Native C++ WebView2, Android, or pywebview) ----
  function bindWindowControls() {
    if (isWin) {
      winControls.classList.remove("hidden");
      winMinBtn.onclick = () => ipcFire("win_minimize");
      winMaxBtn.onclick = () => ipcFire("win_toggle_maximize");
      winCloseBtn.onclick = () => ipcFire("win_close");

      // Butter-smooth native Win32 dragging & double-click maximize on titlebar
      const titlebar = document.querySelector(".titlebar");
      if (titlebar) {
        titlebar.addEventListener("pointerdown", (e) => {
          if (e.button !== 0 || e.target.closest("button, input, .music-control")) return;
          ipcFire("win_drag");
        });
        titlebar.addEventListener("dblclick", (e) => {
          if (e.target.closest("button, input, .music-control")) return;
          ipcFire("win_toggle_maximize");
        });
      }
    } else if (isAndroid) {
      winControls.classList.add("hidden");
      body.classList.add("is-android");
    } else if (window.pywebview && window.pywebview.api) {
      winControls.classList.remove("hidden");
      winMinBtn.onclick = () => window.pywebview.api.minimize();
      winMaxBtn.onclick = () => window.pywebview.api.toggle_maximize();
      winCloseBtn.onclick = () => window.pywebview.api.close();
    } else {
      winControls.classList.add("hidden");
    }
  }

  window.addEventListener("pywebviewready", bindWindowControls);

  // Keyboard shortcuts
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && historyDrawer.classList.contains("open")) {
      closeDrawer();
    }
  });

  // ---- Looping Soundtrack ("One Last Time") ----
  let musicFadeRaf = null;

  function getTargetMusicVol() {
    const v = typeof settings.music_volume === "number" ? settings.music_volume : 0.38;
    return Math.max(0, Math.min(1, v));
  }

  function updateMusicUI(isPlaying) {
    if (!musicToggleBtn) return;
    musicToggleBtn.classList.toggle("playing", !!isPlaying);
    if (musicVolumeSlider) {
      musicVolumeSlider.value = String(Math.round(getTargetMusicVol() * 100));
    }
  }

  function fadeMusicTo(targetVol, durationMs = 1100) {
    if (!bgMusic) return;
    if (musicFadeRaf) cancelAnimationFrame(musicFadeRaf);
    const startVol = bgMusic.volume;
    const startTime = performance.now();
    function step(now) {
      const t = Math.min(1, (now - startTime) / durationMs);
      const eased = 1 - Math.pow(1 - t, 3);
      bgMusic.volume = Math.max(0, Math.min(1, startVol + (targetVol - startVol) * eased));
      if (t < 1) musicFadeRaf = requestAnimationFrame(step);
      else musicFadeRaf = null;
    }
    musicFadeRaf = requestAnimationFrame(step);
  }

  if (bgMusic) {
    bgMusic.addEventListener("error", () => {
      // Gracefully hide music pill if optional soundtrack.mp3 is not bundled
      const ctrl = document.getElementById("music-control");
      if (ctrl) ctrl.classList.add("hidden");
    });
  }

  function startSoundtrack() {
    if (!bgMusic) return;
    if (!bgMusic.getAttribute("src")) {
      bgMusic.setAttribute("src", "audio/soundtrack.mp3");
    }
    const enabled = settings.music_enabled !== false;
    if (!enabled) {
      bgMusic.pause();
      updateMusicUI(false);
      return;
    }
    bgMusic.loop = true;
    bgMusic.volume = 0;
    bgMusic.play().then(() => {
      updateMusicUI(true);
      fadeMusicTo(getTargetMusicVol(), 1200);
    }).catch(() => {
      updateMusicUI(false);
      // Browser fallback: start seamlessly on first interaction if autoplay was blocked
      const resumeOnce = () => {
        if (settings.music_enabled !== false) {
          bgMusic.volume = 0;
          bgMusic.play().then(() => {
            updateMusicUI(true);
            fadeMusicTo(getTargetMusicVol(), 900);
          }).catch(() => {});
        }
        window.removeEventListener("pointerdown", resumeOnce);
      };
      window.addEventListener("pointerdown", resumeOnce, { once: true });
    });
  }

  if (musicToggleBtn) {
    musicToggleBtn.addEventListener("click", async (e) => {
      sparksFromEvent(e, 10);
      sfx.click();
      const willPlay = settings.music_enabled === false || bgMusic.paused;
      settings.music_enabled = willPlay;
      if (willPlay) {
        bgMusic.volume = 0;
        bgMusic.play().then(() => {
          updateMusicUI(true);
          fadeMusicTo(getTargetMusicVol(), 550);
        }).catch(() => {});
      } else {
        fadeMusicTo(0, 260);
        setTimeout(() => {
          if (settings.music_enabled === false) bgMusic.pause();
        }, 280);
        updateMusicUI(false);
      }
      try {
        await apiPost("/api/settings", { music_enabled: willPlay });
      } catch (_) {}
    });
  }

  if (musicVolumeSlider) {
    musicVolumeSlider.addEventListener("input", () => {
      if (musicFadeRaf) cancelAnimationFrame(musicFadeRaf);
      const vol = Number(musicVolumeSlider.value) / 100;
      settings.music_volume = vol;
      if (bgMusic) bgMusic.volume = vol;
      if (vol > 0 && bgMusic && bgMusic.paused && settings.music_enabled !== false) {
        bgMusic.play().then(() => updateMusicUI(true)).catch(() => {});
      }
    });
    musicVolumeSlider.addEventListener("change", async () => {
      try {
        await apiPost("/api/settings", { music_volume: getTargetMusicVol() });
      } catch (_) {}
    });
  }

  // ---- Initial Load ----
  async function loadSettings() {
    try {
      settings = await apiGet("/api/settings");
      if (typeof settings.music_enabled !== "boolean") settings.music_enabled = true;
      if (typeof settings.music_volume !== "number") settings.music_volume = 0.38;
      folderPathEl.textContent = displayFolderPath(settings.download_dir);
      folderPathEl.title = settings.download_dir;
      updateSoundUI();
      startSoundtrack();
    } catch (_) {
      startSoundtrack();
    }
  }

  async function loadHistory() {
    try {
      const res = await apiGet("/api/history");
      historyItems = res.items || [];
      renderHistory();
    } catch (_) {}
  }

  bindWindowControls();
  loadSettings();
  loadHistory();
  connectEvents();
  updateUrlState();

  // Notify native C++ shell once first two rendered frames are complete (zero grey screen!)
  if (isNative) {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        ipcFire("ui_ready");
      });
    });
  }
})();
