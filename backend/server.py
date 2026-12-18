#!/usr/bin/env python3
"""
Luna AI VTuber Studio — Local Web & Voice Processing Server.

Serves the interactive VRM 1.0 + MediaPipe + WebAudio VTuber Studio frontend and
provides studio-grade Praat formant-preserving anime voice conversion, Edge-TTS
anime voice generation, and FFmpeg MP4 video muxing for iPhone recordings.
"""

from __future__ import annotations

import dataclasses
import os
import shutil
import subprocess
import tempfile
from pathlib import Path
from typing import Optional

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

import voice_changer as vc

BASE_DIR = Path(__file__).resolve().parent.parent
FRONTEND_DIR = BASE_DIR / "frontend"
ASSETS_DIR = BASE_DIR / "assets"

app = FastAPI(title="Luna AI VTuber Studio", version="1.0.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=[
        "X-Input-Pitch-Hz",
        "X-Output-Pitch-Hz",
        "X-Formant-Ratio",
        "X-Duration-Sec",
    ],
)


class TTSRequest(BaseModel):
    text: str
    preset: str = "luna"


@app.get("/api/health")
async def health():
    return {
        "status": "ok",
        "engine": "praat-parselmouth",
        "ffmpeg": shutil.which("ffmpeg") is not None,
        "starter_vrm": (ASSETS_DIR / "models" / "starter_anime_girl.vrm").is_file(),
        "voice_sample": (ASSETS_DIR / "audio" / "luna_voice_sample.wav").is_file(),
    }


@app.get("/api/presets")
async def get_presets():
    return {"presets": [dataclasses.asdict(p) for p in vc.VOICE_PRESETS.values()]}


@app.post("/api/voice/convert")
async def convert_voice(
    file: UploadFile = File(...),
    preset: str = Form("luna"),
    pitch_semitones: Optional[float] = Form(None),
    formant_ratio: Optional[float] = Form(None),
    pitch_range_factor: Optional[float] = Form(None),
    auto_calibrate: bool = Form(True),
    air_boost_db: Optional[float] = Form(None),
    dry_wet: float = Form(1.0),
):
    """Extract speech from uploaded iPhone video/audio and convert to anime voice WAV."""
    suffix = Path(file.filename or "input.mov").suffix or ".mov"
    with tempfile.TemporaryDirectory(prefix="luna_api_vc_") as tmpdir:
        in_path = os.path.join(tmpdir, f"input{suffix}")
        out_path = os.path.join(tmpdir, "output.wav")

        data = await file.read()
        if not data:
            raise HTTPException(status_code=400, detail="Uploaded file is empty.")
        with open(in_path, "wb") as f:
            f.write(data)

        try:
            meta = vc.convert_voice_file(
                input_path=in_path,
                output_path=out_path,
                preset_id=preset,
                pitch_semitones=pitch_semitones,
                formant_ratio=formant_ratio,
                pitch_range_factor=pitch_range_factor,
                auto_calibrate=auto_calibrate,
                air_boost_db=air_boost_db,
                dry_wet=dry_wet,
            )
        except Exception as exc:
            raise HTTPException(status_code=500, detail=f"Voice conversion failed: {exc}") from exc

        wav_bytes = Path(out_path).read_bytes()
        headers = {
            "X-Input-Pitch-Hz": str(meta.get("input_pitch_hz") or ""),
            "X-Output-Pitch-Hz": str(meta.get("output_pitch_hz") or ""),
            "X-Formant-Ratio": str(meta.get("formant_ratio") or ""),
            "X-Duration-Sec": str(meta.get("duration_sec") or ""),
            "Content-Disposition": 'inline; filename="luna_anime_voice.wav"',
        }
        return Response(content=wav_bytes, media_type="audio/wav", headers=headers)


