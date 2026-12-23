from __future__ import annotations

import os
from pathlib import Path
import shutil
import struct
import subprocess
import tempfile
import time
from threading import Event
from types import SimpleNamespace
import unittest

from narriflow_media.file_source_runtime import NativeFileRuntime


def top_level_atoms(path: Path):
    atoms, data, offset = [], path.read_bytes(), 0
    while offset + 8 <= len(data):
        size, kind = struct.unpack(">I4s", data[offset:offset + 8])
        if size == 1:
            size = struct.unpack(">Q", data[offset + 8:offset + 16])[0]
        atoms.append(kind.decode())
        if size == 0:
            break
        offset += size
    return atoms


@unittest.skipUnless(shutil.which("ffmpeg"), "ffmpeg is not installed")
class ServiceSourceRemuxTests(unittest.IsolatedAsyncioTestCase):
    async def test_a_fragmented_download_becomes_a_regular_mp4_with_its_index_first(self):
        with tempfile.TemporaryDirectory() as directory:
            work = Path(directory)
            fragmented = work / "original.bin"
            # The shape the download service delivers: empty moov, then moof/mdat fragments.
            subprocess.run(["ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc=size=320x240:rate=25",
                            "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=44100", "-t", "6", "-c:v", "libx264", "-g", "25",
                            "-c:a", "aac", "-movflags", "frag_keyframe+empty_moov", "-f", "mp4", str(fragmented)], check=True)
            self.assertIn("moof", top_level_atoms(fragmented))
            starts = []
            session = SimpleNamespace(assert_live=lambda: None, remaining_seconds=120, on_process_start=starts.append, cancel_event=Event())
            output = await NativeFileRuntime(session).remux_faststart(fragmented, work, timeout=60)
            atoms = top_level_atoms(output)
            self.assertEqual(output.name, "original.mp4")
            self.assertNotIn("moof", atoms)
            self.assertLess(atoms.index("moov"), atoms.index("mdat"))
            self.assertFalse(fragmented.exists())
            self.assertEqual(len(starts), 1)
            streams = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "stream=codec_type", "-of", "csv=p=0", str(output)],
                                     capture_output=True, text=True, check=True).stdout.split()
            self.assertEqual(sorted(streams), ["audio", "video"])

    async def test_a_real_file_whose_picture_stops_before_its_sound_is_told_by_its_stream_ends(self):
        from narriflow_media.fetch import SourceFetchFailure, verify_stream_ends
        with tempfile.TemporaryDirectory() as directory:
            session = SimpleNamespace(assert_live=lambda: None, remaining_seconds=120, on_process_start=lambda pid: None, cancel_event=Event())
            runtime = NativeFileRuntime(session)
            for picture_seconds, whole in [(10, True), (6, False)]:
                work = Path(directory) / str(picture_seconds)
                work.mkdir()
                delivered = work / "original.bin"
                subprocess.run(["ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", f"testsrc=size=320x240:rate=25:duration={picture_seconds}",
                                "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=44100:duration=10", "-c:v", "libx264", "-g", "25",
                                "-c:a", "aac", "-movflags", "frag_keyframe+empty_moov", "-f", "mp4", str(delivered)], check=True)
                probe = await runtime.probe(await runtime.remux_faststart(delivered, work, timeout=60))
                self.assertAlmostEqual(probe["durationSec"], 10, delta=0.1)
                if whole:
                    verify_stream_ends(probe)
                else:
                    with self.assertRaisesRegex(SourceFetchFailure, "source_audio_video_mismatch"):
                        verify_stream_ends(probe)

    async def test_an_unreadable_download_is_a_retryable_failure_that_leaves_no_output(self):
        from narriflow_media.fetch import SourceFetchFailure
        with tempfile.TemporaryDirectory() as directory:
            work = Path(directory)
            broken = work / "original.bin"
            broken.write_bytes(b"not a video")
            session = SimpleNamespace(assert_live=lambda: None, remaining_seconds=60, on_process_start=lambda pid: None, cancel_event=Event())
            with self.assertRaises(SourceFetchFailure) as failure:
                await NativeFileRuntime(session).remux_faststart(broken, work, timeout=60)
            self.assertEqual((failure.exception.code, failure.exception.retryable), ("source_download_failed", True))
            self.assertFalse((work / "original.mp4").exists())

    async def test_a_stalled_remux_stops_at_its_own_limit(self):
        from narriflow_media.fetch import SourceFetchFailure
        with tempfile.TemporaryDirectory() as directory:
            work = Path(directory)
            stalled = work / "original.bin"
            # Nothing ever writes to the pipe, so FFmpeg waits for its first byte.
            os.mkfifo(stalled)
            session = SimpleNamespace(assert_live=lambda: None, remaining_seconds=15, on_process_start=lambda pid: None, cancel_event=Event())
            started = time.monotonic()
            with self.assertRaises(SourceFetchFailure) as failure:
                await NativeFileRuntime(session).remux_faststart(stalled, work, timeout=1)
            self.assertLess(time.monotonic() - started, 10)
            self.assertEqual((failure.exception.code, failure.exception.retryable), ("source_download_failed", True))


if __name__ == "__main__":
    unittest.main()
