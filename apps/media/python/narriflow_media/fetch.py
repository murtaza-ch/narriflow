"""Audio-first source acquisition with one immutable binding and scoped sinks.

Callers acquire the executor owner before calling this module. The sink owns
signed grants and domain commits; this module has no database or R2 credential.
"""
from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
import hashlib
import json
import logging
import math
from pathlib import Path
import re
import shutil
import stat
import tempfile
from typing import Any, Mapping, Protocol

from . import log_context
from .manifest import MAX_SOURCE_BYTES, SourceManifestError, MediaSource,YouTubeSource, build_audio_manifest
from .proxy import BoundProxySession, ProxyConfigurationError, proxy_routes

_logger = logging.getLogger(__name__)

# The download service states neither size nor length, so time bounds a transfer that may be above
# 1080p. Measured 2026-12-22: 3 to 89 MB/s, and 0.3 to 0.8 MB per second of 4K video (3 in HDR). At
# 16 MB/s a 3-hour 4K60 talk (8.7 GB) just fits, and 35 minutes of the operation stay for 1080p.
SHARPER_TRANSFER_SECONDS = 600
# Rewriting that file with its index first. Measured: 5.7 and 8.9 s for 1.8 GB, so about 55 s for the
# largest file (10 GiB). Past five times that it has stalled, and 1080p still needs the time.
SHARPER_REMUX_SECONDS = 300


class SourceFetchFailure(RuntimeError):
    def __init__(self, code: str, retryable: bool = False):
        super().__init__(code)
        self.code, self.retryable = code, retryable


class ProviderAccessBlocked(SourceFetchFailure):
    def __init__(self):
        super().__init__("source_provider_access_denied")


# YouTube refusing this client: a bot check, captcha, age gate or rate limit.
# Another exit or a later attempt may fetch the same video.
_PROVIDER_BLOCK = re.compile(r"sign in to confirm|captcha|not a bot|bot check|too many requests|rate[- ]?limit"
                             r"|http(?: error)?[ :]+(?:403|429)\b|403 forbidden")
_LINK_UNAVAILABLE = re.compile(r"video unavailable|private video|video is private|video is not available"
                               r"|video isn't available|has been removed|no longer available|video does not exist")


def _text(message: str | bytes | None) -> str:
    if isinstance(message, bytes):
        message = message.decode(errors="replace")
    return message.lower() if isinstance(message, str) else ""


def provider_block(message: str | bytes | None) -> bool:
    return bool(_PROVIDER_BLOCK.search(_text(message)))


def link_unavailable(message: str | bytes | None) -> bool:
    """YouTube's wording for a missing, private or removed video: no exit or retry
    fetches it. YouTube words its blocks and rate limits ("try again later") the
    same way, so any such signal outranks it."""
    text = _text(message)
    return bool(_LINK_UNAVAILABLE.search(text)) and not provider_block(text) and "try again later" not in text


def probe_failure(stderr: bytes) -> SourceFetchFailure:
    """A coded permanent verdict on the file ends the job. Anything else is worth retrying."""
    try:
        report = json.loads(stderr.strip().rsplit(b"\n", 1)[-1])
        if report["retryable"] is False and re.fullmatch(r"[a-z][a-z0-9_]{0,63}", report["errorCode"]):
            return SourceFetchFailure(report["errorCode"])
    except (ValueError, TypeError, KeyError, IndexError):
        pass
    return SourceFetchFailure("source_probe_failed", True)


