"""Bounded file upload and conditional ranged pinning with scoped grants only."""
from __future__ import annotations

import asyncio
import base64
from collections import deque
from dataclasses import dataclass, field
import hashlib
import http.client
import os
from pathlib import Path
import re
import socket
import ssl
import sys
from threading import Event, Thread
import time
from typing import Awaitable, Callable, Mapping, Protocol
from urllib.parse import urlsplit

from . import log_context
from .fetch import FileSnapshot
from .http_pool import POOL, ConnectionPool, fresh_connection
from .manifest import MAX_SOURCE_BYTES

PART_SIZE_BYTES = 16 * 1024 * 1024
# A file of at most one part is one create-only PUT. Larger files are multipart.
SINGLE_PUT_MAX_BYTES = PART_SIZE_BYTES
MIN_PART_SIZE_BYTES = 5 * 1024 * 1024
MAX_CONCURRENCY = 8
SEND_CHUNK_BYTES = 64 * 1024
# Some hosts' connections to storage freeze for a minute or more, while a fresh
# connection usually works. Replaying 3,054 measured uploads, giving up on silence
# and reconnecting beat waiting out the request deadline, in time and in failures.
SEND_STALL_SECONDS = 10
PUT_REPLY_SECONDS = 20
PART_ATTEMPTS = 6


class MultipartTransferError(RuntimeError):
    """`code` says whether to retry. `network` says why it failed.

    `network` is true only when storage gave no HTTP answer: the socket failed,
    the body was cut or the exchange ran out of time. A refusal, an expired
    grant, a busy API or a cancellation is never network. A retry loop that
    gives up keeps it true only if every attempt failed that way, and only then
    does the caller record a transport fault that retires the container.
    """
    def __init__(self, code: str, *, network: bool = False):
        super().__init__(code)
        self.code, self.network = code, network


@dataclass(frozen=True)
class SignedGrant:
    url: str = field(repr=False)
    headers: Mapping[str, str] = field(default_factory=dict, repr=False)


@dataclass(frozen=True)
class MultipartDestination:
    artifact_id: str
    upload_id: str = field(repr=False)
    byte_length: int
    part_size_bytes: int = PART_SIZE_BYTES


@dataclass(frozen=True)
class CompletedPart:
    part_number: int
    etag: str
    checksum_sha256: str
    checksum_md5: str


@dataclass(frozen=True)
class CompletedObject:
    key: str
    etag: str
    byte_length: int
    sha256: str


@dataclass(frozen=True)
class TransferResponse:
    status: int
    headers: Mapping[str, str]
    body: bytes | memoryview = field(repr=False)


class MultipartControl(Protocol):
    async def authorize_part(self, part_number: int, byte_length: int, checksum_sha256: str, checksum_md5: str) -> SignedGrant: ...
    async def complete(self, parts: tuple[CompletedPart, ...], sha256: str) -> CompletedObject: ...
    async def abort(self, reason: str) -> None: ...


class SinglePutControl(Protocol):
    async def authorize_put(self) -> tuple[str, SignedGrant]: ...
    async def confirm(self) -> CompletedObject: ...
    async def read_back(self) -> CompletedObject | None: ...


class PinControl(MultipartControl, Protocol):
    async def authorize_source_range(self, start: int, end: int, source_etag: str) -> SignedGrant: ...


class TransferTransport(Protocol):
    async def request(self, grant: SignedGrant, method: str, body: bytes | None, headers: Mapping[str, str],
                      max_response_bytes: int, cancelled: Callable[[], bool]) -> TransferResponse: ...


def _header(headers: Mapping[str, str], name: str):
    return next((value for key, value in headers.items() if key.lower() == name.lower()), None)


def _etag(value: object):
    if not isinstance(value, str) or not re.fullmatch(r'[\x21-\x7e]{1,160}', value):
        raise MultipartTransferError('multipart_response_invalid')
    return value


