"""One actual Bun child renders through a private, narrowly typed control bridge."""
from __future__ import annotations

import asyncio
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import math
from pathlib import Path
import re
import secrets
import sys
import time
from threading import BoundedSemaphore, Event, Lock, Thread

from . import log_context
from .artifacts import AssignedArtifacts
from .clip_preparation_runtime import environment, verify_prepare_runtime
from .control import ExecutionControlError
from .multipart import MultipartTransferError
from .native_runtime import NativeOperationFailure, _file_facts, _json, _work
from .process import MediaProcessError, run_owned_process_async
from .source_server import ScopedSourceServer, CHUNK_BYTES

# The render child's exit when it stopped at its own deadline (`render-group-cli.ts`).
RENDER_DEADLINE_EXIT_CODE = 75
# The finished file of each deliverable: its artifact role, content type, size cap and facts field.
# The cap of a package is `EDITOR_PACKAGE_MAX_BYTES` in `packages/validators/src/editor-package.ts`.
FILES = {'video':('render_variant','video/mp4',10*1024**3,'renderVariant'),
         'editor_package':('editor_package','application/zip',8*1024**3,'editorPackage')}
# An Editor Package is a render group with a function of its own, so packages never take a render's container.
FUNCTIONS = {'video':'render_group','editor_package':'editor_package'}


def deliverable(command):
    value=command.get('deliverable')
    if not isinstance(value,str) or value not in FILES:raise NativeOperationFailure('render_command_invalid')
    return value


def artifact_binding(input_hash, render_id, role):
    value={'version':1,'kind':'render_artifact','role':role,'renderId':render_id,'inputHash':input_hash}
    return hashlib.sha256(json.dumps(value,separators=(',',':')).encode()).hexdigest()


class _ControlHttpServer(ThreadingHTTPServer):
    def handle_error(self,request,client_address):
        # A render child that is cancelled or exits hangs up mid-exchange. That
        # is its own outcome, already handled, not a server fault worth a traceback.
        if isinstance(sys.exc_info()[1],ConnectionError):return
        super().handle_error(request,client_address)