@dataclass(frozen=True, init=False)
class ExistingSourceAudio:
    """A current sealed binding supplied by the verified work package.

    This validates immutable wire facts. Only the control API can establish
    that the binding is still current for the Project and source revision.
    No local file or new source_audio assignment is manufactured for it.
    """
    _wire: bytes = field(repr=False)

    def __init__(self, binding: Mapping[str, Any]):
        try:
            wire = json.dumps(dict(binding), separators=(",", ":"), sort_keys=True, allow_nan=False).encode()
            value = json.loads(wire)
            fields = {"sourceAudioId", "projectId", "sourceRevision", "mediaIdentity", "audioTrack", "object",
                      "durationSeconds", "wholeSource", "audioStartTimeSec", "probeVersion", "toolchainFingerprint"}
            uuid = r"[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}"
            identifier = r"[A-Za-z0-9][A-Za-z0-9._:-]{0,159}"
            if len(wire) > 65536 or set(value) != fields or any(not re.fullmatch(uuid, value[name]) for name in ("sourceAudioId", "projectId")):
                raise ValueError()
            if type(value["sourceRevision"]) is not int or not 0 < value["sourceRevision"] <= 2 ** 53 - 1 or value["wholeSource"] is not True:
                raise ValueError()
            identity, track, storage = value["mediaIdentity"], value["audioTrack"], value["object"]
            if set(identity) != {"provider", "mediaId"}:
                raise ValueError()
            MediaSource(identity["provider"],identity["mediaId"])
            if (set(track) != {"id", "language", "codec", "sampleRate", "channels"} or not re.fullmatch(identifier, track["id"])
                    or track["language"] is not None and not re.fullmatch(r"[A-Za-z0-9-]{1,32}", track["language"])
                    or not re.fullmatch(r"[A-Za-z0-9_.-]{1,64}", track["codec"])
                    or type(track["sampleRate"]) is not int or not 0 < track["sampleRate"] <= 768000
                    or type(track["channels"]) is not int or not 0 < track["channels"] <= 64):
                raise ValueError()
            if (set(storage) != {"key", "etag", "byteLength", "sha256"}
                    or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9/_.-]{0,1023}", storage["key"])
                    or any(segment in {"", ".", ".."} for segment in storage["key"].split("/"))
                    or not re.fullmatch(r"[\x21-\x7e]{1,160}", storage["etag"])
                    or type(storage["byteLength"]) is not int or not 0 < storage["byteLength"] <= MAX_SOURCE_BYTES
                    or not re.fullmatch(r"[a-f0-9]{64}", storage["sha256"])):
                raise ValueError()
            for name in ("durationSeconds", "audioStartTimeSec"):
                if type(value[name]) not in {int, float} or not math.isfinite(value[name]):
                    raise ValueError()
            if (value["durationSeconds"] <= 0 or not re.fullmatch(identifier, value["probeVersion"])
                    or not re.fullmatch(r"[a-f0-9]{64}", value["toolchainFingerprint"])):
                raise ValueError()
            object.__setattr__(self, "_wire", wire)
        except (ValueError, TypeError, KeyError, SourceManifestError):
            raise SourceManifestError("source_audio_seed_invalid") from None

    @property
    def binding(self) -> dict[str, Any]:
        return json.loads(self._wire)

    @property
    def manifest(self) -> Mapping[str, Any]:
        binding = self.binding
        return {**{name: binding[name] for name in ("sourceRevision", "mediaIdentity", "audioTrack", "durationSeconds",
                "wholeSource", "audioStartTimeSec", "probeVersion", "toolchainFingerprint")},
                "byteLength": binding["object"]["byteLength"], "sha256": binding["object"]["sha256"]}


class SourceAudioEvidence(Protocol):
    @property
    def manifest(self) -> Mapping[str, Any]: ...


@dataclass(frozen=True)
class ResolvedSource:
    media_id: str
    audio_format_id: str | None
    video_format_id: str
    language: str | None
    metadata_path: Path = field(repr=False)


@dataclass(frozen=True)
class DownloadedSource:
    path: Path = field(repr=False)
    media_id: str
    audio_format_id: str | None


@dataclass(frozen=True)
class FileSnapshot:
    size: int
    device: int
    inode: int
    modified_ns: int

    @staticmethod
    def read(path: Path):
        value = path.stat()
        if not stat.S_ISREG(value.st_mode):
            raise SourceManifestError("source_file_changed")
        return FileSnapshot(value.st_size, value.st_dev, value.st_ino, value.st_mtime_ns)


