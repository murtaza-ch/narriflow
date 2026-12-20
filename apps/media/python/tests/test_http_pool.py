from __future__ import annotations

import asyncio
import http.client
import io
import select
import socket
import time
from unittest.mock import patch
from contextlib import contextmanager
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import os
from pathlib import Path
import shutil
import ssl
import subprocess
import sys
import tempfile
import threading
import unittest

import hashlib
import json

from narriflow_media import log_context
from narriflow_media.control import ExecutionControlClient, ExecutionControlError, _https, is_network_fault
from narriflow_media.http_pool import ConnectionPool
from narriflow_media.multipart import (CompletedObject, MultipartDestination, MultipartTransferError, SignedGrant,
                                       SignedHttpTransport, upload_file)
from narriflow_media.source_server import ScopedSourceServer


class Server:
    """Loopback HTTP/1.1 server that counts the TCP connections it accepted."""
    def __init__(self, *, close=False, truncate=False, drop=False, tls=None):
        owner = self
        self.connections, self.requests = 0, 0
        class Handler(BaseHTTPRequestHandler):
            protocol_version = 'HTTP/1.1'
            def log_message(self, *_): pass
            def setup(self):
                super().setup()
                with lock: owner.connections += 1
            def reply(self):
                length = int(self.headers.get('Content-Length') or 0)
                if length: self.rfile.read(length)
                with lock: owner.requests += 1
                body = b'0123456789'
                self.send_response(200)
                self.send_header('Content-Length', str(len(body) + (5 if truncate else 0)))
                self.send_header('ETag', '"fixture"')
                self.send_header('X-Execution-Server-Time', datetime.now(timezone.utc).isoformat().replace('+00:00', 'Z'))
                if close: self.send_header('Connection', 'close')
                self.end_headers()
                self.wfile.write(body)
                # drop: keep-alive was promised, then the server hangs up anyway.
                if truncate or drop: self.close_connection = True
            do_GET = do_PUT = do_POST = reply
        lock = threading.Lock()
        self.server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        self.server.daemon_threads = True
        if tls is not None:
            self.server.socket = tls.wrap_socket(self.server.socket, server_side=True)
        self.port = self.server.server_address[1]
        self.thread = threading.Thread(target=self.server.serve_forever, kwargs={'poll_interval': 0.05}, daemon=True)

    def __enter__(self):
        self.thread.start()
        return self

    def __exit__(self, *_):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(2)


class Origin:
    """Loopback HTTP/1.1 origin whose `answer(connection, request, method, path, body)` scripts each reply.

    An answer is `(status, headers, body)`, `(status, headers, body, declared_length)` to cut the
    body short and hang up, or `'hangup'` to close the connection without any reply."""
    def __init__(self, answer, *, tls=None):
        owner, lock = self, threading.Lock()
        self.counts, self.seen = [], []
        class Handler(BaseHTTPRequestHandler):
            protocol_version = 'HTTP/1.1'
            def log_message(self, *_): pass
            def setup(self):
                super().setup()
                with lock:
                    self.number = len(owner.counts)
                    owner.counts.append(0)
            def reply(self):
                length = int(self.headers.get('Content-Length') or 0)
                body = self.rfile.read(length) if length else b''
                with lock:
                    index = owner.counts[self.number]
                    owner.counts[self.number] += 1
                    owner.seen.append((self.number, self.command, self.path, dict(self.headers), body))
                result = answer(self.number, index, self.command, self.path, body)
                if result == 'hangup':
                    self.close_connection = True
                    return
                status, headers, payload, *declared = result
                self.send_response(status)
                for name, value in headers.items():
                    self.send_header(name, value)
                self.send_header('Content-Length', str(declared[0] if declared else len(payload)))
                self.end_headers()
                self.wfile.write(payload)
                if declared:
                    self.close_connection = True
            do_GET = do_PUT = do_POST = reply
        self.server = Quiet(('127.0.0.1', 0), Handler)
        self.server.daemon_threads = True
        if tls is not None:
            self.server.socket = tls.wrap_socket(self.server.socket, server_side=True)
        self.port = self.server.server_address[1]
        self.thread = threading.Thread(target=self.server.serve_forever, kwargs={'poll_interval': 0.05}, daemon=True)

    def __enter__(self):
        self.thread.start()
        return self

    def __exit__(self, *_):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(2)