class RenderControlServer:
    def __init__(self,session,package,work,sources,*,transport=None):
        self.session=session;self.work=work;self.sources=sources;self.transport=transport
        self.artifacts=AssignedArtifacts(session,package);self.outputs={};self.uploaded={};self.settled=set()
        self.outcome=None;self.error=None;self.operations={};self._lock=Lock();self._started=Event();self._slots=BoundedSemaphore(4);self._progress_slot=BoundedSemaphore(1)
        self._path='/'+secrets.token_urlsafe(32)
        command=package.command;self._command=command
        self.file_role,self.file_type,file_bytes,self.file_facts=FILES[deliverable(command)]
        members={variant['renderId'] for variant in command['variants']}
        if not 1<=len(members)<=4:raise NativeOperationFailure('render_command_invalid')
        for output in package.outputs:
            role=output['role']
            render_id=next((value for value in members if output['bindingHash']==artifact_binding(package.input_hash,value,role)),None)
            mime,maximum=(self.file_type,file_bytes) if role==self.file_role else ('application/json',65536)
            if (role not in {self.file_role,'render_outcome'} or render_id is None or (render_id,role) in self.outputs
                    or output['contentType']!=mime or output['maxBytes']>maximum):raise NativeOperationFailure('native_assignment_invalid')
            self.outputs[render_id,role]=output
        self.render_ids=sorted({value[0] for value in self.outputs})
        if not self.render_ids or any((identity,role) not in self.outputs for identity in self.render_ids for role in (self.file_role,'render_outcome')):
            raise NativeOperationFailure('native_assignment_invalid')
        # Handler threads can outlive the invocation; their lines keep its IDs.
        self._log_fields=log_context.fields()
        owner=self
        class Handler(BaseHTTPRequestHandler):
            protocol_version='HTTP/1.1'
            def log_message(self,*_):pass
            def do_POST(self):
                with log_context.use(owner._log_fields):self.serve()
            def serve(self):
                self.close_connection=True
                # Progress is routed by path, before its body is read, so no
                # failure of a cosmetic report can reach the command path below.
                if self.path==owner._path+'/progress':return self.progress()
                if self.path!=owner._path:return self.reply(404,{})
                if not owner._slots.acquire(blocking=False):return self.reply(503,{})
                try:
                    try:command=self.body()
                    except BaseException as error:return self.fail(error)
                    try:self.reply(200,owner.handle(command))
                    except BaseException as error:self.fail(error)
                finally:owner._slots.release()
            def body(self):
                raw=self.headers.get('Content-Length','')
                if not re.fullmatch(r'[0-9]{1,5}',raw) or not 0<int(raw)<=65536:raise ValueError()
                body=self.rfile.read(int(raw))
                if len(body)!=int(raw):raise ValueError()
                return _json(body,65536)
            def progress(self):
                # The encode percent is cosmetic. Its transport, read, parse,
                # handler and reply all fail here, and none of them records an
                # error or stops the render. It never takes a command slot.
                try:
                    if not owner._progress_slot.acquire(blocking=False):return self.reply(503,{})
                    try:
                        try:owner.progress(self.body());status=200
                        except Exception:status=400
                    finally:owner._progress_slot.release()
                    self.reply(status,{})
                except Exception:pass
            def fail(self,error):
                with owner._lock:
                    if owner.error is None:owner.error=error
                owner.session.cancel_event.set()
                self.reply(502,{'errorCode':'render_control_unavailable'})
            def reply(self,status,value):
                raw=json.dumps(value,separators=(',',':'),allow_nan=False).encode()
                self.send_response(status);self.send_header('Content-Length',str(len(raw)));self.send_header('Content-Type','application/json');self.send_header('Connection','close');self.end_headers()
                try:self.wfile.write(raw)
                except (OSError,ConnectionError):pass
        self._server=_ControlHttpServer(('127.0.0.1',0),Handler);self._server.daemon_threads=True;self._server.block_on_close=False
        self._thread=Thread(target=self._server.serve_forever,kwargs={'poll_interval':0.05},daemon=True,name='render-control')
        self.url=f'http://127.0.0.1:{self._server.server_address[1]}'+self._path

    def __enter__(self):self._thread.start();return self
    def __exit__(self,*_):self._server.shutdown();self._server.server_close();self._thread.join(timeout=1)
    def allow(self):self.session.assert_live();self._started.set()

    def path(self,value,*,exists=False):
        if not isinstance(value,str) or len(value)>4096:raise NativeOperationFailure('native_scratch_invalid')
        path=Path(value)
        if not path.is_absolute() or path.is_symlink() or self.work not in path.resolve().parents:raise NativeOperationFailure('native_scratch_invalid')
        cursor=path.parent
        while cursor!=self.work:
            if cursor.is_symlink():raise NativeOperationFailure('native_scratch_invalid')
            cursor=cursor.parent
        if exists and not path.is_file():raise NativeOperationFailure('native_scratch_invalid')
        return path

    def _record(self,published):
        if published.render_group is not None:
            with self._lock:
                if self.outcome is not None and self.outcome!=published.render_group:raise ExecutionControlError('execution_response_invalid')
                self.outcome=published.render_group

    def progress(self,command):
        """Hand a well-formed encode percent to the session's throttled reporter.
        Anything else is dropped: progress is never refused and never stops the render."""
        value=command.get('progress') if isinstance(command,dict) else None
        if isinstance(command,dict) and set(command)=={'progress'} and type(value) in {int,float} and math.isfinite(value):
            with self._lock:self.operations['progress']=self.operations.get('progress',0)+1
            try:self.session.report_progress('encoding',value)
            except Exception:pass

    def handle(self,command):
        if not self._started.is_set():raise ExecutionControlError('execution_start_unconfirmed')
        if not isinstance(command,dict):raise NativeOperationFailure('render_command_invalid')
        operation=command.get('operation')
        fields={'authority':set(),'finish':set(),'upload':{'renderId','path'},'complete':{'renderId','byteLength','durationSec','captionDiagnostics'},
            'fail':{'renderId','errorCode','disposition'},'download':{'sourceName','path','maxBytes'}}
        if operation not in fields or set(command)!={'operation'}|fields[operation]:raise NativeOperationFailure('render_command_invalid')
        with self._lock:self.operations[operation]=self.operations.get(operation,0)+1
        if operation=='finish':
            if self.outcome is None or self.settled!=set(self.render_ids):raise ExecutionControlError('execution_result_unconfirmed')
            return self.outcome
        self.session.assert_live()
        if operation=='authority':
            self.session.confirm_started();return {}
        if operation=='download':
            name=command['sourceName'];source=self.sources._sources.get(name)
            if source is None or type(command['maxBytes']) is not int or not source['byteLength']<=command['maxBytes']<=10*1024**3:raise NativeOperationFailure('native_source_invalid')
            path=self.path(command['path']);digest=hashlib.sha256();cursor=0
            with path.open('xb') as output:
                while cursor<source['byteLength']:
                    chunk=self.sources._read(source,cursor,min(source['byteLength']-1,cursor+CHUNK_BYTES-1))
                    output.write(chunk);digest.update(chunk);cursor+=len(chunk)
            if 'sha256' in source and source['sha256']!=digest.hexdigest():raise NativeOperationFailure('native_source_changed')
            path.chmod(0o400);return {}
        render_id=command['renderId']
        if render_id not in self.render_ids or render_id in self.settled:raise ExecutionControlError('execution_artifact_already_claimed')
        if operation=='upload':
            assigned=self.outputs[render_id,self.file_role];path=self.path(command['path'],exists=True)
            size,sha=_file_facts(path,self.session,assigned['maxBytes']);path.chmod(0o400)
            try:completed=asyncio.run(self.artifacts.upload_only(assigned['artifactId'],path,content_type=self.file_type,byte_length=size,sha256=sha,transport=self.transport))
            except MultipartTransferError:
                # A lost upload fails its variant. Only lost authority stops the siblings.
                # upload_only already recorded a transport fault if storage never answered.
                if self.session.cancel_event.is_set():raise
                return {'uploadFailed':True}
            with self._lock:self.uploaded[render_id]=completed
            return {}
        if operation=='complete':
            uploaded=self.uploaded.get(render_id)
            if uploaded is None or command['byteLength']!=uploaded.byte_length:raise NativeOperationFailure('native_result_invalid')
            facts={'renderId':render_id,'durationSec':command['durationSec']}
            if command['captionDiagnostics'] is not None:facts['captionDiagnostics']=command['captionDiagnostics']
            published=asyncio.run(self.artifacts.commit_uploaded(self.outputs[render_id,self.file_role]['artifactId'],facts_builder=lambda _: {self.file_facts:facts}))
        else:
            if (not isinstance(command['errorCode'],str) or re.fullmatch(r'[a-z][a-z0-9_]{0,99}',command['errorCode']) is None
                    or command['disposition'] not in {'retryable','permanent'}):raise NativeOperationFailure('render_command_invalid')
            assigned=self.outputs[render_id,'render_outcome']
            failure={'version':1,'kind':'failed','renderId':render_id,'bindingHash':assigned['bindingHash'],'errorCode':command['errorCode'],'disposition':command['disposition']}
            path=self.work/(render_id+'-failure.json');raw=json.dumps(failure,separators=(',',':')).encode();path.write_bytes(raw);path.chmod(0o400)
            published=asyncio.run(self.artifacts.upload(assigned['artifactId'],path,content_type='application/json',byte_length=len(raw),sha256=hashlib.sha256(raw).hexdigest(),transport=self.transport))
        with self._lock:self.settled.add(render_id)
        self._record(published);return {}


