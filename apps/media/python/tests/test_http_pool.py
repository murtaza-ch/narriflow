from __future__ import annotations

import asyncio
import io
import select
import time
from unittest.mock import patch
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import os
from pathlib import Path
import shutil
import ssl
import subprocess
import tempfile
import threading
import unittest

from narriflow_media.control import _https
from narriflow_media.http_pool import ConnectionPool
from narriflow_media.multipart import MultipartTransferError, SignedGrant, SignedHttpTransport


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
            cert, key = Path(directory) / 'server.crt', Path(directory) / 'server.key'
            subprocess.run(['openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', str(key), '-out', str(cert),
                '-days', '1', '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1'],
                check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=10)
            context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
            context.load_cert_chain(cert, key)
            previous = os.environ.get('SSL_CERT_FILE')
            os.environ['SSL_CERT_FILE'] = str(cert)
            pool = ConnectionPool()
            try:
                with Server(tls=context) as server:
                    for _ in range(3):
                        response = _https(f'https://127.0.0.1:{server.port}', '/api/execution/command', b'{}',
                                          {'Content-Type': 'application/json'}, 5, pool=pool)
                        self.assertEqual((response.status, response.body), (200, b'0123456789'))
                self.assertEqual((server.requests, server.connections, pool.opened), (3, 1, 1))
            finally:
                pool.clear()
                if previous is None:
                    os.environ.pop('SSL_CERT_FILE', None)
                else:
                    os.environ['SSL_CERT_FILE'] = previous


if __name__ == '__main__':
    unittest.main()