@app.post("/api/voice/tts")
async def tts_generate(req: TTSRequest):
    """Generate anime girl speech WAV from text using Edge-TTS + Luna vocal polish."""
    text = (req.text or "").strip()
    if not text:
        raise HTTPException(status_code=400, detail="Text is required.")
    if len(text) > 1000:
        raise HTTPException(status_code=400, detail="Text must be 1000 characters or fewer.")

    with tempfile.TemporaryDirectory(prefix="luna_api_tts_") as tmpdir:
        out_path = os.path.join(tmpdir, "tts.wav")
        try:
            vc.generate_anime_tts(text=text, output_wav=out_path, preset_id=req.preset)
        except Exception as exc:
            raise HTTPException(status_code=500, detail=f"TTS generation failed: {exc}") from exc

        return Response(
            content=Path(out_path).read_bytes(),
            media_type="audio/wav",
            headers={"Content-Disposition": 'inline; filename="luna_tts.wav"'},
        )


@app.post("/api/video/mux")
async def mux_video(
    video: UploadFile = File(...),
    audio: Optional[UploadFile] = File(None),
):
    """Mux recorded VTuber WebM canvas video + optional studio-converted WAV into an iPhone-ready MP4."""
    with tempfile.TemporaryDirectory(prefix="luna_mux_") as tmpdir:
        vid_path = os.path.join(tmpdir, "vtuber.webm")
        out_mp4 = os.path.join(tmpdir, "luna_vtuber_output.mp4")

        with open(vid_path, "wb") as f:
            f.write(await video.read())

        cmd = ["ffmpeg", "-y", "-i", vid_path]
        if audio is not None:
            aud_path = os.path.join(tmpdir, "anime_voice.wav")
            with open(aud_path, "wb") as f:
                f.write(await audio.read())
            cmd += [
                "-i",
                aud_path,
                "-map",
                "0:v:0",
                "-map",
                "1:a:0",
                "-shortest",
            ]
        else:
            cmd += ["-map", "0:v:0", "-map", "0:a?"]

        cmd += [
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            "20",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            "-b:a",
            "192k",
            "-movflags",
            "+faststart",
            out_mp4,
        ]

        res = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        if res.returncode != 0:
            raise HTTPException(status_code=500, detail=f"FFmpeg mux failed: {res.stderr[-400:]}")

        return Response(
            content=Path(out_mp4).read_bytes(),
            media_type="video/mp4",
            headers={"Content-Disposition": 'attachment; filename="luna_vtuber_video.mp4"'},
        )


FRONTEND_FILES = {
    "index.html": "text/html; charset=utf-8",
    "styles.css": "text/css; charset=utf-8",
    "app.js": "application/javascript; charset=utf-8",
    "vrm-engine.js": "application/javascript; charset=utf-8",
    "reference-avatar.js": "application/javascript; charset=utf-8",
    "tracking-engine.js": "application/javascript; charset=utf-8",
    "audio-worklet.js": "application/javascript; charset=utf-8",
}

if ASSETS_DIR.is_dir():
    app.mount("/assets", StaticFiles(directory=str(ASSETS_DIR)), name="assets")


@app.get("/")
async def serve_index():
    return FileResponse(BASE_DIR / "index.html", media_type="text/html; charset=utf-8")


@app.get("/{filename}")
async def serve_frontend_file(filename: str):
    media_type = FRONTEND_FILES.get(filename)
    if not media_type:
        raise HTTPException(status_code=404, detail="Not found")
    target = BASE_DIR / filename
    if not target.is_file():
        raise HTTPException(status_code=404, detail="Not found")
    return FileResponse(target, media_type=media_type)


if __name__ == "__main__":
    import uvicorn

    host = os.environ.get("VTUBER_HOST", "0.0.0.0")
    port = int(os.environ.get("VTUBER_PORT", "8787"))
    print(f"Starting Luna AI VTuber Studio on http://127.0.0.1:{port}")
    uvicorn.run(app, host=host, port=port)
