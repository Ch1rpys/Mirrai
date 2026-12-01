#!/usr/bin/env python3
"""The local voice-clone worker (B7.7).

The Node side starts this once per persona and talks to it over JSON
lines on stdin/stdout: one request per line, one reply per line. The
model and the reference prompt stay loaded, which is what makes the
second and later sentences fast; spawning Python per sentence would pay
the model load every time.

Requests:
    {"id": 1, "cmd": "prepare", "refs": [wav paths]}
    {"id": 2, "cmd": "synth", "text": "...", "refs": [wav paths], "speed": 1.0}

Replies:
    {"id": 1, "ok": true}
    {"id": 2, "ok": true, "sample_rate": 24000, "audio_wav_b64": "..."}
    {"id": 2, "ok": false, "error": "..."}

The reference prompt is cached by the digest of the reference bytes, so
a persona whose clips did not change never rebuilds it.

This file is part of the bundled voice runtime; it is also runnable from
a development environment with qwen-tts installed. It never touches the
network: the model is loaded from the path Node passes in.
"""

from __future__ import annotations

import base64
import glob
import hashlib
import io
import json
import os
import shutil
import sys
import tempfile
import traceback
import wave

MODEL_DIR = sys.argv[1] if len(sys.argv) > 1 else ""
DEVICE = os.environ.get("MIRRAI_VOICE_DEVICE", "auto")
MAX_TEXT = int(os.environ.get("MIRRAI_VOICE_MAX_TEXT", "500"))
BACKEND = os.environ.get("MIRRAI_VOICE_BACKEND", "auto")


def _device() -> str:
    if DEVICE in ("cpu", "mps", "cuda"):
        return DEVICE
    try:
        import torch

        if torch.cuda.is_available():
            return "cuda"
        if getattr(torch.backends, "mps", None) and torch.backends.mps.is_available():
            return "mps"
    except Exception:
        pass
    return "cpu"


def _dtype(device: str):
    import torch

    if device == "cuda":
        return torch.bfloat16
    if device == "mps":
        # float16 on MPS produces NaNs in this model; bfloat16 works on
        # macOS 14+ and matches the CUDA path.
        return torch.bfloat16
    return torch.float32


def _read_wav(path: str):
    """Reads one 16 kHz mono WAV as (numpy float32 array, sample rate)."""
    import numpy as np

    with wave.open(path, "rb") as handle:
        sample_rate = handle.getframerate()
        channels = handle.getnchannels()
        width = handle.getsampwidth()
        frames = handle.readframes(handle.getnframes())
    if width != 2:
        raise ValueError("reference WAV must be 16-bit PCM")
    audio = np.frombuffer(frames, dtype="<i2").astype("float32") / 32768.0
    if channels > 1:
        audio = audio.reshape(-1, channels).mean(axis=1)
    return audio, sample_rate


def _write_wav_bytes(audio, sample_rate: int) -> bytes:
    import numpy as np

    clipped = np.clip(audio, -1.0, 1.0)
    pcm = (clipped * 32767.0).astype("<i2").tobytes()
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as handle:
        handle.setnchannels(1)
        handle.setsampwidth(2)
        handle.setframerate(int(sample_rate))
        handle.writeframes(pcm)
    return buffer.getvalue()


def _concat_refs(paths: list[str]):
    """One reference waveform: clips joined with 0.3 s of silence."""
    import numpy as np

    pieces = []
    sample_rate = 16000
    for path in paths:
        audio, rate = _read_wav(path)
        if rate != sample_rate:
            # The Node side converts every clip to 16 kHz mono already.
            raise ValueError(f"reference WAV must be 16 kHz, got {rate}")
        pieces.append(audio)
    if not pieces:
        raise ValueError("no reference clips")
    silence = np.zeros(int(sample_rate * 0.3), dtype="float32")
    joined = pieces[0]
    for piece in pieces[1:]:
        joined = np.concatenate([joined, silence, piece])
    return joined, sample_rate


class Worker:
    def __init__(self, model_dir: str):
        if not model_dir or not os.path.isdir(model_dir):
            raise SystemExit(f"model directory not found: {model_dir}")
        import torch
        from qwen_tts import Qwen3TTSModel

        device = _device()
        self.model = Qwen3TTSModel.from_pretrained(
            model_dir,
            device_map=device,
            dtype=_dtype(device),
            attn_implementation="sdpa",
        )
        self.device = device
        self._prompt = None
        self._prompt_key = None
        self._torch = torch

    def _prompt_for(self, refs: list[str], ref_text: str):
        digest = hashlib.sha256()
        for path in refs:
            with open(path, "rb") as handle:
                while True:
                    chunk = handle.read(1024 * 1024)
                    if not chunk:
                        break
                    digest.update(chunk)
        digest.update(b"\x00")
        digest.update((ref_text or "").encode("utf-8"))
        key = digest.hexdigest()
        if self._prompt is not None and self._prompt_key == key:
            return self._prompt
        audio, sample_rate = _concat_refs(refs)
        self._prompt = self.model.create_voice_clone_prompt(
            ref_audio=(audio, sample_rate),
            ref_text=ref_text or None,
            x_vector_only_mode=not bool(ref_text),
        )
        self._prompt_key = key
        return self._prompt

    def prepare(self, refs: list[str], ref_text: str) -> None:
        if not refs:
            raise ValueError("no reference clips")
        self._prompt_for(refs, ref_text)

    def synth(self, text: str, refs: list[str], ref_text: str, speed: float) -> tuple[bytes, int]:
        prompt = self._prompt_for(refs, ref_text)
        if not text:
            raise ValueError("empty text")
        text = text[:MAX_TEXT]
        # The qwen-tts API takes a speed scale via the generated length;
        # this version exposes no speed argument, so prosody keeps its
        # measured rate only when the caller prepared the text. The value
        # is accepted for the interface and clamped here.
        _ = max(0.5, min(2.0, float(speed or 1.0)))
        wavs, sample_rate = self.model.generate_voice_clone(
            text=text,
            language="Chinese",
            voice_clone_prompt=prompt,
        )
        if not wavs:
            raise ValueError("the model returned no audio")
        return _write_wav_bytes(wavs[0], sample_rate), int(sample_rate)



