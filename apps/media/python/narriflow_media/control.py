"""Signed executor commands and invocation-local lease ownership.

No credentials are discovered from the environment. HTTPS transport identity
never replaces the API's durable domain fence and replay receipt.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime
import http.client
import json
import logging
import math
from queue import Full, Queue
import re
import socket
from threading import Event, Lock, Thread
import time
from typing import Any, Callable, Mapping, Protocol
from urllib.parse import urlsplit
from uuid import uuid4, UUID

from . import log_context
from .http_pool import POOL, ConnectionPool, fresh_connection
from .signing import COMMAND_MAX_BYTES, sign_execution_request

TARGET = '/api/execution/command'
MAX_RESPONSE_BYTES = 64 * 1024
# One delivery keeps retrying for most of a 120s lease: commits from a batch of
# clips arrive together, and a queue is not a reason to cancel healthy work.
COMMAND_WINDOW_SECONDS = 90
RENEW_INTERVAL_SECONDS = 30
# Progress is a cosmetic signal with a fixed write budget: a rise of 10 points
# at least 5 s after the last send, one at a time, at most 10 per execution.
PROGRESS_STEP_POINTS = 10
PROGRESS_INTERVAL_SECONDS = 5
PROGRESS_MAX_SENDS = 10
PROGRESS_COMMAND_SECONDS = 15
_PROGRESS_PHASES = {'acquiring', 'downloading', 'uploading', 'preparing', 'encoding', 'delivering'}
# Replies that let work go on. Any other reply ends the work and always gets
# a cancellation line, even when the work had already stopped.
_CONTINUING_REPLIES = {'renewed', 'started'}
_logger = logging.getLogger(__name__)
# One blocked sink can retain only one active and two pending sanitized
# records: room for a first cancellation and a late reply that races it.
# Native permission, renewal and close paths never wait for a flush.
_diagnostics: Queue[str] = Queue(maxsize=2)


def _dispatch_diagnostics():
    while True:
        record = _diagnostics.get()
        try:
            _logger.warning(record)
        except Exception:
            pass
        finally:
            _diagnostics.task_done()


try:
    Thread(target=_dispatch_diagnostics, name='execution-diagnostics', daemon=True).start()
except RuntimeError:
    pass  # An unavailable diagnostic thread must not reject native work.

_CANCELLATION_ERRORS = {
    'execution_transport_unavailable': 'transport', 'execution_command_deadline': 'deadline',
    'execution_clock_changed': 'clock', 'execution_response_invalid': 'response',
    'execution_response_too_large': 'response', 'execution_command_refused': 'refused',
    'execution_authority_lost': 'authority',
}


class ExecutionControlError(RuntimeError):
    def __init__(self, code: str, status: int | None = None):
        super().__init__(code)
        self.code, self.status = code, status


def is_network_fault(error: BaseException) -> bool:
    """No attempt of the exchange got any HTTP answer from the API.

    An exhausted retry that ended on a 5xx carries that status: the API was
    reachable and only busy, which says nothing about this container."""
    return isinstance(error, ExecutionControlError) and error.code == 'execution_transport_unavailable' and error.status is None


@dataclass(frozen=True)
class ControlResponse:
    status: int
    headers: Mapping[str, str]
    body: bytes = field(repr=False)


@dataclass(frozen=True)
class CommandResult:
    disposition: Mapping[str, Any] = field(repr=False)
    server_time_upper: float
    received_monotonic: float
    received_wall: float


class _PermissionEvent(Event):
    """Native owners poll this event even while no renewal request is due."""
    def __init__(self, permitted: Callable[[], bool]):
        super().__init__()
        self._permitted = permitted

    def is_set(self):
        if not super().is_set() and not self._permitted():
            self.set()
        return super().is_set()


class ControlTransport(Protocol):
    def __call__(self, origin: str, target: str, body: bytes,
                 headers: Mapping[str, str], timeout: float) -> ControlResponse: ...


def _https(origin: str, target: str, body: bytes, headers: Mapping[str, str], timeout: float, *, pool: ConnectionPool = POOL):
    parsed = urlsplit(origin)
    connection = pool.take('https', parsed.hostname, parsed.port or 443, timeout)
    active_socket, response, reusable = None, None, False
    interrupted = Event()
    def interrupt():
        interrupted.set()
        sock = connection.sock or active_socket
        if sock is not None:
            try:
                sock.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
        connection.close()
    finished = Event()
    end_mono, end_wall = time.monotonic() + timeout, time.time() + timeout
    def monitor():
        while not finished.wait(0.05):
            if time.monotonic() >= end_mono or time.time() >= end_wall:
                interrupt()
                return
    watcher = Thread(target=monitor, daemon=True)
    watcher.start()
    try:
        connection.request('POST', target, body=body, headers=dict(headers))
        active_socket = connection.sock
        response = connection.getresponse()
        if response.status >= 400:
            # A refusal carries its status, never a command result. Its body is
            # not read, so a cut error body still counts as an HTTP answer.
            return ControlResponse(response.status, dict(response.getheaders()), b'')
        chunks, size = [], 0
        while chunk := response.read1(min(8192, MAX_RESPONSE_BYTES + 1 - size)):
            size += len(chunk)
            if size > MAX_RESPONSE_BYTES:
                raise ExecutionControlError('execution_response_too_large')
            chunks.append(chunk)
        # read1() returns EOF without raising while a declared Content-Length
        # still has bytes outstanding. A cut reply is a transport failure: the
        # caller replays the same signed delivery on a new connection.
        if response.length is not None and response.length > 0:
            raise http.client.IncompleteRead(b''.join(chunks), response.length)
        reusable = True
        return ControlResponse(response.status, dict(response.getheaders()), b''.join(chunks))
    finally:
        finished.set()
        # The watchdog must be gone before a connection can serve another command.
        watcher.join(timeout=1)
        if not (reusable and not interrupted.is_set() and not watcher.is_alive() and pool.give(connection, response)):
            connection.close()


def _instant(value: object) -> float:
    try:
        if not isinstance(value, str) or len(value) > 40 or not value.endswith('Z'):
            raise ValueError()
        result = datetime.fromisoformat(value[:-1] + '+00:00').timestamp()
        if not math.isfinite(result) or result <= 0:
            raise ValueError()
        return result
    except (ValueError, OverflowError):
        raise ExecutionControlError('execution_response_invalid') from None


def _disposition(value: object):
    if not isinstance(value, dict):
        raise ExecutionControlError('execution_response_invalid')
    kind = value.get('disposition')
    fields = {
        'acquired': {'fence', 'serverTime', 'leaseExpiresAt', 'operationDeadlineAt'},
        'already_owned': {'leaseExpiresAt'}, 'busy': {'leaseExpiresAt'}, 'renewed': {'leaseExpiresAt'},
        'started': set(), 'committed': {'artifactId'}, 'progress_recorded': set(), 'released': {'dueAt'},
        'retry_due': {'dueAt'}, 'completed': set(), 'failed': {'failureCode'}, 'cancelled': set(),
        'expired': set(), 'superseded': set(), 'publication_recorded': {'result'},
    }
    optional = {'renderGroup'} if kind == 'committed' else set()
    if not isinstance(kind, str) or kind not in fields or not fields[kind] | {'disposition'} <= set(value) <= fields[kind] | {'disposition'} | optional:
        raise ExecutionControlError('execution_response_invalid')
    if 'renderGroup' in value:
        group = value['renderGroup']
        if (not isinstance(group, dict) or set(group) != {'status', 'requested', 'succeeded', 'failed', 'superseded'} or
                group['status'] not in {'queued', 'completed', 'partial', 'failed', 'superseded'} or
                any(type(group[name]) is not int or not 0 <= group[name] <= 4 for name in ('requested', 'succeeded', 'failed', 'superseded')) or
                group['requested'] < 1):
            raise ExecutionControlError('execution_response_invalid')
        settled = group['succeeded'] + group['failed'] + group['superseded']
        consistent = (settled < group['requested'] if group['status'] == 'queued' else
            settled == group['requested'] and (
                group['superseded'] == group['requested'] if group['status'] == 'superseded' else
                group['succeeded'] > 0 and group['failed'] == 0 if group['status'] == 'completed' else
                group['succeeded'] > 0 and group['failed'] > 0 if group['status'] == 'partial' else
                group['failed'] > 0 and group['succeeded'] == 0))
        if not consistent:
            raise ExecutionControlError('execution_response_invalid')
    for name in ('serverTime', 'leaseExpiresAt', 'operationDeadlineAt', 'dueAt'):
        if name in value and value[name] is not None:
            _instant(value[name])
    if kind == 'publication_recorded':
        result = value['result']
        if not isinstance(result,dict):
            raise ExecutionControlError('execution_response_invalid')
        if result.get('kind') == 'recorded':
            if set(result) != {'kind'}:
                raise ExecutionControlError('execution_response_invalid')
        elif result.get('kind') == 'settled':
            required={'kind','outcome','attemptId','socialPostId'}
            if (not required <= set(result) <= required | {'nextActionAt','nextAttemptId','code'} or
                    result['outcome'] not in {'posted','inbox_delivered','failed','needs_attention','processing','reconciling','retry_scheduled','interrupted'}):
                raise ExecutionControlError('execution_response_invalid')
            try:
                for name in ('attemptId','socialPostId','nextAttemptId'):
                    if name in result and (not isinstance(result[name],str) or str(UUID(result[name])) != result[name]):raise ValueError()
            except ValueError:
                raise ExecutionControlError('execution_response_invalid') from None
            if 'nextActionAt' in result:_instant(result['nextActionAt'])
            if 'code' in result and (not isinstance(result['code'],str) or not re.fullmatch(r'[a-z][a-z0-9_]{0,99}',result['code'])):
                raise ExecutionControlError('execution_response_invalid')
        else:
            raise ExecutionControlError('execution_response_invalid')
    if kind == 'acquired':
        if (not isinstance(value['fence'], dict) or _instant(value['leaseExpiresAt']) <= _instant(value['serverTime'])
                or _instant(value['leaseExpiresAt']) > _instant(value['operationDeadlineAt'])):
            raise ExecutionControlError('execution_response_invalid')
    return value


class ExecutionControlClient:
    def __init__(self, *, origin: str, key_id: str, key: bytes,
                 transport: ControlTransport = _https, clock: Callable[[], float] = time.time,
                 timeout_seconds: float = 20, max_attempts: int = 4, retry_delay_seconds: float = 0.25,
                 device_session_token: str | None = None):
        try:
            parsed = urlsplit(origin)
            if (parsed.scheme != 'https' or not parsed.hostname or parsed.path not in {'', '/'} or parsed.query
                    or parsed.fragment or parsed.username is not None or parsed.password is not None
                    or parsed.port is not None and not 0 < parsed.port <= 65535
                    or any(ord(char) <= 32 for char in origin)):
                raise ValueError()
            if not isinstance(key_id, str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,64}', key_id):
                raise ValueError()
            if not isinstance(key, bytes) or not 32 <= len(key) <= 64:
                raise ValueError()
            if device_session_token is not None and (not isinstance(device_session_token, str) or not 1 <= len(device_session_token) <= 2048
                    or not re.fullmatch(r'[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+', device_session_token)):
                raise ValueError()
            if not 0 < timeout_seconds <= 20 or type(max_attempts) is not int or not 1 <= max_attempts <= 4 or not 0 <= retry_delay_seconds <= 1:
                raise ValueError()
        except (ValueError, TypeError):
            raise ExecutionControlError('execution_client_invalid') from None
        self._origin, self._key_id, self._key = origin.rstrip('/'), key_id, key
        self._transport, self._clock = transport, clock
        self._timeout, self._attempts, self._delay = timeout_seconds, max_attempts, retry_delay_seconds
        self._device_session_token = device_session_token

    def command(self, command: Mapping[str, Any], *,
                deadline_monotonic: float | Callable[[], float] | None = None, max_attempts: int | None = None) -> CommandResult:
        return self._post(TARGET, command, _disposition, deadline_monotonic=deadline_monotonic, max_attempts=max_attempts)

    def _post(self, target: str, command: Mapping[str, Any], parse: Callable[[object], Mapping[str, Any]],
              *, deadline_monotonic: float | Callable[[], float] | None = None, max_attempts: int | None = None) -> CommandResult:
        attempts = self._attempts if max_attempts is None else max(1, min(self._attempts, max_attempts))
        if self._device_session_token is not None:
            if target not in {'/api/execution/command', '/api/execution/transfer'}:
                raise ExecutionControlError('execution_client_invalid')
            target = target.replace('/api/execution/', '/api/dev-device/execution/')
        try:
            body = json.dumps(command, separators=(',', ':'), sort_keys=True, allow_nan=False).encode()
            if len(body) > COMMAND_MAX_BYTES:
                raise ValueError()
        except (ValueError, TypeError, UnicodeError):
            raise ExecutionControlError('execution_command_invalid') from None
        signature = sign_execution_request(key_id=self._key_id, key=self._key, audience='dev-device' if self._device_session_token else 'executor-control',
                                           method='POST', target=target, body=body,
                                           timestamp=int(self._clock()), delivery_id=str(uuid4()))
        headers = {'Content-Type': 'application/json', 'Accept': 'application/json', 'Cache-Control': 'no-store',
                   'X-Execution-Signature': json.dumps(signature, separators=(',', ':'))}
        if self._device_session_token is not None:
            headers['X-Local-Fetch-Session'] = self._device_session_token
        # A delivery's exact bytes, signature timestamp and ID never change on
        # a transport retry. The whole sequence is shorter than the 300s window.
        initial_mono, initial_wall = time.monotonic(), self._clock()
        # A callable deadline is read again before each attempt and before a
        # reply is accepted, so a lease renewed meanwhile extends it.
        def limit():
            current = deadline_monotonic() if callable(deadline_monotonic) else deadline_monotonic
            return min(initial_mono + COMMAND_WINDOW_SECONDS, current or float('inf'))
        answered = None
        for attempt in range(attempts):
            end = limit()
            if abs((self._clock() - initial_wall) - (time.monotonic() - initial_mono)) > 1:
                raise ExecutionControlError('execution_clock_changed')
            remaining = min(end - time.monotonic(), COMMAND_WINDOW_SECONDS - (self._clock() - initial_wall))
            if remaining <= 0:
                raise ExecutionControlError('execution_command_deadline')
            began, began_wall = time.monotonic(), self._clock()
            try:
                # A retry follows a failure, so it never takes another idle socket.
                with fresh_connection(attempt > 0):
                    response = self._transport(self._origin, target, body, headers, min(self._timeout, remaining))
            except (OSError, TimeoutError, http.client.HTTPException):
                response = None
            received, received_wall = time.monotonic(), self._clock()
            if abs((received_wall - began_wall) - (received - began)) > 1:
                raise ExecutionControlError('execution_clock_changed')
            if response is not None and response.status == 200:
                if received >= limit() or received_wall - initial_wall >= COMMAND_WINDOW_SECONDS or len(response.body) > MAX_RESPONSE_BYTES:
                    raise ExecutionControlError('execution_command_deadline')
                try:
                    disposition = parse(json.loads(response.body))
                    server_time = next(value for name, value in response.headers.items() if name.lower() == 'x-execution-server-time')
                    # The current TLS response header is fresh even if the body
                    # is an old inbox receipt. Add the whole RTT and the API's
                    # one-second timestamp quantization conservatively.
                    server_upper = _instant(server_time) + 1 + max(received - began, received_wall - began_wall)
                    return CommandResult(disposition, server_upper, received, received_wall)
                except (ValueError, UnicodeError, StopIteration):
                    raise ExecutionControlError('execution_response_invalid') from None
            if response is not None and response.status not in {408, 425, 429, 500, 502, 503, 504}:
                raise ExecutionControlError('execution_command_refused', response.status)
            if response is not None:
                answered = response.status
            if attempt + 1 < attempts:
                time.sleep(min(self._delay * (2 ** attempt), max(0, limit() - time.monotonic())))
        raise ExecutionControlError('execution_transport_unavailable', answered)


class ExecutorSession:
    """One random owner per invocation, with renewal only after native start."""
    @classmethod
    def acquire(cls, client: ExecutionControlClient, *, reference: Mapping[str, Any], attempt_token: str,
                max_operation_seconds: float = 45 * 60):
        if not 0 < max_operation_seconds <= 24 * 60 * 60:
            raise ExecutionControlError('execution_client_invalid')
        owner = str(uuid4())
        fence = {'reference': dict(reference), 'attemptToken': attempt_token, 'owner': owner}
        result = client.command({'action': 'acquire', **fence, 'leaseSeconds': 120})
        if result.disposition['disposition'] != 'acquired':
            raise ExecutionControlError('execution_not_acquired')
        if result.disposition['fence'] != fence:
            raise ExecutionControlError('execution_response_invalid')
        lease = result.received_monotonic + _instant(result.disposition['leaseExpiresAt']) - result.server_time_upper
        deadline = min(result.received_monotonic + max_operation_seconds,
                       result.received_monotonic + _instant(result.disposition['operationDeadlineAt']) - result.server_time_upper)
        lease_wall = result.received_wall + lease - result.received_monotonic
        deadline_wall = result.received_wall + deadline - result.received_monotonic
        if (min(lease, deadline) - time.monotonic() <= 5 or min(lease_wall, deadline_wall) - client._clock() <= 5
                or abs((client._clock() - result.received_wall) - (time.monotonic() - result.received_monotonic)) > 1):
            raise ExecutionControlError('execution_authority_lost')
        return cls(client, fence, lease, deadline, lease_wall, deadline_wall, result.received_wall, result.received_monotonic)

    def __init__(self, client: ExecutionControlClient, fence: Mapping[str, Any], lease: float, deadline: float,
                 lease_wall: float, deadline_wall: float, anchor_wall: float, anchor_mono: float):
        self._client, self._fence = client, dict(fence)
        self._lease, self._deadline = lease, deadline
        self._lease_wall, self._deadline_wall = lease_wall, deadline_wall
        self._anchor_wall, self._anchor_mono = anchor_wall, anchor_mono
        self._stop = Event()
        self._state_lock, self._start_lock = Lock(), Lock()
        self._diagnostic_lock, self._cancel_logged = Lock(), False
        # Renewal and helper threads can outlive this invocation's binding.
        self._log_fields = log_context.fields()
        self.transport_faulted = False
        # Every command, transfer, renewal and live authority check is a numbered exchange.
        # A commit's render group status counts only while it is still the latest.
        self._exchanges = 0
        self._commit_outcome: tuple[int, str] | None = None
        self.cancel_event = _PermissionEvent(self._permission_live)
        self._started = False
        self._renewal: Thread | None = None
        self._progress_lock = Lock()
        self._progress_busy, self._progress_sent = False, 0
        self._progress_value, self._progress_at = 0, time.monotonic()

    @property
    def fence(self):
        # A caller must not mutate the reference held by subsequent commands.
        return json.loads(json.dumps(self._fence))

    @property
    def remaining_seconds(self):
        self.assert_live()
        return max(0, min(self._deadline - time.monotonic(), self._deadline_wall - self._client._clock()))

    def _permission_live(self):
        with self._state_lock:
            mono, wall = time.monotonic(), self._client._clock()
            stopped = self._stop.is_set()
            permitted = (not stopped and mono < min(self._lease, self._deadline)
                    and wall < min(self._lease_wall, self._deadline_wall)
                    and abs((wall - self._anchor_wall) - (mono - self._anchor_mono)) <= 1)
            reason = ('deadline' if mono >= self._deadline or wall >= self._deadline_wall else
                      'lease' if mono >= self._lease or wall >= self._lease_wall else 'clock')
        if not permitted and not stopped:
            self._cancel('permission', 'permission_'+reason,
                ExecutionControlError('execution_clock_changed' if reason == 'clock' else 'execution_authority_lost'))
        return permitted

    def note_transport_fault(self):
        """This container could not reach the API or storage. Modal then retires it."""
        self.transport_faulted = True

    def _note(self, error):
        if is_network_fault(error):
            self.transport_faulted = True

    def _cancel(self, action, stage, error, started=None, reply=None):
        # Cancel first. Diagnostics must never delay permission loss or change
        # the original exception, even if a logging handler fails.
        already_cancelled = Event.is_set(self.cancel_event)
        self.cancel_event.set()
        # The first local cause gets one line. A reply that ends the work always
        # gets its own, marked late when something else had already stopped it.
        ending_reply = isinstance(reply, str) and reply not in _CONTINUING_REPLIES
        if already_cancelled and not ending_reply: return
        try:
            with self._diagnostic_lock:
                if self._cancel_logged and not ending_reply: return
                late, self._cancel_logged = self._cancel_logged or already_cancelled, True
            code = error.code if isinstance(error, ExecutionControlError) and error.code in _CANCELLATION_ERRORS else 'execution_control_unexpected'
            status = error.status if isinstance(error, ExecutionControlError) and type(error.status) is int and 100 <= error.status <= 599 else None
            with self._state_lock:
                mono, wall = time.monotonic(), self._client._clock()
                bounded_ms = lambda seconds: round(max(-86400, min(86400, seconds)) * 1000)
                metrics = {'leaseRemainingMs': bounded_ms(min(self._lease-mono, self._lease_wall-wall)),
                    'operationRemainingMs': bounded_ms(min(self._deadline-mono, self._deadline_wall-wall)),
                    'clockDriftMs': bounded_ms((wall-self._anchor_wall)-(mono-self._anchor_mono)),
                    'rpcElapsedMs': bounded_ms(max(0, mono-started)) if started is not None else None}
            # The reply disposition tells a late renewal racing a finished job
            # (completed, superseded) from a lease the API really took away.
            record = log_context.line({'level':'warn','message':'native_execution_cancelled','action':action,'stage':stage,
                'errorCode':code,'failureKind':_CANCELLATION_ERRORS.get(code,'unexpected'),'status':status,
                'replyDisposition':reply if isinstance(reply, str) and re.fullmatch(r'[a-z][a-z_]{0,39}', reply) else None,
                'late':late,**metrics}, self._log_fields)
            try:
                _diagnostics.put_nowait(record)
            except Full:
                pass
        except Exception:
            pass

    def _begin_exchange(self) -> int:
        with self._state_lock:
            self._exchanges += 1
            return self._exchanges

    @property
    def commit_outcome(self) -> str | None:
        """The render group status reported by a commit that is still this session's latest exchange.

        A later command, transfer, renewal or authority check, or a reply that arrives after a newer call
        started, leaves nothing, so the caller reads the disposition instead."""
        with self._state_lock:
            if self._commit_outcome is None or self._commit_outcome[0] != self._exchanges:
                return None
            return self._commit_outcome[1]

    def assert_live(self):
        if self.cancel_event.is_set():
            raise ExecutionControlError('execution_authority_lost')

    def command(self, action: str, **fields: Any) -> CommandResult:
        # Progress has its own non-cancelling path, `report_progress`.
        if action not in {'read-disposition', 'commit-artifact', 'fail', 'release', 'publication-command'} or {'fence', 'action'} & fields.keys():
            raise ExecutionControlError('execution_command_invalid')
        # Auditing never restores permission and remains possible after local
        # cancellation or an uncertain acknowledgement. Other mutations require it.
        # Fail and release only report the end of work that already stopped;
        # the API's fence, not this event, decides whether they still land.
        if action not in {'read-disposition', 'fail', 'release'}:
            self.assert_live()
        # Fail, release and read-disposition come after the work stopped. Only
        # a reply to a command sent while work runs is a cancellation worth a line.
        live = action not in {'read-disposition', 'fail', 'release'}
        started, exchange = time.monotonic(), self._begin_exchange()
        try:
            result = self._client.command({'action': action, 'fence': self._fence, **fields},
                deadline_monotonic=None if action == 'read-disposition' else min(self._deadline, self._lease))
        except ExecutionControlError as error:
            self._note(error)
            if live:
                self._cancel(action, 'command_rpc', error, started)
            self.cancel_event.set()
            raise
        reply = result.disposition['disposition']
        if reply in {'expired', 'superseded', 'cancelled', 'failed', 'completed', 'released', 'retry_due'}:
            if live:
                self._cancel(action, 'command_disposition', ExecutionControlError('execution_authority_lost'), started, reply)
            self.cancel_event.set()
        if action == 'commit-artifact' and reply == 'committed' and 'renderGroup' in result.disposition:
            with self._state_lock:
                self._commit_outcome = (exchange, result.disposition['renderGroup']['status'])
        return result

    def report_progress(self, phase: str, percent: float) -> None:
        """Best-effort percent of the running work, and the only progress API.
        It never sets `cancel_event`, never raises and never waits: one daemon
        thread sends it once, with a short deadline and no transport retry, and
        a failure or any reply is dropped. The API fence decides whether it lands."""
        try:
            if phase not in _PROGRESS_PHASES or type(percent) not in {int, float} or not math.isfinite(percent):
                return
            value = int(min(100, max(0, percent)))
            with self._progress_lock:
                now = time.monotonic()
                # The raw event read never runs the permission check that cancels.
                if (not self._started or self._stop.is_set() or Event.is_set(self.cancel_event) or self._progress_busy
                        or self._progress_sent >= PROGRESS_MAX_SENDS or value < self._progress_value + PROGRESS_STEP_POINTS
                        or now - self._progress_at < PROGRESS_INTERVAL_SECONDS):
                    return
                self._progress_busy, self._progress_sent = True, self._progress_sent + 1
                self._progress_value, self._progress_at = value, now
            try:
                Thread(target=self._send_progress, args=(phase, value), name='execution-progress', daemon=True).start()
            except BaseException:
                with self._progress_lock:
                    self._progress_busy = False
        except Exception:
            pass

    def _send_progress(self, phase: str, value: int) -> None:
        try:
            with self._state_lock:
                limit = min(self._deadline, self._lease)
            self._client.command({'action': 'progress', 'fence': self._fence, 'phase': phase, 'progress': value},
                                 deadline_monotonic=min(limit, time.monotonic() + PROGRESS_COMMAND_SECONDS), max_attempts=1)
        except BaseException:
            pass  # A lost percent only leaves the bar on its estimate.
        finally:
            with self._progress_lock:
                self._progress_busy = False

    def confirm_started(self) -> CommandResult:
        """Running work asks whether its attempt still stands. Anything but `started` stops it.

        Unlike the final `read-disposition` after work ends, this check is live:
        a refusal or an unanswered RPC cancels the work and logs the reply. Its
        retries follow the current lease, so a renewal that lands while the
        read is on the wire keeps the work alive."""
        self.assert_live()
        started = time.monotonic()
        self._begin_exchange()
        def lease():
            with self._state_lock:
                return min(self._deadline, self._lease)
        try:
            result = self._client.command({'action': 'read-disposition', 'fence': self._fence}, deadline_monotonic=lease)
        except ExecutionControlError as error:
            self._note(error)
            self._cancel('authority', 'authority_rpc', error, started)
            raise
        reply = result.disposition['disposition']
        if reply != 'started':
            error = ExecutionControlError('execution_authority_lost')
            self._cancel('authority', 'authority_disposition', error, started, reply)
            raise error
        # A lease that really ran out fails closed here, with its own line.
        self.assert_live()
        return result

    def transfer(self, action: str, *, refusal_cancels: bool = True, **fields: Any) -> CommandResult:
        from .transfer import TARGET as TRANSFER_TARGET, validate_transfer_command, parse_transfer_disposition, check_transfer_response
        self.assert_live()
        if {'action', 'fence'} & fields.keys():
            raise ExecutionControlError('execution_transfer_invalid')
        command = {'action': action, 'fence': self.fence, **fields}
        validate_transfer_command(command)
        self._begin_exchange()
        stage, started = 'transfer_rpc', time.monotonic()
        try:
            result = self._client._post(TRANSFER_TARGET, command, parse_transfer_disposition,
                                       deadline_monotonic=min(self._deadline, self._lease))
            stage = 'transfer_permission'
            self.assert_live()
            stage = 'transfer_response'
            check_transfer_response(command, result)
            return result
        except ExecutionControlError as error:
            self._note(error)
            # An old inbox grant can be refreshed while this owner is still
            # live. Refused authority or an unconfirmed control exchange stops
            # all native siblings through the same permission event.
            # A read-back may ask without stopping the work on the API's 404: nothing at this key, said only
            # after the API rechecked this owner's authority.
            spared = not refusal_cancels and error.code == 'execution_command_refused' and error.status == 404
            if error.code != 'execution_grant_expired' and not spared:
                self._cancel('source-read' if action == 'source-read' else 'transfer', stage, error, started)
            raise

    def on_process_start(self, pid: int):
        """Pass directly to the process owner's callback, never call before Popen."""
        if type(pid) is not int or pid <= 0:
            raise ExecutionControlError('execution_process_invalid')
        with self._start_lock:
            self.assert_live()
            if self._started:
                return
            started, reply = time.monotonic(), None
            self._begin_exchange()
            try:
                result = self._client.command({'action': 'process-start', 'fence': self._fence},
                                              deadline_monotonic=min(self._deadline, self._lease))
                reply = result.disposition['disposition']
                if reply != 'started':
                    raise ExecutionControlError('execution_authority_lost')
                self.assert_live()
            except BaseException as error:
                # The server may already have recorded the native start. This
                # is never reported as a proven uncharged startup rejection.
                self._note(error)
                self._cancel('process-start', 'process_start', error, started, reply)
                raise
            self._started = True
            self._renewal = Thread(target=self._renew, name='execution-renewal', daemon=True)
            self._renewal.start()

    def _renew(self):
        while True:
            with self._state_lock:
                remaining = min(self._lease, self._deadline) - time.monotonic()
            if remaining <= 0:
                self._cancel('renew', 'renew_permission', ExecutionControlError('execution_authority_lost'))
                return
            if self.cancel_event.is_set():
                self.cancel_event.set()
                return
            if self._stop.wait(min(RENEW_INTERVAL_SECONDS, remaining)):
                return
            stage, started, reply = 'renew_permission', time.monotonic(), None
            try:
                self.assert_live()
                stage = 'renew_rpc'
                # A renewal is an exchange too: a commit's outcome stops counting once one is on the wire.
                self._begin_exchange()
                result = self._client.command({'action': 'renew', 'fence': self._fence, 'leaseSeconds': 120},
                                              deadline_monotonic=min(self._deadline, self._lease))
                stage, reply = 'renew_disposition', result.disposition['disposition']
                # Any other reply stops the work, as before. The line records which one.
                if reply != 'renewed':
                    raise ExecutionControlError('execution_authority_lost')
                stage = 'renew_permission'
                self.assert_live()
                stage = 'renew_lease'
                lease = result.received_monotonic + _instant(result.disposition['leaseExpiresAt']) - result.server_time_upper
                if lease <= time.monotonic():
                    raise ExecutionControlError('execution_authority_lost')
                with self._state_lock:
                    self._lease = min(lease, self._deadline)
                    self._anchor_mono, self._anchor_wall = time.monotonic(), self._client._clock()
                    self._lease_wall = min(result.received_wall + lease - result.received_monotonic, self._deadline_wall)
            except BaseException as error:
                self._note(error)
                self._cancel('renew', stage, error, started, reply)
                return

    def close(self):
        self._stop.set()
        self.cancel_event.set()
        if self._renewal is not None:
            self._renewal.join(timeout=COMMAND_WINDOW_SECONDS + 1)

    def __enter__(self):
        self.assert_live()
        return self

    def __exit__(self, *_exc):
        self.close()
