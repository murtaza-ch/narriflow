from __future__ import annotations

import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

import numpy as np

from narriflow_media import pause_ranges
from narriflow_media.pause_ranges import encode, pause_ranges as ranges_of

SCRIPT = Path(pause_ranges.__file__).resolve()


def levels(*runs):
    """10 ms dBFS frames from (frames, dB) runs."""
    return np.concatenate([np.full(frames, db, dtype=np.float64) for frames, db in runs])


class PauseRangeTests(unittest.TestCase):
    def test_non_speech_runs_of_a_fifth_of_a_second_without_loud_ones(self):
        # Speech 0–1 s, 3–4 s, 4.25–5 s at −20 dB; 6 s in all.
        speech = [(0, 16_000), (48_000, 64_000), (68_000, 80_000)]
        frames = levels((100, -20), (200, -30), (100, -20), (25, -30), (75, -20), (100, -60))
        # 1–3 s is loud (median −30 > −20 − 15) and long enough to matter: kept audio.
        # 4–4.25 s is as loud but shorter than 0.3 s: a pause. 5–6 s is quiet: a pause.
        self.assertEqual(ranges_of(speech, frames, 96_000), [(400, 425), (500, 600)])
        self.assertEqual(encode(ranges_of(speech, frames, 96_000)), [400, 25, 75, 100])

    def test_runs_shrink_onto_the_centisecond_grid_and_short_ones_are_dropped(self):
        frames = levels((100, -20), (20, -70), (80, -20), (100, -70))
        self.assertEqual(ranges_of([(0, 16_001), (19_200, 32_000)], frames, 48_000), [(200, 300)])
        self.assertEqual(ranges_of([(0, 16_001), (19_360, 32_000)], frames, 48_000), [(101, 121), (200, 300)])

    def test_no_speech_leaves_one_pause_unless_it_is_loud(self):
        self.assertEqual(ranges_of([], levels((300, -120)), 48_000), [(0, 300)])
        self.assertEqual(ranges_of([], levels((300, -40)), 48_000), [])

    def test_encoding_caps_match_the_validators(self):
        self.assertIsNone(encode([(index * 30, index * 30 + 20) for index in range(8_001)]))
        self.assertIsNone(encode([(0, 8_640_001)]))
        self.assertEqual(encode([]), [])

    def test_a_model_with_other_bytes_is_refused(self):
        with patch.object(pause_ranges, "MODEL_SHA256", "0" * 64), self.assertRaisesRegex(ValueError, "pause_ranges_model_invalid"):
            pause_ranges.load_model()


@unittest.skipUnless(shutil.which("ffmpeg"), "ffmpeg is not installed")
class PauseRangeProcessTests(unittest.TestCase):
    def run_script(self, request):
        return subprocess.run([sys.executable, "-I", str(SCRIPT)], input=json.dumps(request).encode(), capture_output=True, timeout=60)

    def test_streams_the_audio_through_the_model_in_an_isolated_interpreter(self):
        with tempfile.TemporaryDirectory() as directory:
            audio = Path(directory) / "silence.wav"
            subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "anullsrc=r=16000:cl=mono", "-t", "3", str(audio)], check=True)
            result = self.run_script({"audioPath": str(audio)})
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(json.loads(result.stdout), {"pauseRanges": [0, 300]})

    def test_undecodable_audio_or_a_bad_request_fails_without_output(self):
        with tempfile.TemporaryDirectory() as directory:
            audio = Path(directory) / "broken.m4a"
            audio.write_bytes(b"not audio")
            for request in ({"audioPath": str(audio)}, {"audioPath": "relative.m4a"}, {"audioPath": str(audio), "extra": 1}):
                with self.subTest(request=request):
                    result = self.run_script(request)
                    self.assertEqual(result.returncode, 1)
                    self.assertEqual(result.stdout, b"")


if __name__ == "__main__":
    unittest.main()
