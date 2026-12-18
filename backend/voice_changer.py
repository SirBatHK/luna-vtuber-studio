#!/usr/bin/env python3
"""
Luna AI VTuber Studio — Local Formant-Preserving Anime Voice Changer & TTS Engine.

Uses Praat (praat-parselmouth) PSOLA + vocal-tract formant warping combined with
studio broadcast vocal EQ/compression to transform iPhone video/mic speech into a
natural anime girl voice while preserving 100% of original timing and expression.
"""

from __future__ import annotations

import argparse
import asyncio
import math
import os
import subprocess
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Dict, Optional, Tuple

import edge_tts
import numpy as np
import parselmouth
from parselmouth.praat import call
import soundfile as sf
from scipy import signal


@dataclass(frozen=True)
class VoicePreset:
    id: str
    name: str
    description: str
    target_pitch_hz: float      # Target median F0 (Hz) when auto_calibrate=True
    pitch_semitones: float      # Manual semitone shift when auto_calibrate=False
    formant_ratio: float        # Vocal-tract shortening (>1.0 = more feminine/anime)
    pitch_range_factor: float   # Expressiveness multiplier
    warmth_cut_db: float        # Cut around 300 Hz to clear chest resonance
    air_boost_db: float         # High-shelf silky air boost (8.5 kHz)
    presence_boost_db: float    # Presence clarity boost (4.2 kHz)
    tts_voice: str              # Matching Edge-TTS neural voice
    tts_pitch: str              # Edge-TTS pitch adjustment
    tts_rate: str               # Edge-TTS speaking rate


VOICE_PRESETS: Dict[str, VoicePreset] = {
    "luna": VoicePreset(
        id="luna",
        name="Luna — Warm & Breathy",
        description="Cozy athletic streamer tone: warm, smooth, confident anime girl voice.",
        target_pitch_hz=248.0,
        pitch_semitones=6.0,
        formant_ratio=1.18,
        pitch_range_factor=1.12,
        warmth_cut_db=-2.8,
        air_boost_db=2.4,
        presence_boost_db=2.0,
        tts_voice="en-US-AvaNeural",
        tts_pitch="+10Hz",
        tts_rate="+4%",
    ),
    "kawaii": VoicePreset(
        id="kawaii",
        name="Kawaii Bright",
        description="High-energy classic cute anime VTuber voice with crisp sparkle.",
        target_pitch_hz=288.0,
        pitch_semitones=8.5,
        formant_ratio=1.24,
        pitch_range_factor=1.22,
        warmth_cut_db=-3.5,
        air_boost_db=3.0,
        presence_boost_db=2.6,
        tts_voice="en-US-AnaNeural",
        tts_pitch="+8Hz",
        tts_rate="+6%",
    ),
    "oneesan": VoicePreset(
        id="oneesan",
        name="Cool Onee-san",
        description="Mature, smooth, husky-sweet anime voice with relaxed cadence.",
        target_pitch_hz=218.0,
        pitch_semitones=4.0,
        formant_ratio=1.13,
        pitch_range_factor=1.05,
        warmth_cut_db=-1.8,
        air_boost_db=1.8,
        presence_boost_db=1.4,
        tts_voice="en-US-EmmaNeural",
        tts_pitch="+4Hz",
        tts_rate="-2%",
    ),
    "whisper": VoicePreset(
        id="whisper",
        name="Soft Cozy Streamer",
        description="Gentle late-night stream voice with airy treble shimmer.",
        target_pitch_hz=258.0,
        pitch_semitones=6.5,
        formant_ratio=1.17,
        pitch_range_factor=1.08,
        warmth_cut_db=-3.0,
        air_boost_db=3.6,
        presence_boost_db=1.5,
        tts_voice="ja-JP-NanamiNeural",
        tts_pitch="+12Hz",
        tts_rate="+2%",
    ),
    "original": VoicePreset(
        id="original",
        name="Original Voice",
        description="Bypass voice conversion (clean broadcast leveling only).",
        target_pitch_hz=0.0,
        pitch_semitones=0.0,
        formant_ratio=1.0,
        pitch_range_factor=1.0,
        warmth_cut_db=0.0,
        air_boost_db=0.0,
        presence_boost_db=0.0,
        tts_voice="en-US-AvaNeural",
        tts_pitch="+0Hz",
        tts_rate="+0%",
    ),
}