def _mlx_available() -> bool:
    try:
        import mlx_audio  # noqa: F401
        return True
    except Exception:
        return False


class MlxWorker:
    """The same protocol over mlx-audio's Qwen3-TTS port.

    MLX runs on the Apple GPU, where the same model synthesises a short
    sentence roughly twice as fast as the PyTorch/MPS path. The reference
    prompt is not reusable through mlx-audio's public API, so the joined
    reference file is cached on disk and passed on every call; that is
    still one cheap local read per sentence.
    """

    def __init__(self, model_dir: str):
        from mlx_audio.tts.utils import load_model

        if not model_dir or not os.path.isdir(model_dir):
            raise SystemExit(f"model directory not found: {model_dir}")
        self.model = load_model(model_dir)
        self._ref_path = None
        self._ref_key = None
        self._work = tempfile.mkdtemp(prefix="mirrai-mlx-voice-")

    def _reference_path(self, refs: list[str], ref_text: str) -> str:
        digest = hashlib.sha256()
        for path in refs:
            with open(path, "rb") as handle:
                while True:
                    chunk = handle.read(1024 * 1024)
                    if not chunk:
                        break
                    digest.update(chunk)
        digest.update(b"\x00")
        digest.update((ref_text or "").encode("utf-8"))
        key = digest.hexdigest()
        if self._ref_path and self._ref_key == key:
            return self._ref_path
        audio, sample_rate = _concat_refs(refs)
        target = os.path.join(self._work, "reference.wav")
        with wave.open(target, "wb") as handle:
            handle.setnchannels(1)
            handle.setsampwidth(2)
            handle.setframerate(int(sample_rate))
            import numpy as np

            pcm = (np.clip(audio, -1.0, 1.0) * 32767.0).astype("<i2").tobytes()
            handle.writeframes(pcm)
        self._ref_path = target
        self._ref_key = key
        return target

    def prepare(self, refs: list[str], ref_text: str) -> None:
        if not refs:
            raise ValueError("no reference clips")
        self._reference_path(refs, ref_text)

    def synth(self, text: str, refs: list[str], ref_text: str, speed: float) -> tuple[bytes, int]:
        from mlx_audio.tts.generate import generate_audio
        import soundfile as sf

        if not text:
            raise ValueError("empty text")
        ref_path = self._reference_path(refs, ref_text)
        out_dir = tempfile.mkdtemp(prefix="mirrai-mlx-out-")
        try:
            generate_audio(
                text=text[:MAX_TEXT],
                model=self.model,
                ref_audio=ref_path,
                ref_text=ref_text or None,
                lang_code="zh",
                speed=max(0.5, min(2.0, float(speed or 1.0))),
                output_path=out_dir,
                file_prefix="out",
                audio_format="wav",
                save=True,
                verbose=False,
            )
            files = sorted(glob.glob(os.path.join(out_dir, "out*.wav")))
            if not files:
                raise ValueError("the model returned no audio")
            audio, sample_rate = sf.read(files[-1], dtype="float32", always_2d=False)
            return _write_wav_bytes(audio, sample_rate), int(sample_rate)
        finally:
            shutil.rmtree(out_dir, ignore_errors=True)


def _pick_worker(model_dir: str):
    if BACKEND == "torch":
        return Worker(model_dir)
    if BACKEND == "mlx":
        if not _mlx_available():
            raise SystemExit("MIRRAI_VOICE_BACKEND=mlx but mlx-audio is not installed")
        return MlxWorker(model_dir)
    if _mlx_available() and sys.platform == "darwin":
        try:
            return MlxWorker(model_dir)
        except Exception:
            traceback.print_exc(file=sys.stderr)
    return Worker(model_dir)

def main() -> None:
    worker = _pick_worker(MODEL_DIR)
    sys.stdout.write(json.dumps({"id": 0, "ok": True, "ready": True}) + "\n")
    sys.stdout.flush()
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        request = {}
        try:
            request = json.loads(line)
            request_id = request.get("id")
            command = request.get("cmd")
            refs = [str(path) for path in request.get("refs") or []]
            ref_text = str(request.get("ref_text") or "")
            if command == "prepare":
                worker.prepare(refs, ref_text)
                reply = {"id": request_id, "ok": True}
            elif command == "synth":
                audio, rate = worker.synth(
                    str(request.get("text") or ""),
                    refs,
                    ref_text,
                    float(request.get("speed") or 1.0),
                )
                reply = {
                    "id": request_id,
                    "ok": True,
                    "sample_rate": rate,
                    "audio_wav_b64": base64.b64encode(audio).decode("ascii"),
                }
            elif command == "shutdown":
                reply = {"id": request_id, "ok": True}
                sys.stdout.write(json.dumps(reply) + "\n")
                sys.stdout.flush()
                return
            else:
                raise ValueError(f"unknown command: {command}")
        except Exception as error:  # noqa: BLE001 - reported to the caller, not raised
            reply = {
                "id": request.get("id"),
                "ok": False,
                "error": f"{type(error).__name__}: {error}",
            }
            traceback.print_exc(file=sys.stderr)
        sys.stdout.write(json.dumps(reply) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()
