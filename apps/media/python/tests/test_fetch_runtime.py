from __future__ import annotations

import io
import json
import os
import subprocess
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import tempfile
import threading
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import wave

from narriflow_media.fetch import SHARPER_TRANSFER_SECONDS, ProviderAccessBlocked, ResolvedSource, SourceFetchFailure
from narriflow_media.fetch_runtime import FORMAT_PREFERENCE, FORMAT_SORT, SHARPER_SORT, SHARPER_VIDEO, YtDlpSourceRuntime
from narriflow_media.manifest import YouTubeSource
from narriflow_media.proxy import bind_proxy_session


class NativeSourceRuntimeTests(unittest.IsolatedAsyncioTestCase):
    async def resolved(self, facts, *, max_source_seconds=3600, failure=None):
        class Runtime(YtDlpSourceRuntime):
            async def _yt_dlp(self, args, session):
                if failure is not None:
                    raise failure
                (work / "metadata.info.json").write_text(json.dumps({"id": source.media_id, "format_id": "18", "acodec": "aac", "vcodec": "h264", **facts}))
                return json.dumps(source.media_id).encode()
        source = YouTubeSource("_123456789-")
        with tempfile.TemporaryDirectory() as directory:
            work = Path(directory)
            runtime = Runtime(token_provider_url="http://127.0.0.1:4416", on_process_start=lambda pid: None, max_source_seconds=max_source_seconds)
            return await runtime.resolve(source, None, work)

    async def test_metadata_refuses_a_live_or_overlong_video_before_any_download(self):
        for facts in ({"is_live": True}, {"live_status": "is_live"}, {"live_status": "is_upcoming"}):
            with self.assertRaises(SourceFetchFailure) as failure:
                await self.resolved(facts)
            self.assertEqual((failure.exception.code, failure.exception.retryable), ("source_live_unsupported", False))
        with self.assertRaises(SourceFetchFailure) as failure:
            await self.resolved({"duration": 3601})
        self.assertEqual((failure.exception.code, failure.exception.retryable), ("ingest_max_duration_exceeded", False))

    async def test_yt_dlp_names_a_missing_or_private_video_apart_from_a_provider_block(self):
        async def failing(stderr):
            async def run(*_args, **_kwargs):
                return SimpleNamespace(returncode=1, stderr=stderr, stdout=b"")
            runtime = YtDlpSourceRuntime(token_provider_url="http://127.0.0.1:4416", on_process_start=lambda pid: None)
            with patch("narriflow_media.fetch_runtime.run_owned_process_async", run):
                with self.assertRaises(SourceFetchFailure) as failure:
                    await runtime._yt_dlp(["https://www.youtube.com/watch?v=_123456789-"], None)
            return failure.exception.code, failure.exception.retryable
        for stderr in [b"ERROR: [youtube] _123456789-: Video unavailable",
                       b"ERROR: [youtube] _123456789-: Private video. Sign in if you've been granted access to this video",
                       b"ERROR: [youtube] _123456789-: Video unavailable. This video has been removed by the uploader",
                       b"ERROR: [youtube] _123456789-: This video is not available."]:
            with self.subTest(stderr=stderr):
                self.assertEqual(await failing(stderr), ("source_link_unavailable", False))
        self.assertEqual(await failing(b"ERROR: [youtube] _123456789-: Sign in to confirm you're not a bot"),
                         ("source_provider_access_denied", False))
        # A bot check, captcha or rate limit outranks "unavailable" wording: the next exit may fetch it.
        for stderr in [b"ERROR: [youtube] _123456789-: Video unavailable. YouTube is requiring a captcha challenge before playback",
                       b"ERROR: [youtube] _123456789-: Video unavailable. This content isn't available, try again later. The current "
                       b"session has been rate-limited by YouTube for up to an hour.",
                       b"ERROR: [youtube] _123456789-: Video unavailable. HTTP Error 429: Too Many Requests"]:
            with self.subTest(stderr=stderr):
                self.assertEqual(await failing(stderr), ("source_provider_access_denied", False))
        self.assertEqual(await failing(b"ERROR: [youtube] _123456789-: Video unavailable. This content isn't available, try again later."),
                         ("source_fetch_failed", True))

    async def test_a_finished_stream_or_a_video_at_the_limit_resolves(self):
        selected = await self.resolved({"duration": 3600, "live_status": "was_live", "is_live": False})
        self.assertEqual(selected.media_id, "_123456789-")

    async def test_frozen_info_download_uses_the_bound_proxy_and_normalized_probe(self):
        buffer = io.BytesIO()
        with wave.open(buffer, "wb") as writer:
            writer.setnchannels(1)
            writer.setsampwidth(2)
            writer.setframerate(16000)
            writer.writeframes(bytes(32000))
        payload, requests, starts = buffer.getvalue(), [], []
        class Proxy(BaseHTTPRequestHandler):
            def log_message(self, *_args):
                pass
            def do_HEAD(self):
                self.respond(False)
            def do_GET(self):
                self.respond(True)
            def respond(self, body):
                requests.append(self.path)
                self.send_response(200)
                self.send_header("Content-Type", "audio/wav")
                self.send_header("Content-Length", str(len(payload)))
                self.end_headers()
                if body:
                    self.wfile.write(payload)
        server = ThreadingHTTPServer(("127.0.0.1", 0), Proxy)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            session = bind_proxy_session(f"http://sticky-{{session}}:test-only@127.0.0.1:{server.server_port}", "1" * 32)
            with tempfile.TemporaryDirectory() as directory:
                work = Path(directory)
                metadata = work / "source.info.json"
                metadata.write_text(json.dumps({
                    "id": "_123456789-", "title": "Frozen source fixture", "extractor": "generic", "extractor_key": "Generic",
                    "webpage_url": "https://www.youtube.com/watch?v=_123456789-", "duration": 1.0,
                    "formats": [{"format_id": "140", "url": "http://source.invalid/audio.wav", "ext": "wav",
                                 "vcodec": "none", "acodec": "pcm_s16le", "protocol": "http"}],
                }))
                runtime = YtDlpSourceRuntime(token_provider_url="http://127.0.0.1:4416", on_process_start=starts.append)
                selected = ResolvedSource("_123456789-", "140", "140", None, metadata)
                downloaded = await runtime.download_audio(selected, session, work / "audio")
                facts = await runtime.probe(downloaded.path)
                self.assertEqual(facts["durationSec"], 1.0)
                self.assertEqual(facts["probeVersion"], "normalized-probe-v1")
                self.assertTrue(facts["hasAudio"])
                self.assertFalse(facts["hasVideo"])
                self.assertGreater(len(requests), 0)
                self.assertTrue(all("source.invalid" in path for path in requests))
                self.assertEqual(len(starts), 2)
                self.assertEqual(downloaded.path.stat().st_mode & 0o222, 0)
                # The video download reports its percent live; its printed path stays clean.
                percents = []
                reporting = YtDlpSourceRuntime(token_provider_url="http://127.0.0.1:4416", on_process_start=starts.append,
                                               on_download_progress=percents.append)
                video = await reporting.download_video(selected, session, work / "video")
                self.assertEqual(video.path.name, "video.wav")
                self.assertTrue(percents and percents[-1] == 100 and all(0 <= value <= 100 for value in percents))
        finally:
            server.shutdown()
            server.server_close()
            thread.join(timeout=2)


