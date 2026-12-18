import { VRMEngine } from "./vrm-engine.js";
import { TrackingEngine } from "./tracking-engine.js";

const $ = (id) => document.getElementById(id);

const PRESET_DEFAULTS = {
  luna: { pitch: 6.0, formant: 1.18, air: 2.4 },
  kawaii: { pitch: 8.5, formant: 1.24, air: 3.0 },
  oneesan: { pitch: 4.0, formant: 1.13, air: 1.8 },
  whisper: { pitch: 6.5, formant: 1.17, air: 3.6 },
  original: { pitch: 0.0, formant: 1.0, air: 0.0 },
};

class LunaStudioApp {
  constructor() {
    this.vrmEngine = new VRMEngine($("vrm-canvas"), {
      onStatus: (state, text) => this._setVRMStatus(state, text),
      onVRMLoaded: (info) => this._onVRMLoaded(info),
    });
    this.tracker = new TrackingEngine();

    this.backendOnline = false;
    this.uploadedVideoFile = null;
    this.uploadedVideoURL = null;
    this.convertedAudioBlob = null;
    this.convertedAudioURL = null;

    // Audio lip-sync & live voice changer state
    this.audioCtx = null;
    this.previewAnalyser = null;
    this.previewSourceMap = new WeakMap();
    this.activeAnalyser = null;

    // Live camera state
    this.liveStream = null;
    this.liveActive = false;
    this.liveAudioNodes = null;
    this.mediaRecorder = null;
    this.recordedChunks = [];
    this.recStartMs = 0;
    this.recTimerId = null;

    // Synced video playback tracking state
    this.videoTrackingActive = false;
    this.isRenderingVideo = false;

    this._bindUI();
    this._checkBackend();
    this._loadStarterVRM();
    this._startMainLoop();
  }

  _setVRMStatus(state, text) {
    const dot = $("vrm-status-dot");
    dot.className = `status-dot ${state}`;
    $("vrm-status-text").textContent = text;
  }

  _setTrackingStatus(state, text) {
    const dot = $("tracking-status-dot");
    dot.className = `status-dot ${state}`;
    $("tracking-status-text").textContent = text;
  }

  _onVRMLoaded(info) {
    $("vrm-model-name").textContent = info.name;
    const tag = info.isReferenceAvatar
      ? "2.5D Live Rig · Blink, Eye Gaze, Lip-Sync & Hair/Skirt Sway"
      : info.isCharakuruFormat
      ? `${info.version} · Charakuru Expressions (${info.expressionCount})`
      : `${info.version} · ${info.expressionCount} expressions detected`;
    $("vrm-model-meta").textContent = tag;
    this._syncAvatarModeButtons(info.isReferenceAvatar ? "reference" : "vrm");
  }

  _syncAvatarModeButtons(mode) {
    const btnRef = $("btn-mode-ref");
    const btnVrm = $("btn-mode-vrm");
    if (!btnRef || !btnVrm) return;
    btnRef.className = mode === "reference" ? "btn btn-primary btn-sm" : "btn btn-secondary btn-sm";
    btnVrm.className = mode === "vrm" ? "btn btn-primary btn-sm" : "btn btn-secondary btn-sm";
  }

  async _checkBackend() {
    const badge = $("backend-badge");
    try {
      const res = await fetch("/api/health");
      if (!res.ok) throw new Error("not ok");
      const data = await res.json();
      this.backendOnline = data.status === "ok";
      badge.textContent = "Praat Studio Engine Ready";
      badge.classList.remove("warn");
    } catch {
      this.backendOnline = false;
      badge.textContent = "Browser WebAudio Mode";
      badge.classList.add("warn");
    }
  }

  async _loadStarterVRM() {
    try {
      await this.vrmEngine.loadReferenceAvatar("./assets/luna_avatar_cutout.png", "Luna Reference Avatar");
    } catch (err) {
      console.error("Reference avatar load error:", err);
      await this._activate3DVRM();
    }
  }

  async _activate3DVRM() {
    if (this.vrmEngine.vrm) {
      this.vrmEngine.setAvatarMode("vrm");
      this._setVRMStatus("ready", `${this.vrmEngine.vrm.meta?.name || "3D VRM"} (VRM 1.0)`);
      this._syncAvatarModeButtons("vrm");
      return;
    }
    try {
      await this.vrmEngine.loadVRM("./assets/models/starter_anime_girl.vrm", "Starter VRM 1.0");
    } catch (err) {
      console.error("Starter VRM load error:", err);
      this._setVRMStatus("idle", "Drop a .VRM file to start");
    }
  }

  _ensureAudioContext() {
    if (!this.audioCtx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      this.audioCtx = new AC();
    }
    if (this.audioCtx.state === "suspended") {
      this.audioCtx.resume();
    }
    return this.audioCtx;
  }

