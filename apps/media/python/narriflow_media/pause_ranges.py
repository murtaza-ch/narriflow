"""Pause Ranges of one audio file: where nobody speaks and nothing loud plays.

Run as `python -I pause_ranges.py` with `{"audioPath": ...}` on stdin; prints
`{"pauseRanges": [gap, length, ...]}` (whole centiseconds, the run-length
encoding of `encodePauseRanges` in packages/validators/src/clip-cleanup.ts), or
`{"pauseRanges": null}` past the interval cap. Any failure exits non-zero.

Speech is Silero VAD 6.3 on ONNX Runtime and numpy only: FFmpeg streams 16 kHz
mono PCM, so memory stays flat on a three-hour source, and the segmentation is
`silero_vad.get_speech_timestamps(threshold=0.5, min_speech_duration_ms=60,
min_silence_duration_ms=60, speech_pad_ms=0)`. Spike 0 S0.4 measured exact
parity with the silero-vad package (`.scratch/cleanup-vs-opus/spike0`).

A Pause Range is a non-speech run of at least 0.2 s (PAUSE_RANGE_MIN_SEC in
packages/validators/src/speech-cleanup-pauses.ts). A run of at least 0.3 s whose
median 10 ms level is above the source's median speech level minus 15 dB is
loud non-speech (a music bed, an untagged laugh) and is not a Pause Range.

Self-contained (stdlib, numpy, onnxruntime): `-I` keeps PYTHONPATH and the
script directory off sys.path.

The model is `silero_vad/data/silero_vad_16k_sequence.onnx` from the silero-vad
6.3 wheel (MIT, https://github.com/snakers4/silero-vad): one call scores a whole
chunk of 32 ms windows. Its SHA-256 is checked before it loads.
"""
from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys

MODEL_PATH = Path(__file__).resolve().parent / "models" / "silero_vad_16k_sequence.onnx"
MODEL_SHA256 = "b8918bcf4e9e13870dd43a6eda22ab4faaa0afcb22b9c7cd6bc85900d30cffca"

SAMPLE_RATE = 16_000
WINDOW = 512            # samples per VAD score (32 ms)
CONTEXT = 64            # samples of the previous window each score also sees
CHUNK_WINDOWS = 1024    # windows per model call (32.8 s of audio)
THRESHOLD, NEG_THRESHOLD = 0.5, 0.35
MIN_SPEECH = SAMPLE_RATE * 60 // 1000
MIN_SILENCE = SAMPLE_RATE * 60 // 1000

FRAME = SAMPLE_RATE // 100   # 10 ms level frames, one per centisecond
PAUSE_MIN_CS = 20
LOUD_MIN_CS = 30
LOUD_BELOW_SPEECH_DB = 15
MAX_INTERVALS = 8_000        # PAUSE_RANGES_MAX_INTERVALS
MAX_VALUE = 8_640_000        # 24 hours in centiseconds


def load_model():
    import numpy as np
    import onnxruntime as ort
    data = MODEL_PATH.read_bytes()
    if hashlib.sha256(data).hexdigest() != MODEL_SHA256:
        raise ValueError("pause_ranges_model_invalid")
    options = ort.SessionOptions()
    options.inter_op_num_threads = 1
    options.intra_op_num_threads = 1
    return np, ort.InferenceSession(data, sess_options=options, providers=["CPUExecutionProvider"])