class Quiet(ThreadingHTTPServer):
    def handle_error(self, request, client_address):
        # A client that closed an unread error reply resets this side. That is the point.
        if not isinstance(sys.exc_info()[1], ConnectionError):
            super().handle_error(request, client_address)


class Warmup:
    """Leave `count` idle connections in the pool: each warm-up reply waits until all are open."""
    def __init__(self, count):
        self.count, self.done = count, threading.Event()
        self._barrier = threading.Barrier(count)

    def reply(self):
        self._barrier.wait(5)
        return (200, {}, b'')

    def run(self, transport, origin):
        async def run():
            grant = SignedGrant(f'http://127.0.0.1:{origin.port}/warm', {})
            return await asyncio.gather(*(transport.request(grant, 'GET', None, {}, 64, lambda: False) for _ in range(self.count)))
        responses = asyncio.run(run())
        assert [response.status for response in responses] == [200] * self.count
        assert len(origin.counts) == self.count
        self.done.set()


class ScopedRead:
    """A source-server session whose grants point at a loopback origin."""
    def __init__(self, url, source):
        self.url, self.source = url, source
        self.cancel_event, self.transport_faulted, self.grants = threading.Event(), False, 0
    def assert_live(self):
        if self.cancel_event.is_set(): raise RuntimeError('lost')
    def note_transport_fault(self): self.transport_faulted = True
    def transfer(self, action, **fields):
        self.grants += 1
        return type('Result', (), {'disposition': {'object': {key: self.source[key] for key in ('storageKey', 'etag', 'byteLength', 'sha256')},
            'grant': {'url': self.url, 'headers': {}}}})()


@contextmanager
def trusted(cert):
    previous = os.environ.get('SSL_CERT_FILE')
    os.environ['SSL_CERT_FILE'] = str(cert)
    try:
        yield
    finally:
        if previous is None:
            os.environ.pop('SSL_CERT_FILE', None)
        else:
            os.environ['SSL_CERT_FILE'] = previous


def tls_context(directory):
    cert, key = Path(directory) / 'server.crt', Path(directory) / 'server.key'
    subprocess.run(['openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', str(key), '-out', str(cert),
        '-days', '1', '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1'],
        check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=10)
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain(cert, key)
    return cert, context


