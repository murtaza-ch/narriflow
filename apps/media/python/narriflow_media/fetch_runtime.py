"""Pinned yt-dlp processes and the shared normalized probe for source fetches."""
from __future__ import annotations

import asyncio
import importlib.metadata
import json
import os
from pathlib import Path
import re
import shutil
import sys
import time
from typing import Callable
from threading import Event
from urllib.parse import urlsplit

from .fetch import (SHARPER_TRANSFER_SECONDS, DownloadedSource, ProviderAccessBlocked, ResolvedSource,
                    SourceFetchFailure, link_unavailable, log_sharper_failure, probe_failure, provider_block, verify_stream_ends)
from .manifest import MAX_SOURCE_BYTES, YouTubeSource, toolchain_versions
from .process import FILE_SIZE_LIMIT_EXIT_CODE, PROGRESS_MARKER, ChildCancellation, printed_output, report_progress_line, run_owned_process_async
from .proxy import BoundProxySession
from .token_helper import OwnedTokenHelper

# yt-dlp's `res` is the short side, so a portrait Short is chosen as 1080x1920. A `height<=1080`
# filter gave it 608x1080.
FORMAT_PREFERENCE = "bestvideo[ext=mp4]+bestaudio[ext=m4a]/bestvideo+bestaudio/best/bestvideo"
FORMAT_SORT = "res:1080"
# Real pictures only: YouTube also offers its own upscales. Any codec: above 1080p there is no H.264.
SHARPER_VIDEO = 'bestvideo[height>1080][width>1080][format_note!~=?"AI-upscaled|DAMAGED"]'
SHARPER_SORT = "res:2160"