class SignedHttpTransport:
    """No redirects, environment proxies, credentials or unbounded response bodies."""
    def __init__(self, *, timeout_seconds: float = 60, allow_loopback_http: bool = False, pool: ConnectionPool = POOL):
        if not 0 < timeout_seconds <= 60:
            raise MultipartTransferError('multipart_configuration_invalid')
        self._timeout, self._local, self._pool = timeout_seconds, allow_loopback_http, pool

    async def request(self, grant, method, body, headers, max_response_bytes, cancelled):
        stopped = Event()
        # The request thread can outlive this invocation. Its diagnostics keep
        # the IDs of the invocation that started it.
        task = asyncio.create_task(asyncio.to_thread(
            self._request, grant, method, body, headers, max_response_bytes,
            lambda: stopped.is_set() or cancelled(), log_context.fields(),
        ))
        try:
            return await asyncio.shield(task)
        except BaseException:
            stopped.set()
            while not task.done():
                try:
                    await asyncio.shield(task)
                except asyncio.CancelledError:
                    continue
                except Exception:
                    break
            try:
                task.result()
            except BaseException:
                pass
            raise

    def _request(self, grant, method, body, headers, max_response_bytes, cancelled, log_fields=None):
        try:
            parsed = urlsplit(grant.url)
            local = self._local and parsed.scheme == 'http' and parsed.hostname in {'localhost', '127.0.0.1', '::1'}
            if (parsed.scheme != 'https' and not local or not parsed.hostname or parsed.username is not None
                    or parsed.fragment or len(grant.url) > 8192 or method not in {'GET', 'PUT'}
                    or not 0 <= max_response_bytes <= PART_SIZE_BYTES):
                raise ValueError()
            combined = {}
            for name, value in [*grant.headers.items(), *headers.items()]:
                if not isinstance(name, str):
                    raise ValueError()
                name = name.lower()
                existing = combined.get(name)
                if existing is not None and existing != value:
                    raise ValueError()
                combined[name] = value
            if any(not isinstance(name, str) or not isinstance(value, str) or re.search(r'[\r\n\x00]', name + value)
                   for name, value in combined.items()):
                raise ValueError()
        except (ValueError, TypeError):
            raise MultipartTransferError('multipart_grant_invalid') from None
        connection = self._pool.take('http' if local else 'https', parsed.hostname, parsed.port or (80 if local else 443),
            min(self._timeout, SEND_STALL_SECONDS) if body is not None else self._timeout)
        reused = connection.sock is not None
        finished = Event()
        started = time.monotonic()
        deadline = started + self._timeout
        wall_deadline = time.time() + self._timeout
        active_socket = None
        abort_reason = None
        def monitor():
            nonlocal abort_reason
            while not finished.wait(0.05):
                is_cancelled = cancelled()
                if is_cancelled or time.monotonic() >= deadline or time.time() >= wall_deadline:
                    abort_reason = 'cancelled' if is_cancelled else 'deadline'
                    # HTTPResponse owns the socket after Connection:close.
                    # connection.close() alone cannot interrupt that read.
                    sock = connection.sock or active_socket
                    if sock is not None:
                        try:
                            sock.shutdown(socket.SHUT_RDWR)
                        except OSError:
                            pass
                    connection.close()
                    return
        watcher = Thread(target=monitor, daemon=True)
        watcher.start()
        phase, status, size, sent = 'request', None, 0, 0
        response, reusable = None, False
        def chunks():
            # Each chunk restarts the socket timeout, so it measures silence
            # instead of the whole body.
            nonlocal sent
            view = memoryview(body)
            while sent < len(view):
                yield view[sent:sent + SEND_CHUNK_BYTES]
                sent = min(sent + SEND_CHUNK_BYTES, len(view))
        try:
            if cancelled():
                raise MultipartTransferError('multipart_cancelled')
            target = parsed.path or '/'
            if parsed.query:
                target += '?' + parsed.query
            connection.request(method, target, body=None if body is None else chunks(), headers=combined)
            active_socket = connection.sock
            if body is not None:
                active_socket.settimeout(min(self._timeout, PUT_REPLY_SECONDS))
            phase = 'response_headers'
            response = connection.getresponse()
            status = response.status
            if status >= 400:
                # Callers act on an error's status alone. Its body is never
                # read, so a short range's size cap cannot hide a 403 that
                # needs a fresh grant, and the unread connection is closed.
                return TransferResponse(status, dict(response.getheaders()), b'')
            phase = 'response_body'
            if response.length is not None and response.length > max_response_bytes:
                raise MultipartTransferError('multipart_response_too_large')
            buffer, size = bytearray(max_response_bytes + 1), 0
            while received := response.readinto(memoryview(buffer)[size:]):
                size += received
                if size > max_response_bytes:
                    raise MultipartTransferError('multipart_response_too_large')
            if cancelled():
                raise MultipartTransferError('multipart_cancelled')
            if abort_reason == 'deadline' or time.monotonic() >= deadline or time.time() >= wall_deadline:
                # The watchdog cut a body that was still arriving. That is a slow
                # exchange, not cancelled work: it is retried as a network failure.
                raise TimeoutError()
            # readinto() can return EOF without raising IncompleteRead while a
            # declared Content-Length still has bytes outstanding.
            if response.length is not None and response.length > 0:
                raise http.client.IncompleteRead(b'', response.length)
            reusable = True
            return TransferResponse(response.status, dict(response.getheaders()), memoryview(buffer)[:size])
        except (OSError, http.client.HTTPException) as error:
            if isinstance(error, ssl.SSLCertVerificationError): kind = 'tls_certificate'
            elif isinstance(error, ssl.SSLError): kind = 'tls'
            elif isinstance(error, TimeoutError): kind = 'timeout'
            elif isinstance(error, socket.gaierror): kind = 'dns'
            elif isinstance(error, http.client.IncompleteRead): kind = 'incomplete_body'
            elif isinstance(error, http.client.RemoteDisconnected): kind = 'disconnected'
            elif isinstance(error, ConnectionError): kind = 'connection'
            elif isinstance(error, http.client.HTTPException): kind = 'http'
            else: kind = 'os'
            # Do not log exception text, URLs, keys or headers. These fixed
            # facts distinguish network failures from owner/deadline shutdown.
            print(log_context.line({'level': 'warn', 'message': 'native_storage_transport_failed', 'method': method,
                'phase': phase, 'failureKind': kind, 'status': status, 'abortReason': abort_reason,
                'errno': error.errno if isinstance(error, OSError) and type(error.errno) is int else None,
                'sentRequestBytes': sent, 'bufferedResponseBytes': size, 'maxResponseBytes': max_response_bytes,
                'reusedConnection': reused, 'elapsedMs': round((time.monotonic() - started) * 1000)}, log_fields),
                file=sys.stderr, flush=True)
            # A socket cut because the work was cancelled is not a storage fault.
            raise MultipartTransferError('multipart_transport_failed', network=abort_reason != 'cancelled') from None
        finally:
            finished.set()
            # The watchdog must be gone before a connection can serve another request.
            watcher.join(timeout=1)
            if not (reusable and abort_reason is None and not watcher.is_alive() and self._pool.give(connection, response)):
                if response is not None:
                    response.close()
                connection.close()


