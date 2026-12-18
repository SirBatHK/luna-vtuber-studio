# Luna AI VTuber Studio (Charakuru VRM 1.0 + iPhone Mocap + Local Anime Voice Changer)

**Live Studio (works right in Desktop or iPhone Safari over HTTPS):**
👉 **https://sirbathk.github.io/luna-vtuber-studio/**

- **In the browser (GitHub Pages)**: Full 3D VRM 1.0 stage, MediaPipe 52-blendshape facial & body tracking, Live iPhone/Webcam camera mode, iPhone video upload with real-time WebAudio anime voice changing, and `.webm` export.
- **Locally on Mac/Windows (`./start.sh`)**: Unlocks studio-grade **Praat (`praat-parselmouth`)** formant-preserving voice conversion, **Edge-TTS** neural anime speech generation, and **FFmpeg H.264/AAC `.mp4`** export.

Complete local AI VTuber pipeline combining:
1. **Generated Anime Girl Character (`assets/luna_source.jpg`)** — Charakuru-ready symmetrical full-body A-pose artwork (cozy athletic-chic streamer with wavy chestnut-lavender hair and cat-ear headphones).
2. **Charakuru v2.0.0 Setup Scripts (`charakuru-setup/`)** — Ready-to-run setup scripts for macOS and Windows + pre-written `features-to-keep.txt` so you can turn `luna_source.jpg` into a rigged VRM 1.0 3D avatar via [Charakuru](https://github.com/nanocle/Charakuru), Blender 5.2+, and Tripo Studio.
3. **Generated Anime Voice & Local Voice Changer (`backend/voice_changer.py`)** — Studio-grade Praat PSOLA + vocal-tract formant-warping engine (independent F0 pitch & formant shift so your speech sounds like an anime girl without chipmunk distortion) plus zero-API-key Edge-TTS voice generation and an instant low-latency WebAudio `AudioWorklet` for live tracking.
4. **iPhone Video-to-VTuber & Live Camera Studio (`index.html` + `backend/server.py`)** — Works immediately with a bundled CC0 VRM 1.0 starter anime girl (`assets/models/starter_anime_girl.vrm`) and swaps seamlessly to your Charakuru `.vrm` export via drag-and-drop.

## Quick Start

```bash
# Install dependencies (if moving to your own Mac/Windows PC)
pip install -r requirements.txt
# Ensure ffmpeg is installed (macOS: brew install ffmpeg | Windows: winget install Gyan.FFmpeg)

# Start Luna VTuber Studio
./start.sh
# Opens on http://127.0.0.1:8787
```

## Workflow 1: Turn an iPhone Recording into an Anime VTuber Video
1. Record yourself speaking and moving with your iPhone camera (`.MOV` or `.MP4`).
2. Open **iPhone Video** tab and drop your video onto the upload zone (or directly onto the 3D stage).
3. Choose an anime voice preset (`Luna — Warm & Breathy`, `Kawaii Bright`, `Cool Onee-san`, or `Soft Cozy Streamer`).
4. Click **1. Convert Speech & Track Motion** — Praat converts your speech to Luna's anime voice while MediaPipe FaceLandmarker (52 ARKit blendshapes) + PoseLandmarker mirror your facial expressions, blinks, eye gaze, lip-sync, head tilt, and arm movements onto the 3D VRM avatar.
5. Click **2. Render & Download VTuber Video** — renders the animated 3D avatar and muxes the studio-converted anime speech into an iPhone/TikTok/YouTube-ready `.mp4`!

## Workflow 2: Live Camera + Real-Time Voice Changer
1. Open the **Live Camera** tab.
2. Select your iPhone (via macOS Apple Continuity Camera) or webcam and click **Start Camera & Mic**.
3. Toggle **Enable real-time anime voice changer** and click **Start Recording** to save a live VTuber clip.

## Workflow 3: Build Luna's Custom 3D `.vrm` with Charakuru v2.0.0
1. On your Windows or macOS PC (with Node.js 22+, Blender 5.2+ & VRM Add-on, and a Tripo Studio account), run:
   - macOS: `bash charakuru-setup/setup-mac.sh`
   - Windows: `powershell -ExecutionPolicy Bypass -File charakuru-setup\setup-windows.ps1`
2. In the Charakuru browser app (`http://127.0.0.1:8766/app/`), click **New**, load `luna_source.jpg`, and paste `charakuru-setup/features-to-keep.txt` into **Features to keep**.
3. Complete Charakuru's 7 steps and click **Export VRM**.
4. Drag-and-drop your exported `.vrm` file onto Luna VTuber Studio — all 26+ Charakuru expressions (including `blink_smile`, eye gaze, and `aa/ih/ou/ee/oh` lip-sync) work automatically!

## CLI Voice Conversion
```bash
python3 backend/voice_changer.py convert my_iphone_video.mov luna_speech.wav --preset luna
python3 backend/voice_changer.py tts "Welcome to my stream!" luna_line.wav --preset luna
```