def extract_wav_mono(input_path: str, wav_path: str, sample_rate: int = 48000) -> None:
    """Extract clean mono float WAV from any iPhone video (.mov/.mp4) or audio file."""
    cmd = [
        "ffmpeg",
        "-y",
        "-i",
        str(input_path),
        "-vn",
        "-ac",
        "1",
        "-ar",
        str(sample_rate),
        "-c:a",
        "pcm_f32le",
        str(wav_path),
    ]
    res = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    if res.returncode != 0:
        raise RuntimeError(f"FFmpeg audio extraction failed: {res.stderr[-400:]}")


def _biquad_peaking(fs: float, f0: float, q: float, gain_db: float) -> Tuple[np.ndarray, np.ndarray]:
    if abs(gain_db) < 1e-3:
        return np.array([1.0]), np.array([1.0])
    a = 10.0 ** (gain_db / 40.0)
    w0 = 2.0 * math.pi * f0 / fs
    alpha = math.sin(w0) / (2.0 * q)
    b0 = 1.0 + alpha * a
    b1 = -2.0 * math.cos(w0)
    b2 = 1.0 - alpha * a
    a0 = 1.0 + alpha / a
    a1 = -2.0 * math.cos(w0)
    a2 = 1.0 - alpha / a
    return np.array([b0, b1, b2]) / a0, np.array([1.0, a1 / a0, a2 / a0])


def _biquad_highshelf(fs: float, f0: float, q: float, gain_db: float) -> Tuple[np.ndarray, np.ndarray]:
    if abs(gain_db) < 1e-3:
        return np.array([1.0]), np.array([1.0])
    a = 10.0 ** (gain_db / 40.0)
    w0 = 2.0 * math.pi * f0 / fs
    cos_w0 = math.cos(w0)
    alpha = math.sin(w0) / (2.0 * q)
    two_sqrt_a_alpha = 2.0 * math.sqrt(a) * alpha
    b0 = a * ((a + 1) + (a - 1) * cos_w0 + two_sqrt_a_alpha)
    b1 = -2 * a * ((a - 1) + (a + 1) * cos_w0)
    b2 = a * ((a + 1) + (a - 1) * cos_w0 - two_sqrt_a_alpha)
    a0 = (a + 1) - (a - 1) * cos_w0 + two_sqrt_a_alpha
    a1 = 2 * ((a - 1) - (a + 1) * cos_w0)
    a2 = (a + 1) - (a - 1) * cos_w0 - two_sqrt_a_alpha
    return np.array([b0, b1, b2]) / a0, np.array([1.0, a1 / a0, a2 / a0])


def apply_anime_vocal_polish(
    samples: np.ndarray,
    fs: int,
    warmth_cut_db: float,
    presence_boost_db: float,
    air_boost_db: float,
) -> np.ndarray:
    """Apply clean broadcast vocal EQ and gentle soft-knee compression."""
    y = samples.astype(np.float64)

    # 1. Remove low rumble & chest mud below 110 Hz
    sos_hp = signal.butter(2, 110.0, btype="highpass", fs=fs, output="sos")
    y = signal.sosfilt(sos_hp, y)

    # 2. Gentle chestiness reduction around 300 Hz
    b, a = _biquad_peaking(fs, 300.0, 1.1, warmth_cut_db)
    y = signal.lfilter(b, a, y)

    # 3. Vocal presence clarity at 4.2 kHz
    b, a = _biquad_peaking(fs, 4200.0, 1.0, presence_boost_db)
    y = signal.lfilter(b, a, y)

    # 4. Silky breathy air shelf at 8.5 kHz
    b, a = _biquad_highshelf(fs, 8500.0, 0.707, air_boost_db)
    y = signal.lfilter(b, a, y)

    # 5. Gentle RMS-following soft compression + peak normalization (-1.2 dBFS)
    rms = np.sqrt(np.mean(y * y) + 1e-12)
    if rms > 1e-6:
        y = y / rms * 0.14
    y = np.tanh(y * 1.15) / 1.15
    peak = np.max(np.abs(y)) + 1e-9
    target_peak = 0.87
    if peak > target_peak:
        y = y * (target_peak / peak)
    return y.astype(np.float32)