def _validate(destination: MultipartDestination, concurrency: int):
    if (type(destination.byte_length) is not int or not 0 < destination.byte_length <= MAX_SOURCE_BYTES
            or type(destination.part_size_bytes) is not int or not MIN_PART_SIZE_BYTES <= destination.part_size_bytes <= PART_SIZE_BYTES
            or type(concurrency) is not int or not 1 <= concurrency <= MAX_CONCURRENCY
            or not destination.artifact_id or not destination.upload_id):
        raise MultipartTransferError('multipart_configuration_invalid')


async def _abort(control: MultipartControl):
    try:
        await asyncio.wait_for(control.abort('native_transfer_failed'), timeout=5)
    except BaseException:
        # The API retains the upload ID for recovery and orphan cleanup.
        pass


async def _transfer(destination: MultipartDestination, *, read: Callable[[int, int], Awaitable[bytes]],
                    control: MultipartControl, transport: TransferTransport, assert_owned: Callable[[], None],
                    cancel_event: Event, concurrency: int, verify: Callable[[], None], expected_sha256: str | None,
                    part_attempts: int = PART_ATTEMPTS):
    _validate(destination, concurrency)
    failed = Event()
    active: set[asyncio.Task] = set()
    first_error: list[BaseException] = []
    def live():
        if failed.is_set() or cancel_event.is_set():
            raise MultipartTransferError('multipart_cancelled')
        assert_owned()
    async def part(number: int):
        start = (number - 1) * destination.part_size_bytes
        end = min(start + destination.part_size_bytes, destination.byte_length)
        body = None
        unanswered = True
        for attempt in range(part_attempts):
            live()
            try:
                # Every retry follows a failure and opens new connections.
                with fresh_connection(attempt > 0):
                    if body is None:
                        body = await read(start, end)
                        if len(body) != end - start:
                            raise MultipartTransferError('multipart_short_read')
                    checksum = base64.b64encode(hashlib.sha256(body).digest()).decode('ascii')
                    md5 = hashlib.md5(body, usedforsecurity=False).digest()
                    checksum_md5 = base64.b64encode(md5).decode("ascii")
                    grant = await control.authorize_part(number, len(body), checksum, checksum_md5)
                    live()
                    response = await transport.request(grant, 'PUT', body,
                        {'Content-Length': str(len(body)), 'Content-MD5': checksum_md5}, 65536,
                        lambda: failed.is_set() or cancel_event.is_set())
                    if response.status in {403, 408, 429, 500, 502, 503, 504}:
                        raise MultipartTransferError('multipart_transport_failed')
                    if response.status != 200:
                        raise MultipartTransferError('multipart_part_refused')
                    etag = _etag(_header(response.headers, 'etag'))
                    if etag not in {md5.hex(), f'"{md5.hex()}"'}:
                        raise MultipartTransferError('multipart_part_checksum_mismatch')
                    return CompletedPart(number, etag, checksum, checksum_md5), body
            except MultipartTransferError as error:
                # An HTTP answer, a refused grant or a busy API on any attempt
                # shows this container could reach its peers.
                unanswered = unanswered and error.network
                if error.code != 'multipart_transport_failed' or attempt == part_attempts - 1:
                    error.network = unanswered
                    raise
        raise MultipartTransferError('multipart_transport_failed')
    async def guarded_part(number: int):
        try:
            return await part(number)
        except BaseException as error:
            if not failed.is_set():
                first_error.append(error)
                failed.set()
                for sibling in active:
                    if sibling is not asyncio.current_task():
                        sibling.cancel()
            raise
    def schedule(number: int):
        task = asyncio.create_task(guarded_part(number))
        active.add(task)
        task.add_done_callback(active.discard)
        return task
    count = (destination.byte_length + destination.part_size_bytes - 1) // destination.part_size_bytes
    pending: deque[asyncio.Task] = deque()
    parts, digest, next_number, completing = [], hashlib.sha256(), 1, False
    try:
        live()
        while next_number <= min(concurrency, count):
            pending.append(schedule(next_number))
            next_number += 1
        while pending:
            task = pending.popleft()
            uploaded, body = await task
            digest.update(body)
            parts.append(uploaded)
            del task, body
            if next_number <= count:
                live()
                pending.append(schedule(next_number))
                next_number += 1
        verify()
        sha256 = digest.hexdigest()
        if expected_sha256 is not None and sha256 != expected_sha256:
            raise MultipartTransferError('multipart_source_changed')
        live()
        completing = True
        # The API alone completes the upload and verifies target HEAD. If the
        # acknowledgement is lost, never infer that this object is unreferenced.
        result = await control.complete(tuple(parts), sha256)
        if result.byte_length != destination.byte_length or result.sha256 != sha256:
            raise MultipartTransferError('multipart_completion_unconfirmed')
        return result
    except BaseException:
        failed.set()
        for task in pending:
            task.cancel()
        await asyncio.gather(*pending, return_exceptions=True)
        if not completing:
            await _abort(control)
        if first_error:
            raise first_error[0]
        raise