@dataclass(frozen=True)
class VerifiedSourceFile:
    path: Path = field(repr=False)
    manifest: Mapping[str, Any]
    probe: Mapping[str, Any] = field(repr=False)
    snapshot: FileSnapshot
    content_type: str | None = None

    def assert_unchanged(self):
        if FileSnapshot.read(self.path) != self.snapshot:
            raise SourceManifestError("source_file_changed")


@dataclass(frozen=True)
class FetchSourceResult:
    audio: VerifiedSourceFile | ExistingSourceAudio | None
    video: VerifiedSourceFile


class SourceRuntime(Protocol):
    async def resolve(self, source: YouTubeSource, session: BoundProxySession | None, work: Path) -> ResolvedSource: ...
    async def download_audio(self, selected: ResolvedSource, session: BoundProxySession | None, work: Path) -> DownloadedSource: ...
    async def download_video(self, selected: ResolvedSource, session: BoundProxySession | None, work: Path) -> DownloadedSource: ...
    async def probe(self, path: Path) -> Mapping[str, Any]: ...
    async def end_session(self, work: Path) -> None: ...


class SourceSink(Protocol):
    async def audio_ready(self, artifact: VerifiedSourceFile) -> None: ...
    async def video_ready(self, artifact: VerifiedSourceFile, audio: SourceAudioEvidence) -> None: ...


def _file_hash(path: Path):
    before = FileSnapshot.read(path)
    if not 0 < before.size <= MAX_SOURCE_BYTES:
        raise SourceManifestError("source_size_exceeded")
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(8 * 1024 * 1024), b""):
            digest.update(chunk)
    if FileSnapshot.read(path) != before:
        raise SourceManifestError("source_file_changed")
    return before, digest.hexdigest()