async def run_render_group(session,package,work:Path,*,transport=None,source_transport=None,bun_executable='bun',verify_runtime=verify_prepare_runtime):
    package.assert_session(session);session.assert_live();directory=_work(work);command=package.command
    if (not isinstance(command,dict) or package.function_name!=FUNCTIONS[deliverable(command)] or command.get('kind')!='render_group' or command.get('version')!=1
            or not isinstance(command.get('preparation'),dict) or command.get('groupId')!=session.fence['reference'].get('subject',{}).get('id')):
        raise NativeOperationFailure('render_command_invalid')
    if await verify_runtime(session,bun_executable=bun_executable)!=command['preparation'].get('toolchainFingerprint'):raise NativeOperationFailure('render_runtime_invalid',True)
    original=[source for source in package.sources if source['name']=='original']
    if len(original)!=1 or {key:original[0].get(key) for key in ('storageKey','etag','byteLength','sha256')}!=command['preparation'].get('source'):raise NativeOperationFailure('native_source_invalid')
    try:
        assets=command['assets'];frozen=[*assets['visuals'],*assets['fonts'],*assets['audio'],*([assets['logo']] if assets['logo'] else []),*([command['dub']['audio']] if command.get('dub') else [])]
        sources=[original[0],*({'name':value['name'],**value['object']} for value in frozen)]
    except (KeyError,TypeError):raise NativeOperationFailure('render_command_invalid') from None
    raw=json.dumps(command,separators=(',',':'),ensure_ascii=False,allow_nan=False).encode()
    if len(raw)>16*1024**2:raise NativeOperationFailure('render_command_invalid')
    input_path=directory/'render-input.json';input_path.write_bytes(raw);input_path.chmod(0o400)
    with ScopedSourceServer(session,sources,transport=source_transport) as source_server, RenderControlServer(session,package,directory,source_server,transport=transport) as control:
        started=None
        def on_start(pid):
            nonlocal started
            started=time.monotonic();session.on_process_start(pid);source_server.allow_reads();control.allow()
        body=json.dumps({'inputPath':str(input_path),'work':str(directory),'attemptToken':session.fence['attemptToken'],
            'renderIds':control.render_ids,'rpcUrl':control.url,'sourceBaseUrl':source_server.url('original').rsplit('/',1)[0]+'/'},separators=(',',':')).encode()
        try:
            result=await run_owned_process_async([bun_executable,str(Path(__file__).resolve().parents[2]/'src/render-group-cli.ts')],input_bytes=body,
                timeout_seconds=session.remaining_seconds,kill_grace_seconds=5,env=environment(),on_start=on_start,cancel_event=session.cancel_event,max_file_bytes=10*1024**3)
        except MediaProcessError as error:
            if control.error:raise control.error
            if error.code in {'media_process_start_unconfirmed','media_execution_cancelled'}:raise ExecutionControlError('execution_authority_lost') from None
            raise NativeOperationFailure('render_process_unavailable',True) from None
        if control.error:raise control.error
        detector_executions=None;phases={};validation_lines=0
        for line in result.stderr.splitlines():
            try:
                diagnostic=json.loads(line)
                if (diagnostic.get('message')=='clip_render_output_validation' and validation_lines<8
                        and type(diagnostic.get('accepted')) is bool):
                    validation_lines+=1
                    codes=diagnostic.get('diagnosticCodes',[])
                    safe={'level':'info' if diagnostic['accepted'] else 'error','message':'clip_render_output_validation',
                        'accepted':diagnostic['accepted'],'diagnosticCodes':[code for code in codes[:32]
                            if isinstance(code,str) and re.fullmatch(r'[a-z][a-z0-9_]{0,99}',code)] if isinstance(codes,list) else []}
                    for key in ('expectedDurationSec','videoDurationSec','videoEndSec','videoFrames','audioDurationSec'):
                        value=diagnostic.get(key)
                        if type(value) in {int,float} and math.isfinite(value) and 0<=value<=36_000_000:safe[key]=value
                    print(log_context.line(safe),file=sys.stderr)
                value=diagnostic.get('counts',{}).get('detectorExecutions')
                if diagnostic.get('message')=='clip_render_attempt_metrics' and type(value) is int and 0<=value<=32:detector_executions=value
                if diagnostic.get('message')=='clip_render_attempt_metrics' and isinstance(diagnostic.get('phaseMs'),dict):
                    phases={key:value for key,value in diagnostic['phaseMs'].items() if key in {'presign','probe','download','asset_validation','evidence_read','analysis','compose','encode','validate','upload','drain','persistence','cleanup'}
                        and type(value) in {int,float} and math.isfinite(value) and 0<=value<=36_000_000}
            except (ValueError,AttributeError):pass
        if result.returncode or control.outcome is None or _json(result.stdout,65536)!=control.outcome:
            print(log_context.line({'level':'error','message':'render_native_child_unconfirmed','exitCode':result.returncode,'phaseMs':phases,
                'controlOperations':control.operations,'sourceBytesTransferred':source_server.bytes_transferred,'sourceRequests':source_server.upstream_requests}),file=sys.stderr)
            if result.returncode==RENDER_DEADLINE_EXIT_CODE and started is not None:
                # A retry shares what is left of this operation and may need as long again.
                raise NativeOperationFailure('render_deadline_exceeded',session.remaining_seconds>=time.monotonic()-started)
            raise NativeOperationFailure('render_result_unconfirmed',True)
        print(log_context.line({'level':'info','message':'render_group_metrics','phaseMs':phases,'controlOperations':control.operations,
            'sourceBytesTransferred':source_server.bytes_transferred,'sourceRequests':source_server.upstream_requests}),file=sys.stderr)
        return {'outcome':control.outcome,'bytesTransferred':source_server.bytes_transferred,'upstreamRequests':source_server.upstream_requests,'detectorExecutions':detector_executions}