def measure_median_pitch(sound: parselmouth.Sound) -> Optional[float]:
    """Estimate speaker's natural median F0 in Hz."""
    pitch = call(sound, "To Pitch", 0.0, 65.0, 580.0)
    median_f0 = call(pitch, "Get quantile", 0.0, 0.0, 0.5, "Hertz")
    if median_f0 is None or math.isnan(median_f0) or median_f0 <= 0:
        return None
    return float(median_f0)


def convert_voice_file(
    input_path: str,
    output_path: str,
    preset_id: str = "luna",
    pitch_semitones: Optional[float] = None,
    formant_ratio: Optional[float] = None,
    pitch_range_factor: Optional[float] = None,
    auto_calibrate: bool = True,
    air_boost_db: Optional[float] = None,
    dry_wet: float = 1.0,
) -> Dict[str, object]:
    """
    Convert any speech audio/video file into an anime girl voice WAV.
    Returns analysis metadata (input median F0, target F0, applied formant ratio, duration).
    """
    preset = VOICE_PRESETS.get(preset_id, VOICE_PRESETS["luna"])
    sample_rate = 48000

    with tempfile.TemporaryDirectory(prefix="luna_vc_") as tmpdir:
        raw_wav = os.path.join(tmpdir, "raw.wav")
        extract_wav_mono(input_path, raw_wav, sample_rate=sample_rate)

        sound = parselmouth.Sound(raw_wav)
        duration = float(sound.get_total_duration())
        in_f0 = measure_median_pitch(sound)

        if preset.id == "original" and pitch_semitones is None and formant_ratio is None:
            out_samples = sound.values[0].astype(np.float32)
            sf.write(output_path, out_samples, sample_rate, subtype="PCM_16")
            return {
                "preset": preset.id,
                "duration_sec": round(duration, 2),
                "input_pitch_hz": round(in_f0, 1) if in_f0 else None,
                "output_pitch_hz": round(in_f0, 1) if in_f0 else None,
                "formant_ratio": 1.0,
            }

        eff_formant = float(formant_ratio if formant_ratio is not None else preset.formant_ratio)
        eff_formant = max(0.75, min(1.45, eff_formant))
        eff_range = float(pitch_range_factor if pitch_range_factor is not None else preset.pitch_range_factor)
        eff_air = float(air_boost_db if air_boost_db is not None else preset.air_boost_db)

        # Compute target median F0 cleanly
        if pitch_semitones is not None and not auto_calibrate:
            semis = max(-12.0, min(14.0, float(pitch_semitones)))
            base_f0 = in_f0 if in_f0 else 160.0
            target_f0 = base_f0 * (2.0 ** (semis / 12.0))
        elif pitch_semitones is not None and auto_calibrate:
            # Fine offset relative to preset target pitch
            offset_semis = float(pitch_semitones) - preset.pitch_semitones
            target_f0 = preset.target_pitch_hz * (2.0 ** (offset_semis / 12.0))
        else:
            target_f0 = preset.target_pitch_hz if preset.target_pitch_hz > 0 else (in_f0 or 240.0)

        target_f0 = max(95.0, min(420.0, target_f0))

        # Apply Praat Change gender (independent formant scaling + PSOLA pitch shifting)
        # Signature: Change gender: min_pitch, max_pitch, formant_shift_ratio, new_pitch_median, pitch_range_factor, duration_factor
        converted = call(
            sound,
            "Change gender",
            65.0,
            580.0,
            eff_formant,
            target_f0,
            eff_range,
            1.0,
        )

        wet = converted.values[0].astype(np.float32)
        dry = sound.values[0].astype(np.float32)

        # Align sample lengths if Praat trims/pads by a few samples
        min_len = min(len(wet), len(dry))
        wet = wet[:min_len]
        dry = dry[:min_len]

        wet = apply_anime_vocal_polish(
            wet,
            fs=sample_rate,
            warmth_cut_db=preset.warmth_cut_db,
            presence_boost_db=preset.presence_boost_db,
            air_boost_db=eff_air,
        )

        mix = max(0.0, min(1.0, float(dry_wet)))
        final_samples = (mix * wet + (1.0 - mix) * dry).astype(np.float32)

        # Normalize safety peak
        peak = float(np.max(np.abs(final_samples)) + 1e-9)
        if peak > 0.92:
            final_samples = final_samples * (0.92 / peak)

        Path(output_path).parent.mkdir(parents=True, exist_ok=True)
        sf.write(output_path, final_samples, sample_rate, subtype="PCM_16")

        out_sound = parselmouth.Sound(output_path)
        out_f0 = measure_median_pitch(out_sound)

        return {
            "preset": preset.id,
            "duration_sec": round(duration, 2),
            "input_pitch_hz": round(in_f0, 1) if in_f0 else None,
            "output_pitch_hz": round(out_f0, 1) if out_f0 else round(target_f0, 1),
            "target_pitch_hz": round(target_f0, 1),
            "formant_ratio": round(eff_formant, 3),
        }