class ConnectionPoolTests(unittest.TestCase):
    def get(self, transport, server):
        grant = SignedGrant(f'http://127.0.0.1:{server.port}/object', {})
        return asyncio.run(transport.request(grant, 'GET', None, {}, 64, lambda: False))

    def test_sequential_storage_requests_share_one_connection(self):
        pool = ConnectionPool()
        transport = SignedHttpTransport(allow_loopback_http=True, pool=pool)
        with Server() as server:
            for _ in range(3):
                self.assertEqual(bytes(self.get(transport, server).body), b'0123456789')
            put = asyncio.run(transport.request(SignedGrant(f'http://127.0.0.1:{server.port}/part', {}), 'PUT', b'x' * 1000,
                                                {'Content-Length': '1000'}, 64, lambda: False))
            self.assertEqual(put.status, 200)
        self.assertEqual((server.requests, server.connections, pool.opened), (4, 1, 1))
        pool.clear()

    def test_a_failed_exchange_never_returns_its_connection(self):
        pool = ConnectionPool()
        transport = SignedHttpTransport(allow_loopback_http=True, pool=pool)
        with Server(truncate=True) as server:
            for _ in range(2):
                with self.assertRaisesRegex(MultipartTransferError, 'multipart_transport_failed'):
                    self.get(transport, server)
        self.assertEqual((server.connections, pool.opened), (2, 2))

    def test_a_server_that_asks_to_close_gets_a_new_connection_each_time(self):
        pool = ConnectionPool()
        transport = SignedHttpTransport(allow_loopback_http=True, pool=pool)
        with Server(close=True) as server:
            for _ in range(2):
                self.assertEqual(self.get(transport, server).status, 200)
        self.assertEqual((server.connections, pool.opened), (2, 2))

    def test_a_connection_the_server_closed_while_idle_is_replaced_before_use(self):
        pool = ConnectionPool()
        transport = SignedHttpTransport(allow_loopback_http=True, pool=pool)
        with Server(drop=True) as server:
            self.get(transport, server)
            idle = next(iter(pool._idle.values()))[0][1]
            for _ in range(100):
                if select.select([idle.sock], [], [], 0)[0]: break
                time.sleep(.01)
            with patch('sys.stderr', new_callable=io.StringIO) as stderr:
                self.assertEqual(self.get(transport, server).status, 200)
            self.assertNotIn('native_storage_transport_failed', stderr.getvalue())
        self.assertEqual((server.requests, server.connections, pool.opened), (2, 2, 2))
        pool.clear()

    def test_a_connection_idle_too_long_is_discarded(self):
        now = [0.0]
        pool = ConnectionPool(idle_seconds=30, clock=lambda: now[0])
        transport = SignedHttpTransport(allow_loopback_http=True, pool=pool)
        with Server() as server:
            self.get(transport, server)
            now[0] = 31
            self.get(transport, server)
        self.assertEqual((server.connections, pool.opened), (2, 2))
        pool.clear()

    @unittest.skipUnless(shutil.which('openssl'), 'TLS fixture certificate requires openssl')
    def test_control_commands_reuse_one_tls_connection(self):
        with tempfile.TemporaryDirectory() as directory:
            cert, context = tls_context(directory)
            pool = ConnectionPool()
            try:
                with trusted(cert), Server(tls=context) as server:
                    for _ in range(3):
                        response = _https(f'https://127.0.0.1:{server.port}', '/api/execution/command', b'{}',
                                          {'Content-Type': 'application/json'}, 5, pool=pool)
                        self.assertEqual((response.status, response.body), (200, b'0123456789'))
                self.assertEqual((server.requests, server.connections, pool.opened), (3, 1, 1))
            finally:
                pool.clear()

    @unittest.skipUnless(shutil.which('openssl'), 'TLS fixture certificate requires openssl')
    def test_a_truncated_control_reply_replays_the_same_signed_command_on_a_new_connection(self):
        def answer(connection, request, method, path, body):
            headers = {'X-Execution-Server-Time': datetime.now(timezone.utc).isoformat().replace('+00:00', 'Z')}
            full = b'{"disposition":"started"}'
            # The first reply promises the whole body, sends half and hangs up.
            return (200, headers, full[:12], len(full)) if (connection, request) == (0, 0) else (200, headers, full)
        with tempfile.TemporaryDirectory() as directory:
            cert, context = tls_context(directory)
            pool = ConnectionPool()
            try:
                with trusted(cert), Origin(answer, tls=context) as origin:
                    client = ExecutionControlClient(origin=f'https://127.0.0.1:{origin.port}', key_id='dev', key=b'k' * 32,
                        transport=lambda *args: _https(*args, pool=pool), retry_delay_seconds=0)
                    result = client.command({'action': 'process-start', 'fence': {}})
                self.assertEqual(result.disposition, {'disposition': 'started'})
                self.assertEqual([row[0] for row in origin.seen], [0, 1])
                first, second = origin.seen
                self.assertEqual(first[4], second[4])
                self.assertEqual(first[3]['X-Execution-Signature'], second[3]['X-Execution-Signature'])
                # Only the connection whose reply was complete went back to the pool.
                self.assertEqual(sum(len(idle) for idle in pool._idle.values()), 1)
            finally:
                pool.clear()

    @unittest.skipUnless(shutil.which('openssl'), 'TLS fixture certificate requires openssl')
    def test_a_truncated_control_refusal_keeps_its_status(self):
        # Complete headers, then an error body cut short: the API still answered.
        with tempfile.TemporaryDirectory() as directory:
            cert, context = tls_context(directory)
            pool = ConnectionPool()
            try:
                with trusted(cert), Origin(lambda *_: (503, {}, b'{"e', 100), tls=context) as origin:
                    client = ExecutionControlClient(origin=f'https://127.0.0.1:{origin.port}', key_id='dev', key=b'k' * 32,
                        transport=lambda *args: _https(*args, pool=pool), retry_delay_seconds=0)
                    with self.assertRaises(ExecutionControlError) as busy:
                        client.command({'action': 'process-start', 'fence': {}})
                self.assertEqual((busy.exception.code, busy.exception.status), ('execution_transport_unavailable', 503))
                self.assertFalse(is_network_fault(busy.exception))
                self.assertEqual(len(origin.seen), 4)
                self.assertEqual(pool._idle, {})
            finally:
                pool.clear()

    def test_a_body_still_arriving_at_the_deadline_is_a_retryable_network_failure(self):
        data = bytes(range(20))
        source = {'name': 'original', 'storageKey': 'execution/1/source', 'etag': '"source"', 'byteLength': len(data), 'sha256': 'a' * 64}
        class Slow(BaseHTTPRequestHandler):
            protocol_version = 'HTTP/1.1'
            requests = []
            def log_message(self, *_): pass
            def do_GET(self):
                Slow.requests.append(self.path)
                self.send_response(206)
                for name, value in (('ETag', '"source"'), ('Content-Range', f'bytes 0-19/{len(data)}'), ('Content-Length', '20')):
                    self.send_header(name, value)
                self.end_headers()
                try:
                    for index in range(len(data)):
                        self.wfile.write(data[index:index + 1]); self.wfile.flush()
                        # The first reply trickles one byte every 30 ms; later ones arrive at once.
                        if len(Slow.requests) == 1: time.sleep(0.03)
                except OSError:
                    self.close_connection = True
        server = Quiet(('127.0.0.1', 0), Slow)
        server.daemon_threads = True
        threading.Thread(target=server.serve_forever, kwargs={'poll_interval': 0.05}, daemon=True).start()
        try:
            url = f'http://127.0.0.1:{server.server_address[1]}/source'
            pool = ConnectionPool()
            self.addCleanup(pool.clear)
            transport = SignedHttpTransport(timeout_seconds=0.18, allow_loopback_http=True, pool=pool)
            with patch('sys.stderr', new_callable=io.StringIO):
                with self.assertRaises(MultipartTransferError) as slow:
                    asyncio.run(transport.request(SignedGrant(url, {}), 'GET', None, {}, 20, lambda: False))
                self.assertEqual((slow.exception.code, slow.exception.network), ('multipart_transport_failed', True))
                # Through a scoped read, the retry on a fresh connection recovers.
                Slow.requests.clear()
                session = ScopedRead(url, source)
                with ScopedSourceServer(session, [source], transport=transport) as scoped:
                    scoped.allow_reads()
                    connection = http.client.HTTPConnection('127.0.0.1', scoped.port, timeout=5)
                    connection.request('GET', scoped.path('original'), headers={'Range': 'bytes=0-19'})
                    response = connection.getresponse()
                    self.assertEqual((response.status, response.read()), (206, data))
                    connection.close()
                self.assertEqual(len(Slow.requests), 2)
                self.assertFalse(session.transport_faulted)
                # Work cancelled while the body arrives is still not a storage fault.
                Slow.requests.clear()
                cancelled = threading.Event()
                threading.Timer(0.08, cancelled.set).start()
                patient_pool = ConnectionPool()
                self.addCleanup(patient_pool.clear)
                patient = SignedHttpTransport(timeout_seconds=5, allow_loopback_http=True, pool=patient_pool)
                with self.assertRaises(MultipartTransferError) as stopped:
                    asyncio.run(patient.request(SignedGrant(url, {}), 'GET', None, {}, 20, cancelled.is_set))
                self.assertEqual((stopped.exception.code, stopped.exception.network), ('multipart_cancelled', False))
        finally:
            server.shutdown(); server.server_close()

    def test_a_retried_part_opens_a_new_connection_and_leaves_other_idle_sockets_alone(self):
        warmup = Warmup(2)
        def answer(connection, request, method, path, body):
            if not warmup.done.is_set():
                return warmup.reply()
            if connection < 2:
                # A kept-alive connection from before now gets 503s; new ones work.
                return (503, {}, b'<Error><Code>SlowDown</Code></Error>')
            return (200, {'ETag': hashlib.md5(body, usedforsecurity=False).hexdigest()}, b'')
        class Control:
            async def authorize_part(self, number, *_):
                return SignedGrant(f'http://127.0.0.1:{origin.port}/part-{number}', {})
            async def complete(self, parts, sha256):
                return CompletedObject('key', parts[0].etag, 5, sha256)
            async def abort(self, reason):
                raise AssertionError('a retried part aborted the upload')
        pool = ConnectionPool()
        transport = SignedHttpTransport(allow_loopback_http=True, pool=pool)
        with Origin(answer) as origin, tempfile.TemporaryDirectory() as directory:
            warmup.run(transport, origin)
            path = Path(directory) / 'part'
            path.write_bytes(b'hello')
            completed = asyncio.run(upload_file(path, MultipartDestination('artifact', 'upload', 5), control=Control(),
                transport=transport, assert_owned=lambda: None, cancel_event=threading.Event()))
        self.assertEqual(completed.sha256, hashlib.sha256(b'hello').hexdigest())
        # One warm connection served the failed PUT; the retry opened a third and never touched the other.
        self.assertEqual((sorted(origin.counts[:2]), origin.counts[2:], pool.opened), ([1, 2], [1], 3))
        pool.clear()

    def test_three_idle_connections_that_fail_when_used_cost_one_attempt_of_a_scoped_read(self):
        warmup = Warmup(3)
        data = b'0123456789abcdef'
        source = {'name': 'original', 'storageKey': 'execution/1/source', 'etag': '"source"', 'byteLength': len(data), 'sha256': 'a' * 64}
        def answer(connection, request, method, path, body):
            if not warmup.done.is_set():
                return warmup.reply()
            if connection < 3:
                return 'hangup'
            return (206, {'ETag': '"source"', 'Content-Range': f'bytes 0-3/{len(data)}'}, data[:4])
        pool = ConnectionPool()
        transport = SignedHttpTransport(allow_loopback_http=True, pool=pool)
        with Origin(answer) as origin:
            warmup.run(transport, origin)
            session = ScopedRead(f'http://127.0.0.1:{origin.port}/source', source)
            with patch('sys.stderr', new_callable=io.StringIO), ScopedSourceServer(session, [source], transport=transport) as server:
                server.allow_reads()
                connection = http.client.HTTPConnection('127.0.0.1', server.port, timeout=5)
                connection.request('GET', server.path('original'), headers={'Range': 'bytes=0-3'})
                response = connection.getresponse()
                self.assertEqual((response.status, response.read()), (206, data[:4]))
                connection.close()
        self.assertFalse(session.transport_faulted)
        self.assertEqual((sorted(origin.counts[:3]), origin.counts[3:]), ([1, 1, 2], [1]))
        pool.clear()

    def test_a_short_range_refused_with_a_long_body_refreshes_its_seeded_grant(self):
        data = b'0123456789abcdef'
        source = {'name': 'original', 'storageKey': 'execution/1/source', 'etag': '"source"', 'byteLength': len(data), 'sha256': 'a' * 64}
        def answer(connection, request, method, path, body):
            if path == '/package':
                # The package grant expired at storage while the local clock still trusts it.
                return (403, {}, b'<Error><Code>AccessDenied</Code><Message>Request has expired</Message></Error>')
            return (206, {'ETag': '"source"', 'Content-Range': f'bytes 4-7/{len(data)}'}, data[4:8])
        pool = ConnectionPool()
        with Origin(answer) as origin:
            session = ScopedRead(f'http://127.0.0.1:{origin.port}/fresh', source)
            expires = datetime.fromtimestamp(time.time() + 600, timezone.utc).isoformat()
            packaged = {**source, 'url': f'http://127.0.0.1:{origin.port}/package', 'headers': {}, 'expiresAt': expires}
            with ScopedSourceServer(session, [packaged], transport=SignedHttpTransport(allow_loopback_http=True, pool=pool)) as server:
                server.allow_reads()
                connection = http.client.HTTPConnection('127.0.0.1', server.port, timeout=5)
                connection.request('GET', server.path('original'), headers={'Range': 'bytes=4-7'})
                response = connection.getresponse()
                self.assertEqual((response.status, response.read()), (206, data[4:8]))
                connection.close()
        self.assertEqual(session.grants, 1)
        self.assertEqual([row[2] for row in origin.seen], ['/package', '/fresh'])
        self.assertFalse(session.transport_faulted)
        pool.clear()

    def test_a_helper_request_that_ends_after_the_next_binding_keeps_its_own_ids(self):
        held = threading.Event()
        data = b'0123456789abcdef'
        source = {'name': 'original', 'storageKey': 'execution/1/source', 'etag': '"source"', 'byteLength': len(data), 'sha256': 'a' * 64}
        with Origin(lambda *_: (held.wait(5), 'hangup')[1]) as origin:
            session = ScopedRead(f'http://127.0.0.1:{origin.port}/source', source)
            first = {'dispatchId': 'first-dispatch', 'subject': {'kind': 'render_group', 'id': 'first-group'}}
            with log_context.bound(first, 'render_group'):
                server = ScopedSourceServer(session, [source], transport=SignedHttpTransport(allow_loopback_http=True, pool=ConnectionPool()))
            with server, patch('sys.stderr', new_callable=io.StringIO) as stderr, \
                    log_context.bound({'dispatchId': 'second-dispatch', 'subject': {'kind': 'clip', 'id': 'second-clip'}}, 'clip_media'):
                server.allow_reads()
                held.set()
                connection = http.client.HTTPConnection('127.0.0.1', server.port, timeout=10)
                connection.request('GET', server.path('original'), headers={'Range': 'bytes=0-3'})
                self.assertEqual(connection.getresponse().status, 502)
                connection.close()
        lines = [json.loads(line) for line in stderr.getvalue().splitlines() if 'native_storage_transport_failed' in line]
        self.assertEqual(len(lines), 3)
        self.assertEqual({line['dispatchId'] for line in lines}, {'first-dispatch'})
        self.assertEqual({line['functionName'] for line in lines}, {'render_group'})

    def test_an_error_status_is_returned_unread_and_its_connection_closed(self):
        def answer(connection, request, method, path, body):
            if path == '/refused':
                return (403, {}, b'<Error><Code>AccessDenied</Code>' + b'x' * 300 + b'</Error>')
            return (206, {}, b'0123456789')
        pool = ConnectionPool()
        transport = SignedHttpTransport(allow_loopback_http=True, pool=pool)
        with Origin(answer) as origin:
            def get(path, maximum):
                grant = SignedGrant(f'http://127.0.0.1:{origin.port}{path}', {})
                return asyncio.run(transport.request(grant, 'GET', None, {}, maximum, lambda: False))
            # A 403 longer than the four bytes asked for still reaches the caller as a 403.
            refused = get('/refused', 4)
            self.assertEqual((refused.status, bytes(refused.body)), (403, b''))
            self.assertEqual(pool._idle, {})
            # A success body over the cap is still refused.
            with patch('sys.stderr', new_callable=io.StringIO):
                with self.assertRaisesRegex(MultipartTransferError, 'multipart_response_too_large'):
                    get('/object', 4)
        pool.clear()

    def test_only_a_storage_exchange_with_no_answer_is_a_network_failure(self):
        listener = socket.socket()
        listener.bind(('127.0.0.1', 0))
        port = listener.getsockname()[1]
        listener.close()
        transport = SignedHttpTransport(allow_loopback_http=True, pool=ConnectionPool())
        grant = SignedGrant(f'http://127.0.0.1:{port}/nothing-listens', {})
        with patch('sys.stderr', new_callable=io.StringIO):
            with self.assertRaises(MultipartTransferError) as refused:
                asyncio.run(transport.request(grant, 'GET', None, {}, 64, lambda: False))
        self.assertEqual((refused.exception.code, refused.exception.network), ('multipart_transport_failed', True))
        # Cancelled work cuts its own socket. That is not a storage fault.
        held = threading.Event()
        with Origin(lambda *_: (held.wait(5), 'hangup')[1]) as origin:
            grant = SignedGrant(f'http://127.0.0.1:{origin.port}/held', {})
            cancelled = threading.Event()
            threading.Timer(0.2, cancelled.set).start()
            with patch('sys.stderr', new_callable=io.StringIO):
                with self.assertRaises(MultipartTransferError) as stopped:
                    asyncio.run(transport.request(grant, 'GET', None, {}, 64, cancelled.is_set))
            held.set()
        self.assertEqual((stopped.exception.code, stopped.exception.network), ('multipart_transport_failed', False))


if __name__ == '__main__':
    unittest.main()