def video(format_id, width, height, vcodec, note=""):
    ext = "webm" if vcodec == "vp9" else "mp4"
    return {"format_id": format_id, "url": "http://source.invalid/video", "ext": ext, "protocol": "https", "width": width, "height": height,
            "vcodec": vcodec, "acodec": "none", "format_note": note or f"{min(width, height)}p", "tbr": width}


class FormatChoiceTests(unittest.TestCase):
    """The pinned yt-dlp decides, over the format lists YouTube returns."""
    sound = [{"format_id": "140", "url": "http://source.invalid/audio", "ext": "m4a", "protocol": "https", "vcodec": "none", "acodec": "mp4a.40.2", "abr": 129},
             {"format_id": "251", "url": "http://source.invalid/audio", "ext": "webm", "protocol": "https", "vcodec": "none", "acodec": "opus", "abr": 132}]

    def chosen(self, formats, expression, sort):
        with tempfile.TemporaryDirectory() as directory:
            info = Path(directory) / "info.json"
            info.write_text(json.dumps({"id": "_123456789-", "title": "Formats", "extractor": "youtube", "extractor_key": "Youtube",
                                        "webpage_url": "https://www.youtube.com/watch?v=_123456789-", "duration": 60, "formats": [*self.sound, *formats]}))
            result = subprocess.run([sys.executable, "-I", "-m", "yt_dlp", "--ignore-config", "--no-warnings", "--load-info-json", str(info),
                                     "--simulate", "--format", expression, "--format-sort", sort, "--print", "format_id"], capture_output=True, text=True)
        return result.stdout.strip() if result.returncode == 0 else None

    def test_1080p_and_the_sharper_picture_are_chosen_by_the_short_side(self):
        cases = {
            "landscape": ([video("136", 1280, 720, "avc1.4d401f"), video("137", 1920, 1080, "avc1.640028"), video("399", 1920, 1080, "av01.0.08M.08"),
                           video("400", 2560, 1440, "av01.0.12M.08"), video("315", 3840, 2160, "vp9"), video("401", 3840, 2160, "av01.0.12M.08")], "399", "401"),
            # A height of 1080 here is only 608 px wide.
            "portrait": ([video("134", 608, 1080, "avc1.4d401f"), video("399", 1080, 1920, "av01.0.08M.08"), video("401", 2160, 3840, "av01.0.12M.08")], "399", "401"),
            "two to one": ([video("399", 1920, 960, "av01.0.08M.08"), video("401", 3840, 1920, "av01.0.12M.08")], "399", "401"),
            "4K in VP9 only": ([video("137", 1920, 1080, "avc1.640028"), video("313", 3840, 2160, "vp9")], "137", "313"),
            "1440p at most": ([video("399", 1920, 1080, "av01.0.08M.08"), video("400", 2560, 1440, "av01.0.12M.08")], "399", "400"),
            "8K": ([video("399", 1920, 1080, "av01.0.08M.08"), video("401", 3840, 2160, "av01.0.12M.08"), video("571", 7680, 4320, "av01.0.16M.08")], "399", "401"),
            "1080p at most": ([video("399", 1920, 1080, "av01.0.08M.08")], "399", None),
            "only an upscale above 1080p": ([video("399", 1920, 1080, "av01.0.08M.08"), video("401-sr", 3840, 2160, "av01.0.12M.08", "2160p, AI-upscaled")], "399", None),
        }
        for name, (formats, usual, sharper) in cases.items():
            with self.subTest(name):
                self.assertEqual(self.chosen(formats, FORMAT_PREFERENCE, FORMAT_SORT), f"{usual}+140")
                self.assertEqual(self.chosen(formats, f"{SHARPER_VIDEO}+140", SHARPER_SORT), None if sharper is None else f"{sharper}+140")


