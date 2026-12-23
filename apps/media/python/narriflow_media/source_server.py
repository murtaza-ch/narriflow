"""Private ranged reads for FFmpeg from verified, scoped source assignments."""
from __future__ import annotations

import asyncio
from collections import OrderedDict, deque
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import re
import secrets
import socket
import time
from datetime import datetime
from threading import BoundedSemaphore, Event, Lock, Thread

from . import log_context
from .control import ExecutionControlError
from .http_pool import fresh_connection
from .multipart import MultipartTransferError, SignedGrant, SignedHttpTransport

CHUNK_BYTES = 1024 * 1024
INITIAL_CHUNK_BYTES = 64 * 1024
SOCKET_SEND_BYTES = 64 * 1024
# FFmpeg opens its next connection before the last one is let go, so one reader can hold
# two or three. The audio gap scan has three readers (`AUDIO_GAP_SCAN_PARTS`).
MAX_CONNECTIONS = 12
# One storage read of 1 MiB takes about 0.3 s from Modal, so one at a time gives 3.5 MB/s, slower than FFmpeg
# decodes 4K. Eight at a time give what it needs (measured 2026-12-23).
READ_AHEAD_CHUNKS = 8
MAX_CACHE_BYTES = 64 * 1024 * 1024
MAX_CACHE_ENTRIES = 128
GRANT_SAFETY_MARGIN_SECONDS = 30