async def upload_file(path: Path, destination: MultipartDestination, *, control: MultipartControl,
                      transport: TransferTransport, assert_owned: Callable[[], None], cancel_event: Event,
                      concurrency: int = MAX_CONCURRENCY, expected_sha256: str | None = None,
                      part_attempts: int = PART_ATTEMPTS):
    _validate(destination, concurrency)
    try:
        handle = os.open(path, os.O_RDONLY | getattr(os, 'O_NOFOLLOW', 0))
    except OSError:
        await _abort(control)
        raise MultipartTransferError('multipart_source_invalid') from None
    transferring = False
    try:
        snapshot = FileSnapshot.read(path)
        if snapshot.size != destination.byte_length or os.fstat(handle).st_ino != snapshot.inode:
            raise MultipartTransferError('multipart_source_changed')
        def unchanged():
            if FileSnapshot.read(path) != snapshot:
                raise MultipartTransferError('multipart_source_changed')
        async def read(start, end):
            unchanged()
            body = await asyncio.to_thread(os.pread, handle, end - start, start)
            unchanged()
            return body
        transferring = True
        return await _transfer(destination, read=read, control=control, transport=transport, assert_owned=assert_owned,
                               cancel_event=cancel_event, concurrency=concurrency, verify=unchanged, expected_sha256=expected_sha256,
                               part_attempts=part_attempts)
    except BaseException:
        if not transferring:
            await _abort(control)
        raise
    finally:
        os.close(handle)