def pcm_chunks(path: str, chunk_samples: int):
    """Mono 16 kHz s16le samples as FFmpeg decodes them, in full chunks except the last."""
    ffmpeg = os.environ.get("FFMPEG_PATH") or "ffmpeg"
    process = subprocess.Popen([ffmpeg, "-nostdin", "-hide_banner", "-v", "error", "-i", path, "-vn", "-map", "0:a:0",
                                "-ac", "1", "-ar", str(SAMPLE_RATE), "-f", "s16le", "-"],
                               stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    try:
        pending = b""
        while True:
            data = process.stdout.read(chunk_samples * 2 - len(pending))
            if not data:
                break
            pending += data
            if len(pending) == chunk_samples * 2:
                yield pending
                pending = b""
        if process.wait() != 0:
            raise ValueError("pause_ranges_decode_failed")
        if len(pending) >= 2:
            yield pending[:len(pending) // 2 * 2]
    finally:
        if process.poll() is None:
            process.kill()
            process.wait()


def measure(path: str):
    """Speech segments as [start, end) sample indices, 10 ms dBFS levels and the sample count."""
    np, session = load_model()
    h = np.zeros((1, 1, 128), dtype=np.float32)
    c = np.zeros((1, 1, 128), dtype=np.float32)
    context = np.zeros(CONTEXT, dtype=np.float32)
    levels, level_carry = [], np.zeros(0, dtype=np.float32)
    speech, triggered, start, temp_end, index, total = [], False, 0, 0, 0, 0
    for raw in pcm_chunks(path, CHUNK_WINDOWS * WINDOW):
        x = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0
        total += len(x)
        # Levels: RMS dBFS of each whole 10 ms frame, rounded to 0.1 dB.
        framed = np.concatenate([level_carry, x])
        whole = len(framed) // FRAME * FRAME
        level_carry = framed[whole:]
        rms = np.sqrt(np.mean(framed[:whole].astype(np.float64).reshape(-1, FRAME) ** 2, axis=1) + 1e-12)
        levels.append(np.round(20 * np.log10(rms + 1e-9), 1))
        # Speech probability per 32 ms window; the last chunk is zero-padded.
        n = -(-len(x) // WINDOW)
        frames = np.pad(x, (0, n * WINDOW - len(x))).reshape(n, WINDOW)
        with_context = np.concatenate([np.concatenate([context[None, :], frames[:-1, -CONTEXT:]], axis=0), frames], axis=1)
        context = frames[-1, -CONTEXT:].copy()
        probabilities, h, c = session.run(None, {"input": with_context, "h": h, "c": c})
        for probability in probabilities:
            current = WINDOW * index
            index += 1
            if probability >= THRESHOLD and temp_end:
                temp_end = 0
            if probability >= THRESHOLD and not triggered:
                triggered, start = True, current
                continue
            if probability < NEG_THRESHOLD and triggered:
                if not temp_end:
                    temp_end = current
                if current - temp_end < MIN_SILENCE:
                    continue
                if temp_end - start > MIN_SPEECH:
                    speech.append((start, temp_end))
                triggered, temp_end = False, 0
    if total == 0:
        raise ValueError("pause_ranges_no_audio")
    if triggered and total - start > MIN_SPEECH:
        speech.append((start, total))
    return speech, np.concatenate(levels), total


def pause_ranges(speech, levels, total):
    """Non-speech runs of at least 0.2 s without loud non-speech, as whole centiseconds."""
    import numpy as np
    runs, cursor = [], 0
    for start, end in [*speech, (total, total)]:
        first, last = -(-cursor // FRAME), start // FRAME   # shrink onto the centisecond grid
        if last - first >= PAUSE_MIN_CS:
            runs.append((first, last))
        cursor = max(cursor, end)
    in_speech = np.zeros(len(levels), dtype=bool)
    for start, end in speech:
        in_speech[(2 * start + FRAME) // (2 * FRAME):(2 * end + FRAME) // (2 * FRAME)] = True
    speech_levels = levels[in_speech]
    speech_db = float(np.partition(speech_levels, len(speech_levels) // 2)[len(speech_levels) // 2]) if len(speech_levels) else -100.0

    def loud(first, last):
        run = levels[first:last]
        return last - first >= LOUD_MIN_CS and len(run) > 0 and float(np.partition(run, len(run) // 2)[len(run) // 2]) > speech_db - LOUD_BELOW_SPEECH_DB
    return [run for run in runs if not loud(*run)]


def encode(ranges):
    """`encodePauseRanges` on sorted, disjoint whole-centisecond ranges; None past the caps."""
    encoded, cursor = [], 0
    for first, last in ranges:
        encoded += [first - cursor, last - first]
        cursor = last
    if len(encoded) // 2 > MAX_INTERVALS or any(value > MAX_VALUE for value in encoded):
        return None
    return encoded


def main():
    request = json.loads(sys.stdin.buffer.read(8192).decode("utf-8"))
    if not isinstance(request, dict) or set(request) != {"audioPath"}:
        raise ValueError("pause_ranges_input_invalid")
    path = request["audioPath"]
    if not isinstance(path, str) or not os.path.isabs(path) or "\0" in path or len(path) > 2048 or not os.path.isfile(path):
        raise ValueError("pause_ranges_input_invalid")
    speech, levels, total = measure(path)
    sys.stdout.write(json.dumps({"pauseRanges": encode(pause_ranges(speech, levels, total))}, separators=(",", ":")) + "\n")


if __name__ == "__main__":
    try:
        main()
    except Exception:
        print(json.dumps({"level": "error", "message": "pause_ranges_measurement_failed"}), file=sys.stderr)
        sys.exit(1)