async def _verified(download: DownloadedSource, selected: ResolvedSource, source: YouTubeSource,
                    revision: int, runtime: SourceRuntime, fingerprint: str) -> VerifiedSourceFile:
    if download.media_id != source.media_id or download.audio_format_id != selected.audio_format_id:
        raise SourceFetchFailure("source_audio_video_mismatch")
    before_probe = FileSnapshot.read(download.path)
    probe = await runtime.probe(download.path)
    snapshot, digest = await asyncio.to_thread(_file_hash, download.path)
    if snapshot != before_probe:
        raise SourceManifestError("source_file_changed")
    if selected.audio_format_id is None:
        duration=probe.get("durationSec");version=probe.get("probeVersion")
        if (probe.get("hasAudio") is not False or probe.get("facts",{}).get("audios")!=[]
                or type(duration) not in {int,float} or not math.isfinite(duration) or duration<=0
                or not isinstance(version,str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._:-]{0,159}",version)):
            raise SourceFetchFailure("source_audio_video_mismatch")
        manifest={"sourceRevision":revision,"mediaIdentity":{"provider":"youtube","mediaId":source.media_id},
            "audioTrack":None,"byteLength":snapshot.size,"sha256":digest,"durationSeconds":duration,"wholeSource":True,
            "audioStartTimeSec":None,"probeVersion":version,"toolchainFingerprint":fingerprint}
    else:
        manifest = build_audio_manifest(source=source, source_revision=revision,
                                        audio_format_id=selected.audio_format_id, language=selected.language,
                                        probe=probe, byte_length=snapshot.size, sha256=digest,
                                        toolchain_fingerprint=fingerprint)
    artifact = VerifiedSourceFile(download.path, manifest, probe, snapshot)
    artifact.assert_unchanged()
    return artifact


def configured_proxy_routes(*, static_urls: str | None, rotating_template: str | None) -> list[BoundProxySession]:
    """A bad proxy secret is a typed, permanent failure, never a retryable crash."""
    try:
        routes = proxy_routes(static_urls=static_urls, rotating_template=rotating_template)
    except ProxyConfigurationError:
        raise SourceFetchFailure("youtube_proxy_invalid") from None
    if not routes:
        raise SourceFetchFailure("source_fetch_mode_forbidden")
    return routes


def log_sharper_failure(error: Exception):
    """The import goes on in 1080p. A fixed code only, never the exception text."""
    _logger.warning(log_context.line({"level": "warn", "message": "youtube_sharper_source_failed", "code": getattr(error, "code", type(error).__name__)}))


def log_sharper_second_try(outcome: str):
    """`served`, or the fixed code of the second failure."""
    _logger.warning(log_context.line({"level": "info" if outcome == "served" else "warn", "message": "youtube_sharper_second_try", "outcome": outcome}))


def _log_route(session: BoundProxySession, outcome: str, code: str | None = None):
    # The route label and a fixed failure code only. Never the URL (it carries
    # the proxy credentials) or exception text.
    entry = {"level": "info" if outcome == "downloaded" else "warn",
             "message": "youtube_fetch_route", "route": session.route, "outcome": outcome}
    if code is not None:
        entry["code"] = code
    _logger.warning(log_context.line(entry))


def _binding_tolerance(probe) -> float:
    frames_per_second = probe.get("fps")
    frame_tolerance = 2 / frames_per_second if type(frames_per_second) in {int, float} and math.isfinite(frames_per_second) and frames_per_second > 0 else 0
    return max(1, frame_tolerance)


def verify_stream_ends(probe, *, whole_picture=True):
    """A download cut short on its way ends one stream early, and the container still states the longer one's length.
    A stream that states no end is taken to end with the container. A file with one kind of stream has nothing to compare.
    Without `whole_picture` only the sound is judged: some real videos show their last picture before the sound ends."""
    videos, audios = probe["facts"]["videos"], probe["facts"]["audios"]
    if not videos or not audios:
        return
    picture, sound = (probe["durationSec"] if stream["endTimeSec"] is None else stream["endTimeSec"] for stream in (videos[0], audios[0]))
    if (abs(picture - sound) if whole_picture else picture - sound) > _binding_tolerance(probe):
        raise SourceFetchFailure("source_audio_video_mismatch")


def verify_source_audio_binding(audio: SourceAudioEvidence, video: VerifiedSourceFile):
    tolerance = _binding_tolerance(video.probe)
    if (audio.manifest["mediaIdentity"] != video.manifest["mediaIdentity"] or
            audio.manifest["sourceRevision"] != video.manifest["sourceRevision"] or
            audio.manifest["audioTrack"] != video.manifest["audioTrack"] or
            abs(audio.manifest["durationSeconds"] - video.manifest["durationSeconds"]) > tolerance or
            abs(audio.manifest["audioStartTimeSec"] - video.manifest["audioStartTimeSec"]) > tolerance):
        raise SourceFetchFailure("source_audio_video_mismatch")
    # An early stop before publishing. The server repeats these checks with the
    # plan cap before it accepts the video, and it alone debits usage. The debit
    # reads the audio's duration, so this agreement is the billing bind: audio
    # extracted from a single container is padded to it rather than tolerated short.


async def fetch_source(identity: YouTubeSource, *, source_revision: int, mode: str, development: bool,
                       work_directory: Path, runtime: SourceRuntime, sink: SourceSink,
                       toolchain_fingerprint: str, proxy_template: str | None = None,
                       static_proxy_urls: str | None = None,
                       deadline_seconds: float = 45 * 60, existing_audio: ExistingSourceAudio | None = None,
                       project_id: str | None = None, acquire_audio: bool = True) -> FetchSourceResult:
    if mode not in {"local", "proxy"} or (mode == "local" and not development):
        raise SourceFetchFailure("source_fetch_mode_forbidden")
    if type(source_revision) is not int or not 0 < source_revision <= 2 ** 53 - 1 or not re.fullmatch(r"[a-f0-9]{64}", toolchain_fingerprint):
        raise SourceManifestError()
    if type(acquire_audio) is not bool or not 0 < deadline_seconds <= 45 * 60:
        raise SourceFetchFailure("source_fetch_deadline_invalid")
    if existing_audio is not None:
        if not isinstance(existing_audio, ExistingSourceAudio):
            raise SourceManifestError("source_audio_seed_invalid")
        binding = existing_audio.binding
        if (binding["projectId"] != project_id or binding["sourceRevision"] != source_revision
                or binding["mediaIdentity"] != {"provider": "youtube", "mediaId": identity.media_id}):
            raise SourceFetchFailure("source_audio_video_mismatch")
    routes: list[BoundProxySession | None] = [None]
    if mode == "proxy":
        routes = list(configured_proxy_routes(static_urls=static_proxy_urls, rotating_template=proxy_template))
    work_directory.mkdir(parents=True, exist_ok=True)
    audio: VerifiedSourceFile | ExistingSourceAudio | None = existing_audio
    async with asyncio.timeout(deadline_seconds):
        for session in routes:
            directory = Path(tempfile.mkdtemp(prefix="source-session-", dir=work_directory))
            audio_directory = Path(tempfile.mkdtemp(prefix="source-audio-", dir=work_directory)) if audio is None else None
            tasks: list[asyncio.Task] = []
            retry = False
            outcome, code = "failed", None
            try:
                selected = await runtime.resolve(identity, session, directory)
                if selected.media_id != identity.media_id:
                    raise SourceFetchFailure("source_identity_mismatch")
                if audio is not None and (selected.audio_format_id != audio.manifest["audioTrack"]["id"] or selected.language != audio.manifest["audioTrack"]["language"]):
                    raise SourceFetchFailure("source_audio_video_mismatch")
                async def prepare_audio():
                    assert audio_directory is not None
                    downloaded = await runtime.download_audio(selected, session, audio_directory)
                    return await _verified(downloaded, selected, identity, source_revision, runtime, toolchain_fingerprint)
                async def prepare_video():
                    downloaded = await runtime.download_video(selected, session, directory)
                    verified = await _verified(downloaded, selected, identity, source_revision, runtime, toolchain_fingerprint)
                    if verified.probe.get("hasVideo") is not True:
                        raise SourceFetchFailure("source_audio_video_mismatch")
                    return verified
                audio_task = asyncio.create_task(prepare_audio()) if audio is None and acquire_audio and selected.audio_format_id is not None else None
                video_task = asyncio.create_task(prepare_video())
                tasks = [task for task in [audio_task, video_task] if task is not None]
                if audio_task is not None:
                    candidate = await audio_task
                    candidate.assert_unchanged()
                    await sink.audio_ready(candidate)
                    audio = candidate
                video = await video_task
                if audio is not None:
                    verify_source_audio_binding(audio, video)
                video.assert_unchanged()
                await sink.video_ready(video, audio)
                outcome = "downloaded"
                return FetchSourceResult(audio, video)
            except ProviderAccessBlocked:
                outcome = "blocked"
                if session is None:
                    raise
                retry = True
            except asyncio.CancelledError:
                outcome = "interrupted"
                raise
            except Exception as error:
                # Dead proxies and proxy authentication failures land here and
                # end the import: only a provider block moves to the next exit.
                # Log a fixed code, never the exception text.
                code = getattr(error, "code", None)
                if not isinstance(code, str) or not re.fullmatch(r"[a-z][a-z0-9_]{0,63}", code):
                    code = "unclassified"
                if code == "media_execution_cancelled":
                    outcome, code = "interrupted", None
                raise
            finally:
                if session is not None:
                    _log_route(session, outcome, code)
                for task in tasks:
                    if not task.done():
                        task.cancel()
                if tasks:
                    await asyncio.gather(*tasks, return_exceptions=True)
                await runtime.end_session(directory)
                if retry:
                    # Resolved URLs from this exit are never reused on a new
                    # session. A committed audio file is kept and never uploaded
                    # again; only the pending full video is retried.
                    await asyncio.to_thread(shutil.rmtree, directory, True)
                    if audio_directory is not None and audio is None:
                        await asyncio.to_thread(shutil.rmtree, audio_directory, True)
    raise ProviderAccessBlocked()
