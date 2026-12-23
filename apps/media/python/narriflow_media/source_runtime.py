"""The same source fetch operation for a local device or the proxy executor."""
from __future__ import annotations

import asyncio
import json
from pathlib import Path
import shutil

from .control import ExecutorSession
from .fetch import SHARPER_REMUX_SECONDS, SHARPER_TRANSFER_SECONDS, ExistingSourceAudio, SourceFetchFailure, configured_proxy_routes, fetch_source, log_sharper_failure, log_sharper_second_try
from .fetch_runtime import YtDlpSourceRuntime
from .file_source_runtime import NativeFileRuntime, publish_original, run_direct_source
from .youtube_download_service import RESOLVE_SECONDS, curl_request, resolve_service_download
from .manifest import SourceManifestError, YouTubeSource
from .process import run_owned_process_async, verified_runtime_id
from .source_sink import ScopedSourceSink, _environment
from .transfer import WorkPackage


SECOND_TRY_WAIT_SECONDS = 5


async def verify_source_runtime(session, *, bun_executable="bun"):
    verified = verified_runtime_id()
    if verified is not None:
        return verified
    # Bounded startup verification precedes actual source work. A rejected image
    # starts no media operation and therefore spends no domain attempt.
    report = await run_owned_process_async([bun_executable,
        str(Path(__file__).resolve().parents[2] / "scripts/check-render-environment.ts"),
        "--enforce", "--stage", "start", "--json", "--profile", "lean"],
        timeout_seconds=min(60, session.remaining_seconds), env=_environment(), cancel_event=session.cancel_event)
    session.assert_live()
    try:
        if report.returncode:
            raise ValueError()
        return json.loads(report.stdout)["id"]
    except (ValueError, KeyError, UnicodeError):
        raise SourceFetchFailure("source_runtime_invalid", True) from None


async def run_fetch_source(session: ExecutorSession, package: WorkPackage, work: Path, *, mode: str,
                           development: bool, token_server_home: Path, proxy_template: str | None = None,
                           static_proxy_urls: str | None = None, download_service_token: str | None = None,
                           bun_executable="bun", runtime_class=YtDlpSourceRuntime, sink_class=ScopedSourceSink,
                           verify_runtime=verify_source_runtime, fetch=fetch_source,direct_operation=run_direct_source,
                           service_operation=None):
    service_operation = service_operation if service_operation is not None else run_service_youtube_source
    session.assert_live()
    package.assert_session(session)
    command = package.command
    if package.function_name != "fetch_source":raise SourceFetchFailure("source_runtime_invalid")
    if command.get("kind")=="source_refusal":
        if (set(command)!={"kind","failureCode","retryable"} or type(command.get("retryable")) is not bool
                or command.get("failureCode") not in {"drive_token_expired","drive_file_unavailable","zoom_recording_unavailable","zoom_connection_unavailable","worker_invalid_payload","source_download_failed","link_unsupported_source"}):
            raise SourceFetchFailure("source_runtime_invalid")
        raise SourceFetchFailure(command["failureCode"],command["retryable"])
    if command.get("kind") not in {"youtube_source","direct_source"} or command.get("audioPolicy") not in {"required","none","pending_pack"}:
        raise SourceFetchFailure("source_runtime_invalid")
    if command["kind"]=="youtube_source" and (mode not in {"local", "proxy"} or mode == "local" and not development):
        raise SourceFetchFailure("source_fetch_mode_forbidden")
    service = command["kind"]=="youtube_source" and mode == "proxy" and bool(download_service_token)
    if command["kind"]=="youtube_source" and mode == "proxy" and not service:
        # A missing or malformed proxy secret fails before any native preflight.
        configured_proxy_routes(static_urls=static_proxy_urls, rotating_template=proxy_template)
    if command["kind"]=="youtube_source" and (type(command.get("maxSourceSeconds")) is not int or command["maxSourceSeconds"]<=0
            or command.get("maxShortSidePx") not in {1080,2160}):
        raise SourceFetchFailure("source_runtime_invalid")
    fingerprint = await verify_runtime(session, bun_executable=bun_executable)
    if fingerprint != command.get("toolchainFingerprint"):
        raise SourceFetchFailure("source_runtime_invalid", True)
    if command["kind"]=="direct_source":
        await direct_operation(session,package,work,bun_executable=bun_executable,sink_class=sink_class)
        return
    if service:
        await service_operation(session,package,work,token=download_service_token,bun_executable=bun_executable,sink_class=sink_class)
        return
    sink = sink_class(session, package, work, bun_executable=bun_executable)
    existing = ExistingSourceAudio(command["existingSourceAudio"]) if command["existingSourceAudio"] else None
    class SourceRuntime(runtime_class):
        async def resolve(self, source, proxy, directory):
            selected = await super().resolve(source, proxy, directory)
            # Metadata extraction is a real charged process. A reused Source
            # Audio can now receive its optional same-owner probe assignment.
            if existing is not None:
                await sink.refresh_optional_probe()
            return selected
    runtime = SourceRuntime(token_server_home=token_server_home, on_process_start=session.on_process_start,
        deadline_seconds=min(2700, session.remaining_seconds), bun_executable=bun_executable,
        cancel_event=session.cancel_event, assert_owned=session.assert_live, max_source_seconds=command["maxSourceSeconds"],
        sharper=command["maxShortSidePx"]>1080,
        on_download_progress=lambda percent: session.report_progress("downloading", percent))
    await fetch(YouTubeSource(command["mediaId"]), source_revision=command["sourceRevision"], mode=mode,
        development=development, work_directory=work, runtime=runtime, sink=sink,
        toolchain_fingerprint=fingerprint, proxy_template=proxy_template, static_proxy_urls=static_proxy_urls,
        deadline_seconds=min(2700, session.remaining_seconds), existing_audio=existing, project_id=command["projectId"], acquire_audio=command["audioPolicy"]!="none")