class YtDlpSourceRuntime:
    def __init__(self, *, token_provider_url: str | None = None, on_process_start: Callable[[int], None],
                 deadline_seconds: float = 45 * 60, bun_executable: str = "bun",
                 cancel_event: Event | None = None, token_server_home: Path | None = None,
                 assert_owned: Callable[[], None] | None = None, max_source_seconds: int | None = None,
                 on_download_progress: Callable[[float], None] | None = None, sharper: bool = False):
        try:
            if (token_server_home is None) == (token_provider_url is None) or token_server_home is not None and not callable(assert_owned):
                raise ValueError()
            token_provider_url = token_provider_url or "http://127.0.0.1:4416"
            parsed = urlsplit(token_provider_url)
            if (parsed.scheme != "http" or parsed.hostname not in {"127.0.0.1", "localhost", "::1"} or
                    parsed.port is None or not 0 < parsed.port <= 65535 or parsed.path not in {"", "/"} or
                    parsed.username is not None or parsed.query or parsed.fragment):
                raise ValueError()
            versions = toolchain_versions()
            if ".".join(map(str, sys.version_info[:3])) != versions["python"]:
                raise ValueError()
            for name in ["yt-dlp", "bgutil-ytdlp-pot-provider", "yt-dlp-ejs"]:
                if importlib.metadata.version(name) != versions[name]:
                    raise ValueError()
            if not 0 < deadline_seconds <= 45 * 60:
                raise ValueError()
        except (ValueError, importlib.metadata.PackageNotFoundError):
            raise SourceFetchFailure("source_runtime_invalid") from None
        self._token_url = token_provider_url.rstrip("/")
        self._start = on_process_start
        self._cancel = cancel_event if cancel_event is not None else Event()
        self._token_home, self._assert_owned = token_server_home, assert_owned
        self._max_source_seconds = max_source_seconds
        self._on_download_progress = on_download_progress
        self._sharper = sharper
        self._stated_seconds: float | None = None
        self._helper: OwnedTokenHelper | None = None
        self._session_directory: Path | None = None
        self._deadline = time.monotonic() + deadline_seconds
        self._bun = bun_executable
        self._probe = Path(__file__).resolve().parents[2] / "src/probe-cli.ts"
        self._plugins = str(importlib.metadata.distribution("bgutil-ytdlp-pot-provider").locate_file(""))
        # Fail configuration before work starts. Python isolation plus explicit
        # plugin paths excludes the laptop's unrelated configs and plugins.
        import yt_dlp
        yt_dlp.parse_options(self._arguments(None))

    def _remaining(self, ceiling: float = 45 * 60):
        remaining = min(ceiling, self._deadline - time.monotonic())
        if remaining <= 0:
            raise SourceFetchFailure("source_fetch_deadline_exceeded", True)
        return remaining

    def _environment(self, session: BoundProxySession | None):
        # The downloader and its third-party plugins need tool/cache locations,
        # never the caller's control key or unrelated provider credentials.
        environment = {name: os.environ[name] for name in (
            "PATH", "HOME", "LANG", "LC_ALL", "LC_CTYPE", "TMPDIR", "TMP", "TEMP",
            "DENO_DIR", "SSL_CERT_FILE", "SSL_CERT_DIR",
        ) if name in os.environ}
        for name in ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"]:
            environment[name] = ""
        environment.update(NO_PROXY="127.0.0.1,localhost,::1", no_proxy="127.0.0.1,localhost,::1",
                           PYTHONNOUSERSITE="1", DENO_NO_PROMPT="1", DENO_NO_UPDATE_CHECK="1")
        if session is not None:
            environment.update(session.environment())
        return environment

    def _arguments(self, session: BoundProxySession | None):
        args = ["--ignore-config", "--no-playlist", "--no-plugin-dirs", "--plugin-dirs", self._plugins,
                "--no-cache-dir", "--no-mtime", "--quiet", "--no-warnings",
                # Quiet mode would hide progress. One parseable line at most every 2 s
                # keeps it far below the captured-output cap of a 45-minute download.
                "--progress", "--newline", "--progress-delta", "2",
                "--progress-template", f"download:{PROGRESS_MARKER}%(progress._percent)s",
                "--max-filesize", str(MAX_SOURCE_BYTES), "--socket-timeout", "30", "--retries", "3",
                "--fragment-retries", "3", "--file-access-retries", "1", "--extractor-retries", "3",
                "--concurrent-fragments", "4", "--abort-on-unavailable-fragments",
                "--no-js-runtimes", "--js-runtimes", "deno", "--no-remote-components",
                "--extractor-args", "youtube:player_client=mweb",
                "--extractor-args", f"youtubepot-bgutilhttp:base_url={self._token_url}"]
        return args + (session.yt_dlp_arguments() if session is not None else ["--proxy", ""])

    async def _yt_dlp(self, args: list[str], session: BoundProxySession | None,
                      on_progress: Callable[[float], None] | None = None, timeout: float = 45 * 60):
        if self._helper is not None:
            self._helper.assert_live()
        result = await run_owned_process_async(
            [sys.executable, "-I", "-m", "yt_dlp", *self._arguments(session), *args],
            timeout_seconds=self._remaining(timeout), env=self._environment(session), on_start=self._start,
            # Audio and video run side by side. When a block on one cancels the
            # other, only that process stops; the next exit stays allowed.
            cancel_event=ChildCancellation(self._cancel),
            max_file_bytes=MAX_SOURCE_BYTES,
            on_stdout_line=None if on_progress is None else lambda line: report_progress_line(line, on_progress),
        )
        if result.returncode:
            diagnostic = result.stderr.lower()
            if result.returncode == FILE_SIZE_LIMIT_EXIT_CODE or b"file too large" in diagnostic or b"file size limit exceeded" in diagnostic:
                raise SourceFetchFailure("source_size_exceeded")
            if provider_block(diagnostic):
                raise ProviderAccessBlocked()
            if b"live event will begin" in diagnostic or b"premieres in" in diagnostic:
                raise SourceFetchFailure("source_live_unsupported")
            if link_unavailable(diagnostic):
                raise SourceFetchFailure("source_link_unavailable")
            raise SourceFetchFailure("source_fetch_failed", True)
        if self._helper is not None:
            self._helper.assert_live()
        return result.stdout

    async def resolve(self, source: YouTubeSource, session: BoundProxySession | None, work: Path):
        if self._token_home is not None:
            if self._helper is not None or self._assert_owned is None:
                raise SourceFetchFailure("source_runtime_invalid")
            helper = OwnedTokenHelper(server_home=self._token_home, work_directory=work, session=session,
                                      assert_owned=self._assert_owned, cancel_event=self._cancel,
                                      deadline_seconds=self._remaining(), bun_executable=self._bun)
            await helper.__aenter__()
            self._helper, self._session_directory, self._token_url = helper, work.resolve(), helper.url
        output = await self._yt_dlp([
            "--format", FORMAT_PREFERENCE, "--format-sort", FORMAT_SORT, "--skip-download", "--no-simulate", "--write-info-json",
            "--output", str(work / "metadata.%(ext)s"), "--print", "%(id)j", source.url,
        ], session)
        try:
            metadata = work / "metadata.info.json"
            if json.loads(output) != source.media_id or not metadata.is_file() or not 0 < metadata.stat().st_size <= 64 * 1024 * 1024:
                raise ValueError()
            metadata.chmod(0o600)
            facts = json.loads(metadata.read_bytes())
            if facts["id"] != source.media_id:
                raise ValueError()
            # Metadata costs little. Both refusals stop before any paid download.
            if facts.get("is_live") is True or facts.get("live_status") in {"is_live", "is_upcoming"}:
                raise SourceFetchFailure("source_live_unsupported")
            duration = facts.get("duration")
            if self._max_source_seconds is not None and type(duration) in {int, float} and duration > self._max_source_seconds:
                raise SourceFetchFailure("ingest_max_duration_exceeded")
            self._stated_seconds = duration if type(duration) in {int, float} else None
            if self._sharper and not any(min(value.get("height") or 0, value.get("width") or 0) > 1080 for value in facts.get("formats") or []):
                self._sharper = False
            formats = facts.get("requested_formats")
            if not isinstance(formats, list):
                formats = [facts]
            audio = next((value for value in formats if value.get("acodec") not in {None, "none", "NA"}), None)
            video = next(value for value in formats if value.get("vcodec") not in {None, "none", "NA"})
            for value in [value for value in [audio, video] if value is not None]:
                if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._:-]{0,159}", value["format_id"]):
                    raise ValueError()
            language = audio.get("language") if audio is not None else None
            if language in {None, "NA", ""}:
                language = None
            elif not re.fullmatch(r"[A-Za-z0-9-]{1,32}", language):
                raise ValueError()
            return ResolvedSource(source.media_id, audio["format_id"] if audio is not None else None, video["format_id"], language, metadata)
        except (ValueError, TypeError, KeyError, StopIteration, OSError):
            raise SourceFetchFailure("source_metadata_invalid") from None

    async def end_session(self, work: Path):
        if self._helper is not None:
            if self._session_directory != work.resolve():
                raise SourceFetchFailure("source_runtime_invalid")
            await self._helper.close()
            self._helper, self._session_directory = None, None

    async def _download(self, selected: ResolvedSource, session: BoundProxySession | None, work: Path, audio: bool, sharper: bool = False):
        work.mkdir(parents=True, exist_ok=True)
        if audio and selected.audio_format_id is None:
            raise SourceFetchFailure("source_audio_video_mismatch")
        video_format = SHARPER_VIDEO if sharper else selected.video_format_id
        format_id = selected.audio_format_id if audio else video_format if selected.audio_format_id is None or video_format == selected.audio_format_id else f"{video_format}+{selected.audio_format_id}"
        args = ["--load-info-json", str(selected.metadata_path), "--format", format_id,
                "--output", str(work / ("audio.%(ext)s" if audio else "video.%(ext)s")), "--print", "after_move:filepath"]
        if audio:
            args += ["--extract-audio", "--audio-format", "best"]
        else:
            args += ["--merge-output-format", "mp4", *(["--format-sort", SHARPER_SORT] if sharper else [])]
        # The video is the long transfer; its percent stands for the download.
        output = await self._yt_dlp(args, session, None if audio else self._on_download_progress,
                                    timeout=SHARPER_TRANSFER_SECONDS if sharper else 45 * 60)
        try:
            path = Path(printed_output(output).decode().strip()).resolve()
            if not path.is_relative_to(work.resolve()) or not path.is_file() or not 0 < path.stat().st_size <= MAX_SOURCE_BYTES:
                raise ValueError()
            path.chmod(0o400)
            return DownloadedSource(path, selected.media_id, selected.audio_format_id)
        except (ValueError, UnicodeError, OSError):
            raise SourceFetchFailure("source_download_invalid") from None

    async def download_audio(self, selected: ResolvedSource, session: BoundProxySession | None, work: Path):
        return await self._download(selected, session, work, True)

    async def download_video(self, selected: ResolvedSource, session: BoundProxySession | None, work: Path):
        if self._sharper:
            directory = work / "sharper"
            try:
                downloaded = await self._download(selected, session, directory, False, sharper=True)
                # Checked here, while 1080p can still replace it.
                probe = await self.probe(downloaded.path)
                if probe["hasVideo"] is not True or self._stated_seconds is not None and abs(probe["durationSec"] - self._stated_seconds) > 2:
                    raise SourceFetchFailure("source_audio_video_mismatch")
                verify_stream_ends(probe)
                return downloaded
            except Exception as error:
                # Whatever went wrong, 1080p follows on the same exit. A lost owner stops that one too.
                log_sharper_failure(error)
            self._sharper = False
            await asyncio.to_thread(shutil.rmtree, directory, True)
        return await self._download(selected, session, work, False)

    async def probe(self, path: Path):
        result = await run_owned_process_async(
            [self._bun, str(self._probe)], input_bytes=json.dumps({"sourcePath": str(path.resolve())}).encode(),
            timeout_seconds=self._remaining(60), env=self._environment(None), on_start=self._start,
            cancel_event=ChildCancellation(self._cancel),
        )
        if result.returncode:
            raise probe_failure(result.stderr)
        try:
            return json.loads(result.stdout)
        except (ValueError, UnicodeError):
            raise SourceFetchFailure("source_probe_failed", True) from None
