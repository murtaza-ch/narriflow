"""Kept-alive HTTP(S) connections, one pool per process.

Storage transfers and signed control commands used to open a new TLS connection
for every request. A container now keeps the connections it finished with and
hands them to the next request to the same origin.

A connection goes back to the pool only after an exchange that ended cleanly:
the whole response was read, the server did not ask to close, and no watchdog
cut it off. Any failure closes it, so a retry always starts on a fresh
connection. That keeps the measured rule that a stalled connection is dropped,
not waited on (`multipart.SEND_STALL_SECONDS`). A pooled connection that sat
idle too long, or that the server already closed, is discarded before use.
"""
from __future__ import annotations

import http.client
import select
import ssl
from threading import Lock
import time
from typing import Callable

IDLE_SECONDS = 30
MAX_IDLE_PER_ORIGIN = 16


def _dropped(connection: http.client.HTTPConnection) -> bool:
    # An idle kept-alive socket has nothing to read. EOF, a reset or stray
    # bytes all make it readable, and none of them is safe to reuse.
    sock = connection.sock
    try:
        if sock is None or sock.fileno() < 0:
            return True
        if isinstance(sock, ssl.SSLSocket) and sock.pending():
            return True
        return bool(select.select([sock], [], [], 0)[0])
    except (OSError, ValueError):
        return True


class ConnectionPool:
    def __init__(self, *, idle_seconds: float = IDLE_SECONDS, max_idle: int = MAX_IDLE_PER_ORIGIN,
                 clock: Callable[[], float] = time.monotonic):
        self._idle_seconds, self._max_idle, self._clock = idle_seconds, max_idle, clock
        self._lock = Lock()
        self._idle: dict[tuple[str, str, int], list[tuple[float, http.client.HTTPConnection]]] = {}
        self.opened = 0

    def take(self, scheme: str, host: str, port: int, timeout: float) -> http.client.HTTPConnection:
        key = (scheme, host, port)
        while True:
            with self._lock:
                idle = self._idle.get(key)
                entry = idle.pop() if idle else None
            if entry is None:
                break
            since, connection = entry
            if self._clock() - since > self._idle_seconds or _dropped(connection):
                connection.close()
                continue
            connection.timeout = timeout
            connection.sock.settimeout(timeout)
            return connection
        # A new TLS context per new connection reads the current trust store,
        # and new connections are now the exception.
        connection = (http.client.HTTPSConnection(host, port, timeout=timeout, context=ssl.create_default_context())
                      if scheme == 'https' else http.client.HTTPConnection(host, port, timeout=timeout))
        connection._narriflow_pool_key = key
        with self._lock:
            self.opened += 1
        return connection

    def give(self, connection: http.client.HTTPConnection, response: http.client.HTTPResponse | None) -> bool:
        """Keep the connection if its exchange finished cleanly. False means the caller closes it."""
        key = getattr(connection, '_narriflow_pool_key', None)
        if key is None or connection.sock is None or response is None or not response.isclosed() or response.will_close:
            return False
        evicted = None
        with self._lock:
            idle = self._idle.setdefault(key, [])
            idle.append((self._clock(), connection))
            if len(idle) > self._max_idle:
                evicted = idle.pop(0)[1]
        if evicted is not None:
            evicted.close()
        return True

    def clear(self) -> None:
        with self._lock:
            entries = [connection for idle in self._idle.values() for _, connection in idle]
            self._idle.clear()
        for connection in entries:
            connection.close()


POOL = ConnectionPool()