async def _generate_tts_async(
    text: str,
    mp3_path: str,
    voice: str,
    pitch: str,
    rate: str,
) -> None:
    communicate = edge_tts.Communicate(text=text, voice=voice, pitch=pitch, rate=rate)
    await communicate.save(mp3_path)


def generate_anime_tts(
    text: str,
    output_wav: str,
    preset_id: str = "luna",
    polish_with_praat: bool = True,
) -> Dict[str, object]:
    """Generate a neural anime girl voice sample using Edge-TTS + optional Luna vocal polish."""
    preset = VOICE_PRESETS.get(preset_id, VOICE_PRESETS["luna"])
    with tempfile.TemporaryDirectory(prefix="luna_tts_") as tmpdir:
        raw_mp3 = os.path.join(tmpdir, "tts.mp3")
        asyncio.run(
            _generate_tts_async(
                text=text,
                mp3_path=raw_mp3,
                voice=preset.tts_voice,
                pitch=preset.tts_pitch,
                rate=preset.tts_rate,
            )
        )
        if polish_with_praat:
            # Subtle formant brightening (1.07x) + warm studio polish on top of neural TTS
            return convert_voice_file(
                input_path=raw_mp3,
                output_path=output_wav,
                preset_id=preset_id,
                formant_ratio=1.08,
                pitch_range_factor=1.06,
                auto_calibrate=True,
            )
        extract_wav_mono(raw_mp3, output_wav, sample_rate=48000)
        return {"preset": preset.id, "tts_voice": preset.tts_voice}


def main() -> None:
    parser = argparse.ArgumentParser(description="Luna AI VTuber Voice Changer CLI")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_vc = sub.add_parser("convert", help="Convert speech in an audio/video file to an anime voice")
    p_vc.add_argument("input", help="Input audio or iPhone video (.mov/.mp4/.wav/.m4a)")
    p_vc.add_argument("output", help="Output WAV file")
    p_vc.add_argument("--preset", default="luna", choices=list(VOICE_PRESETS.keys()))
    p_vc.add_argument("--pitch", type=float, default=None, help="Manual pitch shift in semitones")
    p_vc.add_argument("--formant", type=float, default=None, help="Formant shift ratio (e.g. 1.18)")
    p_vc.add_argument("--no-auto", action="store_true", help="Disable auto F0 target calibration")

    p_tts = sub.add_parser("tts", help="Generate anime girl voice audio from text")
    p_tts.add_argument("text", help="Text to speak")
    p_tts.add_argument("output", help="Output WAV file")
    p_tts.add_argument("--preset", default="luna", choices=list(VOICE_PRESETS.keys()))

    args = parser.parse_args()
    if args.cmd == "convert":
        info = convert_voice_file(
            input_path=args.input,
            output_path=args.output,
            preset_id=args.preset,
            pitch_semitones=args.pitch,
            formant_ratio=args.formant,
            auto_calibrate=not args.no_auto,
        )
        print("Converted successfully:", info)
    elif args.cmd == "tts":
        info = generate_anime_tts(args.text, args.output, preset_id=args.preset)
        print("Generated TTS successfully:", info)


if __name__ == "__main__":
    main()