class ScopedSourceServer:
    """Loopback transport only. The operation supplies verified package sources.

    No source URL is handed to FFmpeg. Each source reuses one verified scoped
    grant across chunks until 30s before its expiresAt (and is refreshed on
    expiry or a 403). A source that arrived with the work package starts with
    that package's grant, so its first read asks source-read for nothing. Every chunk still sends If-Match and checks the local
    owner with assert_live(). A grant with no readable expiresAt is never reused. A 64MiB/128-entry LRU reuses verified immutable intervals
    within this operation, plus, for each of at most twelve responses, the 1MiB chunk being sent and those read ahead. A reader that
    has taken a full 1MiB chunk is reading on, so its next eight chunks are read side
    by side; a reader that stops wastes at most those eight.
    The actual Popen start acknowledgement must precede allow_reads().
    """
    def __init__(self, session, sources, *, transport=None, clock=time.time):
        self._session=session;self._transport=transport or SignedHttpTransport();self._clock=clock
        self._sources={source['name']:dict(source) for source in sources}
        if len(self._sources)!=len(sources) or not 1<=len(sources)<=4096:
            raise ExecutionControlError('execution_source_invalid')
        for name,source in self._sources.items():
            if (not isinstance(name,str) or re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._:-]{0,159}',name) is None
                    or type(source.get('byteLength')) is not int or not 0<source['byteLength']<=10*1024**3
                    or not isinstance(source.get('etag'),str) or re.fullmatch(r'"[^\r\n"]+"',source['etag']) is None):
                raise ExecutionControlError('execution_source_invalid')
        self._started=Event();self._stopped=Event();self._slots=BoundedSemaphore(MAX_CONNECTIONS)
        self._counter_lock=Lock();self.bytes_transferred=0;self.upstream_requests=0
        self._cache_lock=Lock();self._cache=OrderedDict();self._cache_bytes=0
        self._connection_lock=Lock();self._connections=set()
        self._grants={};self._grant_locks={name:Lock() for name in self._sources}
        for name,source in self._sources.items():
            # The work package signs each of its sources with the same grant
            # source-read returns, for the same verified object.
            if {'url','headers','expiresAt'}<=source.keys():
                self._remember(name,{key:source[key] for key in ('url','headers','expiresAt')})
        self._nonce=secrets.token_urlsafe(32)
        # Handler threads can outlive the invocation; their lines keep its IDs.
        self._log_fields=log_context.fields()
        owner=self
        class Handler(BaseHTTPRequestHandler):
            protocol_version='HTTP/1.1'
            def setup(self):
                super().setup()
                self.connection.setsockopt(socket.SOL_SOCKET,socket.SO_SNDBUF,SOCKET_SEND_BYTES)
                self.connection.settimeout(30)
            def log_message(self,*_):pass
            def do_HEAD(self):
                with log_context.use(owner._log_fields):self.handle_source(True)
            def do_GET(self):
                with log_context.use(owner._log_fields):self.handle_source(False)
            def handle_source(self,head):
                self.close_connection=True
                prefix='/'+owner._nonce+'/'
                source=owner._sources.get(self.path[len(prefix):]) if self.path.startswith(prefix) else None
                if source is None:return self.empty(404)
                try:owner._assert_readable()
                except Exception:return self.empty(503)
                if not owner._slots.acquire(blocking=False):return self.empty(503)
                with owner._connection_lock:owner._connections.add(self.connection)
                # Each reader has its own readers ahead, so one left waiting on stalled storage holds up no other.
                ahead=deque();readers=None;left=Event()
                try:
                    length=source['byteLength'];start,end=0,length-1;status=200
                    requested=self.headers.get('Range')
                    if requested is not None:
                        match=re.fullmatch(r'bytes=([0-9]+)-([0-9]*)',requested)
                        if match is None:return self.empty(416)
                        start=int(match[1]);end=min(length-1,int(match[2])) if match[2] else length-1;status=206
                        if start>end or start>=length:return self.empty(416)
                    first=None
                    if not head:
                        try:first=owner._read(source,start,min(end,start+INITIAL_CHUNK_BYTES-1))
                        except Exception:return self.empty(502)
                    self.send_response(status)
                    self.send_header('Content-Length',str(end-start+1));self.send_header('Content-Type','application/octet-stream')
                    self.send_header('ETag',source['etag']);self.send_header('Accept-Ranges','bytes')
                    self.send_header('Connection','close')
                    if status==206:self.send_header('Content-Range',f'bytes {start}-{end}/{length}')
                    self.end_headers()
                    if head:return
                    cursor=start;chunk_limit=INITIAL_CHUNK_BYTES
                    while cursor<=end:
                        owner._assert_readable()
                        if first is not None:chunk=first;first=None
                        elif ahead:chunk=ahead.popleft().result()
                        else:chunk=owner._read(source,cursor,min(end,cursor+chunk_limit-1))
                        if len(chunk)==CHUNK_BYTES:
                            readers=readers or ThreadPoolExecutor(READ_AHEAD_CHUNKS,thread_name_prefix='source-read-ahead')
                            following=cursor+CHUNK_BYTES*(1+len(ahead))
                            while following<=end and len(ahead)<READ_AHEAD_CHUNKS:
                                ahead.append(readers.submit(owner._read_ahead,source,following,min(end,following+CHUNK_BYTES-1),left))
                                following+=CHUNK_BYTES
                        self.wfile.write(chunk);self.wfile.flush();cursor+=len(chunk)
                        chunk_limit=min(CHUNK_BYTES,chunk_limit*2)
                except (BrokenPipeError,ConnectionError,OSError,ExecutionControlError):pass
                finally:
                    left.set()
                    if readers is not None:readers.shutdown(wait=False,cancel_futures=True)
                    with owner._connection_lock:owner._connections.discard(self.connection)
                    owner._slots.release()
            def empty(self,status):
                self.send_response(status);self.send_header('Content-Length','0');self.send_header('Connection','close');self.end_headers()
        self._server=ThreadingHTTPServer(('127.0.0.1',0),Handler)
        self._server.daemon_threads=True;self._server.block_on_close=False
        self.port=self._server.server_address[1]
        self._thread=Thread(target=self._server.serve_forever,kwargs={'poll_interval':0.05},daemon=True,name='scoped-media-source')

    def _assert_readable(self):
        if self._stopped.is_set() or not self._started.is_set():raise ExecutionControlError('execution_source_not_started')
        self._session.assert_live()

    def allow_reads(self):
        self._session.assert_live();self._started.set()

    def path(self,name):
        if name not in self._sources:raise ExecutionControlError('execution_source_invalid')
        return '/'+self._nonce+'/'+name

    def url(self,name):return f'http://127.0.0.1:{self.port}'+self.path(name)

    def _read_ahead(self,source,start,end,left):
        with log_context.use(self._log_fields):return self._read(source,start,end,left)

    def _read(self,source,start,end,left=None):
        self._assert_readable()
        parts=[];cursor=start
        while cursor<=end:
            self._assert_readable();hit=None;next_start=end+1
            with self._cache_lock:
                for key,data in self._cache.items():
                    name,low,high=key
                    if name!=source['name']:continue
                    if low<=cursor<=high and (hit is None or high>hit[0][2]):hit=(key,data)
                    elif low>cursor:next_start=min(next_start,low)
                if hit is not None:
                    key,data=hit;high=min(end,key[2]);parts.append(data[cursor-key[1]:high-key[1]+1])
                    self._cache.move_to_end(key);cursor=high+1
            if hit is not None:continue
            high=min(end,next_start-1)
            data=self._read_uncached(source,cursor,high,left)
            self._assert_readable()
            with self._cache_lock:
                key=(source['name'],cursor,high);previous=self._cache.pop(key,None)
                if previous is not None:self._cache_bytes-=len(previous)
                self._cache[key]=data;self._cache_bytes+=len(data)
                while self._cache_bytes>MAX_CACHE_BYTES or len(self._cache)>MAX_CACHE_ENTRIES:
                    _,evicted=self._cache.popitem(last=False);self._cache_bytes-=len(evicted)
            parts.append(data);cursor=high+1
        self._assert_readable()
        return parts[0] if len(parts)==1 else b''.join(parts)

    def _grant(self,source,expected,*,rejected=None):
        """One verified grant per source; the lock makes concurrent readers share a single source-read."""
        with self._grant_locks[source['name']]:
            cached=self._grants.get(source['name'])
            if cached is not None and cached[1] is not rejected and self._clock()<cached[0]:return cached[1]
            self._grants.pop(source['name'],None);self._assert_readable()
            result=self._session.transfer('source-read',sourceId=source['name']).disposition
            if result.get('object')!=expected:
                self._session.cancel_event.set();raise ExecutionControlError('execution_source_changed')
            grant=result['grant'];self._remember(source['name'],grant)
            return grant

    def _remember(self,name,grant):
        try:usable_until=datetime.fromisoformat(grant['expiresAt']).timestamp()-GRANT_SAFETY_MARGIN_SECONDS
        except (KeyError,TypeError,ValueError):usable_until=None
        if usable_until is not None:self._grants[name]=(usable_until,grant)

    def _read_uncached(self,source,start,end,left=None):
        self._assert_readable()
        expected={key:source[key] for key in ('storageKey','etag','byteLength','sha256') if key in source}
        # A fault only when storage gave no HTTP answer to any attempt.
        rejected=None;unanswered=True
        for attempt in range(3):
            self._assert_readable()
            # Its reader has gone: a read already on its way finishes into the cache, a failed one is not repeated.
            if attempt and left is not None and left.is_set():raise ExecutionControlError('execution_source_unavailable')
            grant=self._grant(source,expected,rejected=rejected);rejected=None
            headers={'range':f'bytes={start}-{end}','if-match':source['etag'],'accept-encoding':'identity'}
            try:
                # Every retry follows a failure and opens a new connection.
                with fresh_connection(attempt>0):
                    response=asyncio.run(self._transport.request(SignedGrant(grant['url'],grant['headers']),'GET',None,headers,
                        end-start+1,lambda:self._stopped.is_set() or self._session.cancel_event.is_set()))
            except MultipartTransferError as error:
                self._assert_readable();unanswered=unanswered and error.network
                if error.code!='multipart_transport_failed':raise
                if attempt<2:continue
                if unanswered:self._session.note_transport_fault()
                raise ExecutionControlError('execution_source_unavailable') from None
            self._assert_readable();facts={key.lower():value for key,value in response.headers.items()}
            if response.status in {403,408,429} or 500<=response.status<600:
                # Storage answered but was unavailable. That is not a changed
                # source, so siblings keep their authority even on the last try.
                rejected=grant if response.status==403 else None;unanswered=False
                if attempt<2:continue
                raise ExecutionControlError('execution_source_unavailable')
            if (response.status!=206 or facts.get('etag')!=source['etag'] or facts.get('content-length')!=str(end-start+1)
                    or facts.get('content-range')!=f'bytes {start}-{end}/{source["byteLength"]}' or len(response.body)!=end-start+1):
                self._session.cancel_event.set();raise ExecutionControlError('execution_source_changed')
            with self._counter_lock:
                self.bytes_transferred+=len(response.body);self.upstream_requests+=1
            return response.body
        raise ExecutionControlError('execution_source_unavailable')

    def __enter__(self):self._thread.start();return self
    def __exit__(self,*_):
        self._stopped.set()
        with self._connection_lock:connections=list(self._connections)
        for connection in connections:
            try:connection.shutdown(socket.SHUT_RDWR)
            except OSError:pass
            connection.close()
        self._server.shutdown();self._server.server_close();self._thread.join(timeout=1)
        with self._cache_lock:self._cache.clear();self._cache_bytes=0
        self._grants.clear()