class SharperDownloadTests(unittest.IsolatedAsyncioTestCase):
    async def download(self, *, sharper, failure=None, seconds=60.0, ends=(60.0, 60.0), times=1, widths=(1920, 3840)):
        """The formats asked for, the delivered file and the log lines."""
        asked, source = [], YouTubeSource("_123456789-")
        class Runtime(YtDlpSourceRuntime):
            async def _yt_dlp(self, args, session, on_progress=None, timeout=2700):
                if "--skip-download" in args:
                    (work / "metadata.info.json").write_text(json.dumps({"id": source.media_id, "duration": 60, "requested_formats": [
                        {"format_id": "399", "vcodec": "av01", "acodec": "none"}, {"format_id": "140", "vcodec": "none", "acodec": "mp4a"}],
                        "formats": [{"width": width, "height": width * 9 // 16} for width in widths]}))
                    return json.dumps(source.media_id).encode()
                name = args[args.index("--format") + 1]
                asked.append((name, timeout))
                if failure is not None and name.startswith(SHARPER_VIDEO):
                    raise failure
                path = Path(args[args.index("--output") + 1].replace("%(ext)s", "mp4"))
                path.unlink(missing_ok=True)
                path.write_bytes(b"media")
                return f"{path}\n".encode()
            async def probe(self, path):
                picture, *sound = ends
                return {"hasVideo": True, "durationSec": seconds, "facts": {"videos": [{"endTimeSec": picture}], "audios": [{"endTimeSec": end} for end in sound]}}
        with tempfile.TemporaryDirectory() as directory, patch("narriflow_media.fetch_runtime.log_sharper_failure") as log:
            work = Path(directory).resolve()
            runtime = Runtime(token_provider_url="http://127.0.0.1:4416", on_process_start=lambda pid: None, sharper=sharper)
            selected = await runtime.resolve(source, None, work)
            for _ in range(times):
                path = (await runtime.download_video(selected, None, work)).path.relative_to(work)
            self.assertEqual((work / "sharper").exists(), path.parts[0] == "sharper")
        return asked, str(path), [call.args[0].code for call in log.call_args_list]

    async def test_a_1080p_command_downloads_the_selected_format_alone(self):
        self.assertEqual(await self.download(sharper=False), ([("399+140", 2700)], "video.mp4", []))

    async def test_a_4k_plan_downloads_the_sharper_picture_with_the_same_sound_in_bounded_time(self):
        self.assertEqual(await self.download(sharper=True), ([(f"{SHARPER_VIDEO}+140", SHARPER_TRANSFER_SECONDS)], "sharper/video.mp4", []))

    async def test_any_failure_of_the_sharper_picture_ends_in_1080p_and_is_not_tried_again(self):
        for failure in [SourceFetchFailure("source_size_exceeded"), SourceFetchFailure("source_fetch_failed", True), ProviderAccessBlocked()]:
            with self.subTest(failure.code):
                asked, path, log = await self.download(sharper=True, failure=failure, times=2)
                self.assertEqual([name for name, _ in asked], [f"{SHARPER_VIDEO}+140", "399+140", "399+140"])
                self.assertEqual((path, log), ("video.mp4", [failure.code]))

    async def test_a_sharper_file_that_was_cut_short_ends_in_1080p(self):
        _asked, path, log = await self.download(sharper=True, seconds=50.0)
        self.assertEqual((path, log), ("video.mp4", ["source_audio_video_mismatch"]))

    async def test_a_sharper_file_whose_picture_ends_before_its_sound_ends_in_1080p(self):
        # The container is as long as the video should be: only the picture's own end shows the cut.
        _asked, path, log = await self.download(sharper=True, ends=(36.0, 60.0))
        self.assertEqual((path, log), ("video.mp4", ["source_audio_video_mismatch"]))

    async def test_a_sharper_file_without_sound_is_kept(self):
        _asked, path, log = await self.download(sharper=True, ends=(60.0,))
        self.assertEqual((path, log), ("sharper/video.mp4", []))

    async def test_nothing_sharper_is_asked_for_when_there_is_none(self):
        self.assertEqual(await self.download(sharper=True, widths=(1280, 1920)), ([("399+140", 2700)], "video.mp4", []))


if __name__ == "__main__":
    unittest.main()