async def run_service_youtube_source(session: ExecutorSession, package: WorkPackage, work: Path, *, token: str,
                                     bun_executable="bun", sink_class=ScopedSourceSink, resolve=None, runtime=None):
    """A YouTube original through the download service. A 4K plan asks for the best picture
    up to 2160p first, once more when the service refuses the link; a file that cannot be used is
    replaced by 1080p in the same operation."""
    session.assert_live()
    runtime = runtime if runtime is not None else NativeFileRuntime(session, bun_executable=bun_executable)
    sink = sink_class(session, package, work, bun_executable=bun_executable)
    options = {"token": token, "resolve": resolve, "runtime": runtime, "sink": sink}
    if package.command["maxShortSidePx"] > 1080:
        directory = work / "sharper"
        directory.mkdir()
        try:
            await _publish_from_service(session, package, directory, max_short_side=2160, transfer_seconds=SHARPER_TRANSFER_SECONDS, remux_seconds=SHARPER_REMUX_SECONDS, **options)
            return
        except (SourceFetchFailure, SourceManifestError) as error:
            # These come before anything is published: the sink's own failures are control errors, and end the attempt.
            if error.code in {"source_link_unavailable", "ingest_max_duration_exceeded", "youtube_download_service_invalid"}:
                raise
            log_sharper_failure(error)
        session.assert_live()
        await asyncio.to_thread(shutil.rmtree, directory, True)
    await _publish_from_service(session, package, work, max_short_side=1080, transfer_seconds=2700, remux_seconds=1800, **options)


async def _publish_from_service(session, package, work: Path, *, token, resolve, runtime, sink, max_short_side: int, transfer_seconds: float, remux_seconds: float):
    """The direct-original path: one download, probe, hash, audio extracted from that same file, publish."""
    command, cap = package.command, package.command["maxSourceSeconds"]
    request = curl_request(work=work, on_start=session.on_process_start, cancel_event=session.cancel_event, max_short_side=max_short_side)
    async def link():
        found = await (resolve or resolve_service_download)(token, command["mediaId"],
            timeout=min(RESOLVE_SECONDS, max(1, session.remaining_seconds - 60)), request=request)
        session.assert_live()
        return found
    try:
        resolved = await link()
    except SourceFetchFailure as error:
        if max_short_side == 1080 or error.code != "source_provider_access_denied":
            raise
        # The service refuses some 2160p requests for a video it serves at another time.
        for _ in range(SECOND_TRY_WAIT_SECONDS):
            await asyncio.sleep(1)
            session.assert_live()
        try:
            resolved = await link()
        except SourceFetchFailure as again:
            log_sharper_second_try(again.code)
            raise
        log_sharper_second_try("served")
    # Refuse an over-cap video before paying for its transfer when the service
    # reports a duration; the measured probe below enforces it either way.
    if resolved.duration_seconds is not None and resolved.duration_seconds > cap:
        raise SourceFetchFailure("ingest_max_duration_exceeded")
    try:
        # The link allows three opens: one transfer attempt, and a failed transfer
        # is retryable so the operation's retry resolves a fresh link.
        path, content_type = await runtime.download({"provider": "direct", "url": resolved.url, "authorization": None}, work, attempts=1, timeout=transfer_seconds)
    except SourceFetchFailure as error:
        # A web page or an error body in place of the file is the service's fault too, never the person's link.
        if error.code in {"source_download_failed", "remote_download_failed", "remote_fetch_timeout", "remote_media_invalid_content_type"}:
            raise SourceFetchFailure("source_download_failed", True) from None
        raise
    # The service delivers fragmented MP4; renders need the index first.
    path = await runtime.remux_faststart(path, work, timeout=remux_seconds)
    try:
        # No padding: a short sound means the service cut the file, and the mismatch below downloads it again. A short
        # picture may be the video itself, so it only refuses the 2160p file, which 1080p replaces.
        await publish_original(session, package, work, path, "video/mp4", runtime=runtime, sink=sink, max_source_seconds=cap, pad_short_audio=False,
            whole_picture=max_short_side > 1080)
    except SourceFetchFailure as error:
        # YouTube's own sound and picture agree, so a file whose tracks do not was cut short on its way through the service.
        if error.code == "source_audio_video_mismatch":
            raise SourceFetchFailure("source_download_failed", True) from None
        raise


async def run_pin_source(session: ExecutorSession,package:WorkPackage,work:Path,*,bun_executable='bun',
                         verify_runtime=verify_source_runtime,pin_operation=None):
    from .pin_source_runtime import run_upload_pin
    session.assert_live();package.assert_session(session);command=package.command
    if package.function_name!='pin_source' or command.get('kind')!='upload_source':
        raise SourceFetchFailure('source_runtime_invalid')
    fingerprint=await verify_runtime(session,bun_executable=bun_executable)
    if fingerprint!=command.get('toolchainFingerprint'):raise SourceFetchFailure('source_runtime_invalid',True)
    await (pin_operation if pin_operation is not None else run_upload_pin)(session,package,work,bun_executable=bun_executable)