async def put_file(path: Path, byte_length: int, *, control: SinglePutControl, transport: TransferTransport,
                   assert_owned: Callable[[], None], cancel_event: Event, expected_sha256: str,
                   attempts: int = PART_ATTEMPTS) -> CompletedObject:
    """One create-only PUT. A retry after a lost answer meets 412, and only the API's
    read-back of the stored length and SHA-256 turns that into success."""
    if type(byte_length) is not int or not 0 < byte_length <= SINGLE_PUT_MAX_BYTES or not 1 <= attempts <= PART_ATTEMPTS:
        raise MultipartTransferError('multipart_configuration_invalid')
    def live():
        if cancel_event.is_set():
            raise MultipartTransferError('multipart_cancelled')
        assert_owned()
    live()
    try:
        handle = os.open(path, os.O_RDONLY | getattr(os, 'O_NOFOLLOW', 0))
    except OSError:
        raise MultipartTransferError('multipart_source_invalid') from None
    try:
        snapshot = FileSnapshot.read(path)
        if snapshot.size != byte_length or os.fstat(handle).st_ino != snapshot.inode:
            raise MultipartTransferError('multipart_source_changed')
        body = await asyncio.to_thread(os.pread, handle, byte_length, 0)
        if len(body) != byte_length or FileSnapshot.read(path) != snapshot or hashlib.sha256(body).hexdigest() != expected_sha256:
            raise MultipartTransferError('multipart_source_changed')
    finally:
        os.close(handle)
    def exact(completed, key):
        # Only the API's read-back of the stored length and SHA-256 proves these bytes are at the key.
        if (key is not None and completed.key != key) or completed.byte_length != byte_length or completed.sha256 != expected_sha256:
            raise MultipartTransferError('multipart_completion_unconfirmed')
        return completed
    # `maybe_stored`: some PUT went out without a definite answer (none at all, 408 or 5xx), so R2 may hold it.
    unanswered, maybe_stored, key = True, False, None
    for attempt in range(attempts):
        live()
        sending = False
        try:
            # Every retry follows a failure and opens new connections.
            with fresh_connection(attempt > 0):
                key, grant = await control.authorize_put()
                live()
                sending = True
                response = await transport.request(grant, 'PUT', body, {}, 65536, cancel_event.is_set)
                sending = False
            if response.status == 200:
                return CompletedObject(key, _etag(_header(response.headers, 'etag')), byte_length, expected_sha256)
            if response.status == 412:
                # The key already holds an object: this PUT's own, whose answer was lost, or one we must not accept.
                return exact(await control.confirm(), key)
            # 408 and any 5xx may have stored the bytes; 403 and 429 refused them first. All are retried.
            ambiguous = response.status == 408 or 500 <= response.status < 600
            maybe_stored = maybe_stored or ambiguous
            if ambiguous or response.status in {403, 429}:
                raise MultipartTransferError('multipart_transport_failed')
            raise MultipartTransferError('multipart_part_refused')
        except MultipartTransferError as error:
            maybe_stored = maybe_stored or sending
            # An HTTP answer, a refused grant or a busy API on any attempt
            # shows this container could reach its peers.
            unanswered = unanswered and error.network
            if error.code != 'multipart_transport_failed' or attempt == attempts - 1:
                error.network = unanswered
                if error.code == 'multipart_transport_failed' and maybe_stored:
                    # An unanswered PUT may have landed. One read-back while authority holds decides;
                    # nothing at the key, or no answer, leaves this failure as it was.
                    try:
                        live()
                        stored = await control.read_back()
                    except Exception:
                        raise error from None
                    if stored is not None:
                        return exact(stored, key)
                raise
    raise MultipartTransferError('multipart_transport_failed')


async def pin_source(destination: MultipartDestination, *, source_etag: str, control: PinControl,
                     transport: TransferTransport, assert_owned: Callable[[], None], cancel_event: Event,
                     concurrency: int = MAX_CONCURRENCY, expected_sha256: str | None = None):
    _validate(destination, concurrency)
    _etag(source_etag)
    async def read(start, end):
        assert_owned()
        grant = await control.authorize_source_range(start, end, source_etag)
        response = await transport.request(grant, 'GET', None,
            {'If-Match': source_etag, 'Range': f'bytes={start}-{end - 1}'}, end - start,
            cancel_event.is_set)
        if response.status == 412:
            raise MultipartTransferError('multipart_source_changed')
        if response.status in {403, 408, 429, 500, 502, 503, 504}:
            raise MultipartTransferError('multipart_transport_failed')
        if (response.status != 206 or _header(response.headers, 'etag') != source_etag
                or _header(response.headers, 'content-range') != f'bytes {start}-{end - 1}/{destination.byte_length}'
                or _header(response.headers, 'content-length') != str(end - start)):
            raise MultipartTransferError('multipart_source_changed')
        return response.body
    return await _transfer(destination, read=read, control=control, transport=transport, assert_owned=assert_owned,
                           cancel_event=cancel_event, concurrency=concurrency, verify=assert_owned, expected_sha256=expected_sha256)