  _connectAudioElementToLipSync(audioEl) {
    const ctx = this._ensureAudioContext();
    if (!this.previewSourceMap.has(audioEl)) {
      const src = ctx.createMediaElementSource(audioEl);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      analyser.smoothingTimeConstant = 0.65;
      src.connect(analyser);
      analyser.connect(ctx.destination);
      this.previewSourceMap.set(audioEl, { src, analyser });
    }
    this.activeAnalyser = this.previewSourceMap.get(audioEl).analyser;
  }

  _bindUI() {
    // Mode Tabs
    document.querySelectorAll(".mode-tab").forEach((btn) => {
      btn.addEventListener("click", () => {
        const mode = btn.dataset.mode;
        document.querySelectorAll(".mode-tab").forEach((b) => b.classList.toggle("active", b === btn));
        document.querySelectorAll(".inspector-panel").forEach((p) => p.classList.remove("active"));
        $(`panel-${mode}`).classList.add("active");
      });
    });

    // Camera Framing & Background HUD
    document.querySelectorAll("[data-cam]").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.querySelectorAll("[data-cam]").forEach((b) => b.classList.toggle("active", b === btn));
        this.vrmEngine.setCameraPreset(btn.dataset.cam);
      });
    });

    document.querySelectorAll("[data-bg]").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.querySelectorAll("[data-bg]").forEach((b) => b.classList.toggle("active", b === btn));
        this.vrmEngine.setBackground(btn.dataset.bg);
      });
    });

    // VRM Loaders
    const handleVRMFile = async (file) => {
      if (!file) return;
      const url = URL.createObjectURL(file);
      try {
        await this.vrmEngine.loadVRM(url, file.name);
      } catch (err) {
        alert(`Could not load VRM file: ${err.message}`);
      }
    };
    $("vrm-file-input").addEventListener("change", (e) => handleVRMFile(e.target.files[0]));
    $("vrm-file-input-2").addEventListener("change", (e) => handleVRMFile(e.target.files[0]));

    $("btn-mode-ref")?.addEventListener("click", () => {
      this.vrmEngine.setAvatarMode("reference");
      this._setVRMStatus("ready", "Luna Reference Avatar (2.5D Rig)");
      this._syncAvatarModeButtons("reference");
    });
    $("btn-mode-vrm")?.addEventListener("click", () => this._activate3DVRM());

    // Global Stage Drag & Drop for .vrm OR iPhone .mov/.mp4
    const stageFrame = $("stage-frame");
    const dropOverlay = $("vrm-drop-overlay");
    let dragDepth = 0;

    stageFrame.addEventListener("dragenter", (e) => {
      e.preventDefault();
      dragDepth++;
      dropOverlay.classList.remove("hidden");
    });
    stageFrame.addEventListener("dragover", (e) => e.preventDefault());
    stageFrame.addEventListener("dragleave", () => {
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) dropOverlay.classList.add("hidden");
    });
    stageFrame.addEventListener("drop", async (e) => {
      e.preventDefault();
      dragDepth = 0;
      dropOverlay.classList.add("hidden");
      const file = e.dataTransfer?.files?.[0];
      if (!file) return;
      if (file.name.toLowerCase().endsWith(".vrm")) {
        await handleVRMFile(file);
      } else if (file.type.startsWith("video/") || /\.(mov|mp4|m4v|webm)$/i.test(file.name)) {
        this._loadUploadedVideo(file);
        $("tab-video").click();
      }
    });

    // Topbar Quick Record button
    $("btn-export-primary").addEventListener("click", () => {
      if (this.liveActive) {
        if (this.mediaRecorder && this.mediaRecorder.state === "recording") {
          this._stopLiveRecording();
        } else {
          this._startLiveRecording();
        }
      } else if (this.uploadedVideoFile && this.convertedAudioBlob) {
        this._renderTrackedVideoToFile();
      } else {
        $("tab-video").click();
        $("video-file-input").click();
      }
    });

    // PiP Close
    $("btn-toggle-pip").addEventListener("click", () => {
      $("pip-container").classList.add("hidden");
    });

    // === PANEL 1: iPhone Video ===
    $("video-file-input").addEventListener("change", (e) => {
      if (e.target.files?.[0]) this._loadUploadedVideo(e.target.files[0]);
    });

    $("btn-process-video").addEventListener("click", () => this._processUploadedVideo());
    $("btn-render-video").addEventListener("click", () => this._renderTrackedVideoToFile());
    $("btn-replay-synced").addEventListener("click", () => this._playSyncedPreview());

    $("sl-smooth").addEventListener("input", (e) => {
      const v = parseFloat(e.target.value);
      $("val-smooth").textContent = v.toFixed(2);
      this.vrmEngine.smoothFactor = v;
    });
    $("sl-expr-gain").addEventListener("input", (e) => {
      const v = parseFloat(e.target.value);
      $("val-expr-gain").textContent = v.toFixed(2);
      this.vrmEngine.expressionGain = v;
    });
    $("chk-body-track").addEventListener("change", (e) => {
      this.vrmEngine.bodyTrackingEnabled = e.target.checked;
    });
    $("chk-auto-blink").addEventListener("change", (e) => {
      this.vrmEngine.autoBlinkEnabled = e.target.checked;
    });

    // === PANEL 2: Live Camera ===
    $("btn-start-live").addEventListener("click", () => this._startLiveCamera());
    $("btn-stop-live").addEventListener("click", () => this._stopLiveCamera());
    $("chk-live-vc").addEventListener("change", () => this._updateLiveVoiceParams());
    $("chk-live-monitor").addEventListener("change", () => this._updateLiveVoiceParams());
    $("chk-mirror-cam").addEventListener("change", (e) => {
      this.vrmEngine.mirrorTracking = e.target.checked;
    });
    $("btn-live-record").addEventListener("click", () => this._startLiveRecording());
    $("btn-live-stop-rec").addEventListener("click", () => this._stopLiveRecording());

    // === PANEL 3: Voice Changer & Samples ===
    const previewAudio = $("voice-preview-audio");
    const playClip = (url) => {
      this._connectAudioElementToLipSync(previewAudio);
      previewAudio.src = url;
      previewAudio.play().catch(() => {});
    };

    $("btn-play-luna-sample").addEventListener("click", () => playClip("./assets/audio/luna_voice_sample.wav"));
    $("btn-play-demo-before").addEventListener("click", () => playClip("./assets/audio/demo_input_original.mp3"));
    $("btn-play-demo-after").addEventListener("click", () => playClip("./assets/audio/demo_output_luna.wav"));

    previewAudio.addEventListener("play", () => this._connectAudioElementToLipSync(previewAudio));
    previewAudio.addEventListener("ended", () => {
      if (!this.liveActive) this.activeAnalyser = null;
    });

    const syncPresetUI = (presetId) => {
      const p = PRESET_DEFAULTS[presetId] || PRESET_DEFAULTS.luna;
      $("vc-preset").value = presetId;
      $("video-voice-preset").value = presetId;
      $("sl-pitch").value = p.pitch;
      $("val-pitch").textContent = `${p.pitch >= 0 ? "+" : ""}${p.pitch.toFixed(1)} st`;
      $("sl-formant").value = p.formant;
      $("val-formant").textContent = `${p.formant.toFixed(2)}×`;
      $("sl-air").value = p.air;
      $("val-air").textContent = `${p.air >= 0 ? "+" : ""}${p.air.toFixed(1)} dB`;
      this._updateLiveVoiceParams();
      this._updateVideoVoiceParams();
    };

    $("vc-preset").addEventListener("change", (e) => syncPresetUI(e.target.value));
    $("video-voice-preset").addEventListener("change", (e) => syncPresetUI(e.target.value));

    $("sl-pitch").addEventListener("input", (e) => {
      const v = parseFloat(e.target.value);
      $("val-pitch").textContent = `${v >= 0 ? "+" : ""}${v.toFixed(1)} st`;
      this._updateLiveVoiceParams();
      this._updateVideoVoiceParams();
    });
    $("sl-formant").addEventListener("input", (e) => {
      const v = parseFloat(e.target.value);
      $("val-formant").textContent = `${v.toFixed(2)}×`;
      this._updateLiveVoiceParams();
      this._updateVideoVoiceParams();
    });
    $("sl-air").addEventListener("input", (e) => {
      const v = parseFloat(e.target.value);
      $("val-air").textContent = `${v >= 0 ? "+" : ""}${v.toFixed(1)} dB`;
      this._updateLiveVoiceParams();
      this._updateVideoVoiceParams();
    });

    $("audio-test-input").addEventListener("change", async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const status = $("audio-test-status");
      if (!this.backendOnline) {
        status.textContent = "Run ./start.sh locally for Praat offline audio conversion, or upload a video on the iPhone Video tab for browser WebAudio voice shifting.";
        return;
      }
      status.textContent = `Converting ${file.name} with Praat engine...`;
      try {
        const { blob, meta } = await this._convertFileViaBackend(file);
        const url = URL.createObjectURL(blob);
        status.textContent = `Done! Input ${meta.inHz || "?"} Hz -> Luna ${meta.outHz || "?"} Hz (formant ${meta.formant}×)`;
        playClip(url);
      } catch (err) {
        status.textContent = `Error: ${err.message}`;
      }
    });

    $("btn-generate-tts").addEventListener("click", async () => {
      const text = $("tts-input").value.trim();
      if (!text) return;
      const btn = $("btn-generate-tts");
      btn.disabled = true;
      btn.textContent = "Generating Luna's voice...";
      try {
        if (!this.backendOnline && "speechSynthesis" in window) {
          window.speechSynthesis.cancel();
          const utter = new SpeechSynthesisUtterance(text);
          const voices = window.speechSynthesis.getVoices();
          const female = voices.find((v) => /samantha|ava|aria|jenny|nanami|female|google us english/i.test(v.name));
          if (female) utter.voice = female;
          utter.pitch = 1.38;
          utter.rate = 1.06;
          window.speechSynthesis.speak(utter);
          return;
        }
        const res = await fetch("/api/voice/tts", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text, preset: $("vc-preset").value }),
        });
        if (!res.ok) throw new Error(await res.text());
        const blob = await res.blob();
        playClip(URL.createObjectURL(blob));
      } catch (err) {
        alert(`TTS error: ${err.message}`);
      } finally {
        btn.disabled = false;
        btn.textContent = "Generate & Lip-Sync Line";
      }
    });

    // === PANEL 4: Expressions ===
    document.querySelectorAll(".expr-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.querySelectorAll(".expr-btn").forEach((b) => b.classList.toggle("active", b === btn));
        this.vrmEngine.setManualEmotion(btn.dataset.expr);
      });
    });

    document.querySelectorAll(".vowel-slider").forEach((sl) => {
      sl.addEventListener("input", (e) => {
        const v = parseFloat(e.target.value);
        const vowel = sl.dataset.vowel;
        $(`val-${vowel}`).textContent = v.toFixed(2);
        this.vrmEngine.setManualVowel(vowel, v);
      });
    });

    // Populate camera devices if already permitted
    this._refreshCameraDevices();
  }

  async _refreshCameraDevices() {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const cams = devices.filter((d) => d.kind === "videoinput");
      const sel = $("camera-select");
      const prev = sel.value;
      sel.innerHTML = `<option value="">Default Front Camera</option>`;
      cams.forEach((c, idx) => {
        const opt = document.createElement("option");
        opt.value = c.deviceId;
        opt.textContent = c.label || `Camera ${idx + 1}`;
        sel.appendChild(opt);
      });
      if (prev) sel.value = prev;
    } catch (_) {}
  }

  // ==========================================================
  // MODE 1: iPhone Video -> Voice Conversion + Motion Tracking
  // ==========================================================

  _loadUploadedVideo(file) {
    this.uploadedVideoFile = file;
    if (this.uploadedVideoURL) URL.revokeObjectURL(this.uploadedVideoURL);
    this.uploadedVideoURL = URL.createObjectURL(file);

    const videoEl = $("source-video");
    videoEl.srcObject = null;
    videoEl.src = this.uploadedVideoURL;
    videoEl.muted = true;
    videoEl.load();

    $("pip-source-label").textContent = file.name.slice(0, 22);
    $("pip-container").classList.remove("hidden");
    $("video-upload-title").textContent = file.name;
    $("video-upload-hint").textContent = `${(file.size / (1024 * 1024)).toFixed(1)} MB ready — click Convert Speech & Track Motion`;
    $("btn-process-video").disabled = false;
    $("btn-render-video").disabled = true;
    $("video-result-box").classList.add("hidden");
    $("link-download-video").classList.add("hidden");
  }

  _setVideoProgress(pct, label) {
    $("video-progress-wrap").classList.remove("hidden");
    $("video-progress-pct").textContent = `${Math.round(pct)}%`;
    $("video-progress-label").textContent = label;
    $("video-progress-fill").style.width = `${pct}%`;
  }

  async _convertFileViaBackend(file) {
    const fd = new FormData();
    fd.append("file", file);
    fd.append("preset", $("vc-preset").value);
    fd.append("pitch_semitones", $("sl-pitch").value);
    fd.append("formant_ratio", $("sl-formant").value);
    fd.append("air_boost_db", $("sl-air").value);
    fd.append("auto_calibrate", $("video-auto-cal").checked ? "true" : "false");

    const res = await fetch("/api/voice/convert", { method: "POST", body: fd });
    if (!res.ok) {
      const detail = await res.text();
      throw new Error(detail || `HTTP ${res.status}`);
    }
    const blob = await res.blob();
    return {
      blob,
      meta: {
        inHz: res.headers.get("X-Input-Pitch-Hz"),
        outHz: res.headers.get("X-Output-Pitch-Hz"),
        formant: res.headers.get("X-Formant-Ratio"),
        duration: res.headers.get("X-Duration-Sec"),
      },
    };
  }

  async _processUploadedVideo() {
    if (!this.uploadedVideoFile) return;
    $("btn-process-video").disabled = true;
    try {
      // 1. Initialize MediaPipe Face & Pose Landmarkers
      this._setVideoProgress(15, "Loading MediaPipe face & body tracking...");
      await this.tracker.init((msg) => this._setVideoProgress(30, msg));

      // 2. Convert speech track to anime voice via Praat backend (or setup browser WebAudio voice chain)
      if (this.backendOnline) {
        this._setVideoProgress(55, "Converting iPhone speech to Luna's anime voice...");
        const { blob, meta } = await this._convertFileViaBackend(this.uploadedVideoFile);
        this.convertedAudioBlob = blob;
        if (this.convertedAudioURL) URL.revokeObjectURL(this.convertedAudioURL);
        this.convertedAudioURL = URL.createObjectURL(blob);

        const audioEl = $("converted-audio-player");
        audioEl.src = this.convertedAudioURL;
        $("video-voice-meta").textContent =
          `Pitch: ${meta.inHz || "—"} Hz → ${meta.outHz || "—"} Hz · Formant ${meta.formant}× · ${meta.duration}s`;
        $("video-result-box").classList.remove("hidden");
      } else {
        this._setVideoProgress(70, "Setting up browser WebAudio anime voice changer...");
        await this._setupVideoVoiceChain($("source-video"));
        $("video-voice-meta").textContent = "Browser WebAudio Anime Voice Shifter active (run ./start.sh locally for Praat + MP4)";
        $("video-result-box").classList.remove("hidden");
      }

      this._setVideoProgress(100, "Ready! Playing synced preview...");
      $("btn-render-video").disabled = false;
      this._playSyncedPreview();
    } catch (err) {
      alert(`Processing failed: ${err.message}`);
      this._setVideoProgress(0, "Error");
    } finally {
      $("btn-process-video").disabled = false;
    }
  }

  async _setupVideoVoiceChain(videoEl) {
    const ctx = this._ensureAudioContext();
    if (!this.videoVoiceNodes) {
      await ctx.audioWorklet.addModule("./audio-worklet.js");
      const source = ctx.createMediaElementSource(videoEl);
      const hp = ctx.createBiquadFilter();
      hp.type = "highpass";
      hp.frequency.value = 115;

      const pitchNode = new AudioWorkletNode(ctx, "anime-pitch-processor");

      const chestCut = ctx.createBiquadFilter();
      chestCut.type = "peaking";
      chestCut.frequency.value = 300;
      chestCut.Q.value = 1.1;
      chestCut.gain.value = -3.0;

      const formantPeak = ctx.createBiquadFilter();
      formantPeak.type = "peaking";
      formantPeak.frequency.value = 3400;
      formantPeak.Q.value = 0.9;
      formantPeak.gain.value = 3.2;

      const airShelf = ctx.createBiquadFilter();
      airShelf.type = "highshelf";
      airShelf.frequency.value = 8200;
      airShelf.gain.value = 2.4;

      const analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      analyser.smoothingTimeConstant = 0.65;

      const recordDest = ctx.createMediaStreamDestination();
      const speakerGain = ctx.createGain();
      speakerGain.gain.value = 1.0;

      source
        .connect(hp)
        .connect(pitchNode)
        .connect(chestCut)
        .connect(formantPeak)
        .connect(airShelf)
        .connect(analyser);

      analyser.connect(recordDest);
      analyser.connect(speakerGain).connect(ctx.destination);

      this.videoVoiceNodes = { source, pitchNode, formantPeak, airShelf, analyser, recordDest, speakerGain };
    }
    this._updateVideoVoiceParams();
    this.activeAnalyser = this.videoVoiceNodes.analyser;
  }

  _updateVideoVoiceParams() {
    if (!this.videoVoiceNodes) return;
    const isOriginal = $("vc-preset").value === "original";
    const semis = parseFloat($("sl-pitch").value);
    const formant = parseFloat($("sl-formant").value);
    const air = parseFloat($("sl-air").value);
    const ratio = isOriginal ? 1.0 : Math.pow(2, semis / 12);
    this.videoVoiceNodes.pitchNode.parameters.get("pitchRatio").value = ratio;
    this.videoVoiceNodes.pitchNode.parameters.get("mix").value = isOriginal ? 0.0 : 1.0;
    this.videoVoiceNodes.formantPeak.frequency.value = 2800 * formant;
    this.videoVoiceNodes.formantPeak.gain.value = isOriginal ? 0.0 : (formant - 1.0) * 18.0;
    this.videoVoiceNodes.airShelf.gain.value = isOriginal ? 0.0 : air;
  }

  async _playSyncedPreview() {
    const videoEl = $("source-video");
    const audioEl = $("converted-audio-player");
    if (!this.uploadedVideoURL) return;

    this._stopLiveCamera();
    videoEl.currentTime = 0;
    $("pip-container").classList.remove("hidden");

    if (this.convertedAudioURL) {
      videoEl.muted = true;
      audioEl.currentTime = 0;
      this._connectAudioElementToLipSync(audioEl);
    } else {
      await this._setupVideoVoiceChain(videoEl);
      videoEl.muted = false;
      this.videoVoiceNodes.speakerGain.gain.value = 1.0;
    }

    this.videoTrackingActive = true;
    this._setTrackingStatus("ready", "Tracking iPhone video");

    await Promise.all([
      videoEl.play().catch(() => {}),
      this.convertedAudioURL ? audioEl.play().catch(() => {}) : Promise.resolve(),
    ]);

    videoEl.onended = () => {
      this.videoTrackingActive = false;
      this.vrmEngine.isTrackingFace = false;
      this.vrmEngine.isTrackingBody = false;
      this._setTrackingStatus("idle", "Preview complete");
    };
  }

  async _renderTrackedVideoToFile() {
    if (!this.uploadedVideoURL || this.isRenderingVideo) return;
    this.isRenderingVideo = true;
    $("btn-render-video").disabled = true;
    $("btn-render-video").textContent = "Rendering animated VTuber video...";

    const videoEl = $("source-video");
    const audioEl = $("converted-audio-player");
    const canvas = $("vrm-canvas");

    try {
      await this.tracker.init();
      videoEl.pause();
      audioEl.pause();
      videoEl.currentTime = 0;

      const canvasStream = canvas.captureStream(30);
      let recordTracks = [...canvasStream.getVideoTracks()];

      if (this.convertedAudioURL) {
        audioEl.currentTime = 0;
        this._connectAudioElementToLipSync(audioEl);
        videoEl.muted = true;
      } else {
        await this._setupVideoVoiceChain(videoEl);
        videoEl.muted = false;
        this.videoVoiceNodes.speakerGain.gain.value = 0.7;
        recordTracks = [...recordTracks, ...this.videoVoiceNodes.recordDest.stream.getAudioTracks()];
      }

      const combinedStream = new MediaStream(recordTracks);
      const hasAudioTrack = recordTracks.length > 1;
      const preferredMime = hasAudioTrack ? "video/webm;codecs=vp9,opus" : "video/webm;codecs=vp9";
      const mimeType = MediaRecorder.isTypeSupported(preferredMime) ? preferredMime : "video/webm";
      const recorder = new MediaRecorder(combinedStream, { mimeType, videoBitsPerSecond: 5_000_000 });
      const chunks = [];
      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunks.push(ev.data);
      };

      const donePromise = new Promise((resolve) => {
        recorder.onstop = () => resolve(new Blob(chunks, { type: "video/webm" }));
      });

      this.videoTrackingActive = true;
      this._setTrackingStatus("recording", "Rendering VTuber animation...");
      this._startRecTimer();
      recorder.start(250);

      await videoEl.play();
      if (this.convertedAudioURL) {
        await audioEl.play().catch(() => {});
      }

      // Monitor progress while video plays
      const progInterval = setInterval(() => {
        if (videoEl.duration > 0) {
          const pct = clamp((videoEl.currentTime / videoEl.duration) * 85, 0, 85);
          this._setVideoProgress(pct, "Recording 3D animation frame-by-frame...");
        }
      }, 200);

      await new Promise((resolve) => {
        videoEl.onended = resolve;
      });
      clearInterval(progInterval);

      this.videoTrackingActive = false;
      this._stopRecTimer();
      recorder.stop();
      const webmBlob = await donePromise;

      let finalBlob = webmBlob;
      let ext = "webm";

      if (this.backendOnline) {
        this._setVideoProgress(92, "Muxing H.264 MP4 + Luna anime speech...");
        const fd = new FormData();
        fd.append("video", webmBlob, "vtuber.webm");
        if (this.convertedAudioBlob) {
          fd.append("audio", this.convertedAudioBlob, "anime_voice.wav");
        }
        const muxRes = await fetch("/api/video/mux", { method: "POST", body: fd });
        if (muxRes.ok) {
          finalBlob = await muxRes.blob();
          ext = "mp4";
        }
      }

      const outUrl = URL.createObjectURL(finalBlob);
      const dl = $("link-download-video");
      dl.href = outUrl;
      dl.download = `luna_vtuber_video.${ext}`;
      dl.textContent = `Download .${ext.toUpperCase()} (${(finalBlob.size / (1024 * 1024)).toFixed(1)} MB)`;
      dl.classList.remove("hidden");
      this._setVideoProgress(100, `Export complete (.${ext.toUpperCase()})`);
      this._setTrackingStatus("ready", "Export ready");
    } catch (err) {
      alert(`Render failed: ${err.message}`);
    } finally {
      this.isRenderingVideo = false;
      $("btn-render-video").disabled = false;
      $("btn-render-video").textContent = "2. Render & Export VTuber Video (.MP4)";
    }
  }

  // ==========================================================
  // MODE 2: Live Camera + Real-Time WebAudio Anime Voice Changer
  // ==========================================================

  async _startLiveCamera() {
    try {
      this._setTrackingStatus("loading", "Starting camera & MediaPipe...");
      await this.tracker.init((msg) => this._setTrackingStatus("loading", msg));

      const camId = $("camera-select").value;
      const constraints = {
        video: camId
          ? { deviceId: { exact: camId }, width: { ideal: 1280 }, height: { ideal: 720 } }
          : { facingMode: "user", width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      };

      this.liveStream = await navigator.mediaDevices.getUserMedia(constraints);
      await this._refreshCameraDevices();

      const videoEl = $("source-video");
      videoEl.src = "";
      videoEl.srcObject = this.liveStream;
      videoEl.muted = true;
      await videoEl.play();

      $("pip-source-label").textContent = "Live Camera";
      $("pip-container").classList.remove("hidden");

      // Setup real-time WebAudio Anime Voice Changer chain
      await this._setupLiveVoiceChain(this.liveStream);

      this.liveActive = true;
      this.videoTrackingActive = false;
      $("btn-start-live").disabled = true;
      $("btn-stop-live").disabled = false;
      $("btn-live-record").disabled = false;
      this._setTrackingStatus("ready", "Live tracking active");
    } catch (err) {
      this._setTrackingStatus("idle", "Camera unavailable");
      alert(`Could not access camera/microphone: ${err.message}`);
    }
  }

  async _setupLiveVoiceChain(stream) {
    const ctx = this._ensureAudioContext();
    await ctx.audioWorklet.addModule("./audio-worklet.js");

    const source = ctx.createMediaStreamSource(stream);
    const hp = ctx.createBiquadFilter();
    hp.type = "highpass";
    hp.frequency.value = 115;

    const pitchNode = new AudioWorkletNode(ctx, "anime-pitch-processor");

    // Vocal tract formant / anime presence shaping
    const chestCut = ctx.createBiquadFilter();
    chestCut.type = "peaking";
    chestCut.frequency.value = 300;
    chestCut.Q.value = 1.1;
    chestCut.gain.value = -3.0;

    const formantPeak = ctx.createBiquadFilter();
    formantPeak.type = "peaking";
    formantPeak.frequency.value = 3400;
    formantPeak.Q.value = 0.9;
    formantPeak.gain.value = 3.2;

    const airShelf = ctx.createBiquadFilter();
    airShelf.type = "highshelf";
    airShelf.frequency.value = 8200;
    airShelf.gain.value = 2.4;

    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    analyser.smoothingTimeConstant = 0.65;

    const recordDest = ctx.createMediaStreamDestination();
    const monitorGain = ctx.createGain();
    monitorGain.gain.value = $("chk-live-monitor").checked ? 0.85 : 0.0;

    source
      .connect(hp)
      .connect(pitchNode)
      .connect(chestCut)
      .connect(formantPeak)
      .connect(airShelf)
      .connect(analyser);

    analyser.connect(recordDest);
    analyser.connect(monitorGain).connect(ctx.destination);

    this.liveAudioNodes = { source, pitchNode, formantPeak, airShelf, analyser, recordDest, monitorGain };
    this.activeAnalyser = analyser;
    this._updateLiveVoiceParams();
  }

  _updateLiveVoiceParams() {
    if (!this.liveAudioNodes) return;
    const enabled = $("chk-live-vc").checked;
    const semis = parseFloat($("sl-pitch").value);
    const formant = parseFloat($("sl-formant").value);
    const air = parseFloat($("sl-air").value);

    const ratio = enabled ? Math.pow(2, semis / 12) : 1.0;
    this.liveAudioNodes.pitchNode.parameters.get("pitchRatio").value = ratio;
    this.liveAudioNodes.pitchNode.parameters.get("mix").value = enabled ? 1.0 : 0.0;
    this.liveAudioNodes.formantPeak.frequency.value = 2800 * formant;
    this.liveAudioNodes.formantPeak.gain.value = enabled ? (formant - 1.0) * 18.0 : 0.0;
    this.liveAudioNodes.airShelf.gain.value = enabled ? air : 0.0;
    this.liveAudioNodes.monitorGain.gain.value = $("chk-live-monitor").checked ? 0.85 : 0.0;
  }

  _stopLiveCamera() {
    if (this.mediaRecorder && this.mediaRecorder.state === "recording") {
      this._stopLiveRecording();
    }
    if (this.liveStream) {
      this.liveStream.getTracks().forEach((t) => t.stop());
      this.liveStream = null;
    }
    if (this.liveAudioNodes) {
      try {
        this.liveAudioNodes.source.disconnect();
      } catch (_) {}
      this.liveAudioNodes = null;
    }
    this.liveActive = false;
    this.activeAnalyser = null;
    this.vrmEngine.isTrackingFace = false;
    this.vrmEngine.isTrackingBody = false;
    $("btn-start-live").disabled = false;
    $("btn-stop-live").disabled = true;
    $("btn-live-record").disabled = true;
    $("btn-live-stop-rec").disabled = true;
    this._setTrackingStatus("idle", "Tracking idle");
  }

  _startLiveRecording() {
    if (!this.liveActive || !this.liveAudioNodes) return;
    const canvasStream = $("vrm-canvas").captureStream(30);
    const audioTracks = this.liveAudioNodes.recordDest.stream.getAudioTracks();
    const combined = new MediaStream([...canvasStream.getVideoTracks(), ...audioTracks]);

    const mime = MediaRecorder.isTypeSupported("video/webm;codecs=vp9,opus")
      ? "video/webm;codecs=vp9,opus"
      : "video/webm";
    this.recordedChunks = [];
    this.mediaRecorder = new MediaRecorder(combined, { mimeType: mime, videoBitsPerSecond: 4_500_000 });
    this.mediaRecorder.ondataavailable = (ev) => {
      if (ev.data.size > 0) this.recordedChunks.push(ev.data);
    };
    this.mediaRecorder.onstop = () => {
      const blob = new Blob(this.recordedChunks, { type: "video/webm" });
      const url = URL.createObjectURL(blob);
      const link = $("link-live-download");
      link.href = url;
      link.download = `luna_live_vtuber_${Date.now()}.webm`;
      link.textContent = `Download Live Video (${(blob.size / (1024 * 1024)).toFixed(1)} MB)`;
      $("live-download-wrap").classList.remove("hidden");
    };

    this.mediaRecorder.start(250);
    this._startRecTimer();
    $("btn-live-record").disabled = true;
    $("btn-live-stop-rec").disabled = false;
    $("btn-export-primary").classList.add("is-recording");
    $("btn-export-label").textContent = "Stop Recording";
  }

  _stopLiveRecording() {
    if (this.mediaRecorder && this.mediaRecorder.state === "recording") {
      this.mediaRecorder.stop();
    }
    this._stopRecTimer();
    $("btn-live-record").disabled = !this.liveActive;
    $("btn-live-stop-rec").disabled = true;
    $("btn-export-primary").classList.remove("is-recording");
    $("btn-export-label").textContent = "Record VTuber";
  }

  _startRecTimer() {
    this.recStartMs = Date.now();
    $("rec-timer-chip").classList.remove("hidden");
    clearInterval(this.recTimerId);
    this.recTimerId = setInterval(() => {
      const s = Math.floor((Date.now() - this.recStartMs) / 1000);
      const mm = String(Math.floor(s / 60)).padStart(2, "0");
      const ss = String(s % 60).padStart(2, "0");
      $("rec-timer-text").textContent = `REC ${mm}:${ss}`;
    }, 250);
  }

  _stopRecTimer() {
    clearInterval(this.recTimerId);
    $("rec-timer-chip").classList.add("hidden");
  }

  // ==========================================================
  // Main Real-Time Tracking & Lip-Sync Loop
  // ==========================================================

  _startMainLoop() {
    const videoEl = $("source-video");
    const overlayCanvas = $("pip-overlay");
    const meterFill = $("audio-meter-fill");
    const vowelBadge = $("vowel-badge");

    const tick = () => {
      requestAnimationFrame(tick);

      // 1. Audio level & lip-sync vowels
      const { level, vowel } = this.vrmEngine.updateAudioLipSync(this.activeAnalyser);
      meterFill.style.width = `${Math.round(level * 100)}%`;
      vowelBadge.textContent = vowel;

      // 2. MediaPipe face + body tracking on active iPhone video or live camera
      if ((this.liveActive || this.videoTrackingActive) && this.tracker.ready) {
        const { face, pose } = this.tracker.detectFrame(videoEl, this.vrmEngine.bodyTrackingEnabled);
        this.vrmEngine.applyFaceTracking(face);
        this.vrmEngine.applyPoseTracking(pose);
        this.tracker.drawOverlay(overlayCanvas, videoEl, face, pose);
      }
    };

    requestAnimationFrame(tick);
  }
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

window.addEventListener("DOMContentLoaded", () => {
  window.__lunaStudio = new LunaStudioApp();
});
