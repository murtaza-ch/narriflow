import hashlib
import json
import os
from pathlib import Path
import subprocess
import tempfile
import threading
from types import SimpleNamespace
import unittest
from contextlib import redirect_stderr
from io import StringIO
from unittest.mock import patch, AsyncMock
from uuid import uuid4

from narriflow_media.render_runtime import run_render_group,artifact_binding,ScopedSourceServer
from narriflow_media.multipart import TransferResponse
from narriflow_media.transfer import load_work_package
from narriflow_media.artifacts import ArtifactCommitUnconfirmed
from narriflow_media.native_runtime import NativeOperationFailure
from narriflow_media.process import ProcessResult
from transfer_fakes import put_grant


class RenderControlHangupTests(unittest.TestCase):
    def test_a_child_that_hangs_up_leaves_no_traceback_but_a_real_fault_still_does(self):
        from http.server import BaseHTTPRequestHandler
        import http.client
        from narriflow_media.render_runtime import _ControlHttpServer
        class Handler(BaseHTTPRequestHandler):
            protocol_version='HTTP/1.1'
            def log_message(self,*_):pass
            def do_POST(self):raise ConnectionResetError(54,'Connection reset by peer')
            def do_GET(self):raise ValueError('a real fault')
        server=_ControlHttpServer(('127.0.0.1',0),Handler);server.daemon_threads=True
        thread=threading.Thread(target=server.serve_forever,kwargs={'poll_interval':0.05},daemon=True);thread.start()
        try:
            for method,traced in (('POST',False),('GET',True)):
                with self.subTest(method=method):
                    logs=StringIO()
                    with redirect_stderr(logs):
                        connection=http.client.HTTPConnection('127.0.0.1',server.server_address[1],timeout=3)
                        connection.request(method,'/',body=b'{}' if method=='POST' else None)
                        with self.assertRaises((http.client.RemoteDisconnected,ConnectionError)):connection.getresponse()
                        connection.close()
                        for _ in range(100):
                            if logs.getvalue() or not traced:break
                            threading.Event().wait(.01)
                    self.assertEqual('Traceback' in logs.getvalue(),traced)
        finally:
            server.shutdown();server.server_close();thread.join(1)


class RenderProgressBridgeTests(unittest.IsolatedAsyncioTestCase):
    """The real bridge handler: an encode percent never cancels the render or holds it at exit."""
    async def bridge(self,report):
        from narriflow_media.render_runtime import RenderControlServer
        identity,group_id=str(uuid4()),str(uuid4());input_hash='d'*64
        source={'storageKey':'execution/frozen/original','etag':'"source"','byteLength':5,'sha256':'a'*64}
        command={'version':1,'kind':'render_group','deliverable':'video','groupId':group_id,'preparation':{'source':source,'toolchainFingerprint':'a'*64},
            'variants':[{'renderId':identity}],'assets':{'visuals':[],'fonts':[],'audio':[],'logo':None}}
        outputs=[{'artifactId':str(uuid4()),'role':role,'bindingHash':artifact_binding(input_hash,identity,role),'contentType':mime,'contentTypes':[mime],'maxBytes':maximum}
            for role,mime,maximum in [('render_variant','video/mp4',1024),('render_outcome','application/json',65536)]]
        class Session:
            fence={'reference':{'inputHash':input_hash,'subject':{'kind':'render_group','id':group_id}},'attemptToken':str(uuid4()),'owner':str(uuid4())}
            remaining_seconds=60;cancel_event=threading.Event()
            def assert_live(self):pass
            def report_progress(self,phase,value):report(phase,value)
            def transfer(self,action,**fields):
                return type('Result',(),{'disposition':{'functionName':'render_group','inputHash':input_hash,'input':{'kind':'inline','command':command},'sources':[{'name':'original',**source}],'outputs':outputs}})()
        session=Session();package=await load_work_package(session)
        return session,RenderControlServer(session,package,Path(tempfile.gettempdir()),None)

    @staticmethod
    def post(url,body,timeout=3):
        import http.client
        from urllib.parse import urlsplit
        parts=urlsplit(url);connection=http.client.HTTPConnection(parts.hostname,parts.port,timeout=timeout)
        try:
            connection.request('POST',parts.path,body=json.dumps(body).encode(),headers={'Content-Type':'application/json'})
            return connection.getresponse().status
        finally:connection.close()

    async def test_a_failed_reply_header_write_neither_cancels_nor_records_an_error(self):
        import http.client
        from http.server import BaseHTTPRequestHandler
        reported=[]
        session,server=await self.bridge(lambda phase,value:reported.append((phase,value)))
        def reset(self):raise ConnectionResetError(54,'Connection reset by peer')
        with server,patch.object(BaseHTTPRequestHandler,'end_headers',reset):
            with self.assertRaises((http.client.RemoteDisconnected,ConnectionError)):self.post(server.url+'/progress',{'progress':40})
            for _ in range(100):
                if reported:break
                threading.Event().wait(.01)
        self.assertEqual(reported,[('encoding',40)])
        self.assertFalse(session.cancel_event.is_set())
        self.assertIsNone(server.error)

    async def test_a_progress_reply_still_pending_at_exit_neither_cancels_nor_holds_the_exit(self):
        import time
        release=threading.Event();entered=threading.Event()
        def blocked(phase,value):entered.set();release.wait(5)
        session,server=await self.bridge(blocked)
        abandoned=[]
        def send():
            # The child gives up on the reply, as Bun's short progress timeout does.
            try:self.post(server.url+'/progress',{'progress':40},.2)
            except Exception as error:abandoned.append(error)
        with server:
            sender=threading.Thread(target=send,daemon=True)
            sender.start();self.assertTrue(entered.wait(3))
            began=time.monotonic()
        self.assertLess(time.monotonic()-began,1.5)
        sender.join(3);self.assertEqual(len(abandoned),1)
        release.set()
        self.assertFalse(session.cancel_event.is_set())
        self.assertIsNone(server.error)
        # A malformed percent is dropped, not refused.
        session,server=await self.bridge(lambda *_:None)
        with server:self.assertEqual(self.post(server.url+'/progress',{'progress':'x'}),200)
        self.assertFalse(session.cancel_event.is_set())


    async def test_a_progress_request_cut_two_bytes_short_neither_cancels_nor_records_an_error(self):
        import socket
        from urllib.parse import urlsplit
        reported=[]
        session,server=await self.bridge(lambda phase,value:reported.append((phase,value)))
        parts=urlsplit(server.url);body=json.dumps({'progress':40}).encode()
        def truncated(half_close):
            connection=socket.create_connection((parts.hostname,parts.port),timeout=3)
            try:
                connection.sendall(f'POST {parts.path}/progress HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\nContent-Length: {len(body)}\r\n\r\n'.encode()+body[:-2])
                if not half_close:return b''
                # The writer hangs up two bytes early; the bridge reads a short body.
                connection.shutdown(socket.SHUT_WR)
                return connection.recv(64)
            finally:connection.close()
        with server:
            self.assertTrue(truncated(True).startswith(b'HTTP/1.1 400'))
            truncated(False);threading.Event().wait(.3)
            # The progress path is free again, and a whole report still reaches the session.
            self.assertEqual(self.post(server.url+'/progress',{'progress':40}),200)
        self.assertEqual(reported,[('encoding',40)])
        self.assertFalse(session.cancel_event.is_set())
        self.assertIsNone(server.error)

    async def test_a_progress_body_on_the_command_path_is_a_command_failure(self):
        session,server=await self.bridge(lambda *_:None)
        with server:self.assertEqual(self.post(server.url,{'operation':'progress','progress':40}),502)
        self.assertTrue(session.cancel_event.is_set())


class EditorPackageControlTests(unittest.TestCase):
    """A package travels as the renders do, with its own role, type, cap and facts field."""
    identity,input_hash='1'*8+'-1111-4111-8111-111111111111','d'*64

    def package(self,*,deliverable='editor_package',file=('editor_package','application/zip',8*1024**3)):
        outputs=[{'artifactId':role,'role':role,'bindingHash':artifact_binding(self.input_hash,self.identity,role),'contentType':mime,'maxBytes':maximum}
            for role,mime,maximum in [file,('render_outcome','application/json',65536)]]
        return SimpleNamespace(input_hash=self.input_hash,outputs=outputs,function_name='editor_package',assert_session=lambda _:None,
            command={'deliverable':deliverable,'variants':[{'renderId':self.identity}]})

    def server(self,package,work):
        from narriflow_media.render_runtime import RenderControlServer
        session=SimpleNamespace(assert_live=lambda:None,cancel_event=threading.Event())
        return RenderControlServer(session,package,work,None)

    def test_the_zip_is_uploaded_and_committed_with_package_facts(self):
        sent=[]
        class Artifacts:
            def __init__(self,*_):pass
            async def upload_only(self,artifact_id,path,**fields):
                sent.append((artifact_id,fields['content_type'],fields['byte_length'],fields['sha256']));return SimpleNamespace(byte_length=fields['byte_length'])
            async def commit_uploaded(self,artifact_id,*,facts_builder):
                sent.append((artifact_id,facts_builder(None)));return SimpleNamespace(render_group=None)
        with tempfile.TemporaryDirectory() as directory,patch('narriflow_media.render_runtime.AssignedArtifacts',Artifacts):
            work=Path(directory).resolve();path=work/'clip.zip';path.write_bytes(b'zip')
            server=self.server(self.package(),work)
            try:
                server.allow()
                server.handle({'operation':'upload','renderId':self.identity,'path':str(path)})
                server.handle({'operation':'complete','renderId':self.identity,'byteLength':3,'durationSec':12.5,'captionDiagnostics':{'omittedCodePoints':['U+1F9FF']}})
            finally:server._server.server_close()
        self.assertEqual(sent,[('editor_package','application/zip',3,hashlib.sha256(b'zip').hexdigest()),
            ('editor_package',{'editorPackage':{'renderId':self.identity,'durationSec':12.5,'captionDiagnostics':{'omittedCodePoints':['U+1F9FF']}}})])

    def test_a_file_assigned_as_the_other_deliverable_or_over_its_cap_is_refused(self):
        cases=[self.package(file=('render_variant','video/mp4',1024)),self.package(file=('editor_package','video/mp4',1024)),
            self.package(file=('editor_package','application/zip',8*1024**3+1)),self.package(deliverable='video'),self.package(deliverable='other'),self.package(deliverable=None)]
        with patch('narriflow_media.render_runtime.AssignedArtifacts'):
            for package in cases:
                with self.subTest(outputs=package.outputs[0],deliverable=package.command['deliverable']),self.assertRaises(NativeOperationFailure):
                    self.server(package,Path(tempfile.gettempdir()))

    def test_a_package_runs_only_in_its_own_function(self):
        import asyncio
        reference={'subject':{'id':'group'}}
        session=SimpleNamespace(assert_live=lambda:None,fence={'reference':reference})
        async def verified(*_,**__):raise AssertionError('reached the runtime check')
        for function,deliverable,accepted in [('editor_package','editor_package',True),('render_group','video',True),('render_group','editor_package',False),('editor_package','video',False)]:
            package=self.package(deliverable=deliverable);package.function_name=function
            package.command.update(kind='render_group',version=1,preparation={},groupId='group')
            with self.subTest(function=function,deliverable=deliverable),tempfile.TemporaryDirectory() as directory:
                with self.assertRaises(AssertionError if accepted else NativeOperationFailure):
                    asyncio.run(run_render_group(session,package,Path(directory),verify_runtime=verified))


class RenderRuntimeTests(unittest.IsolatedAsyncioTestCase):
    async def test_actual_renderer_uploads_measured_bytes_then_waits_for_real_final_ack(self):
        await self.actual_operation()

    async def test_lost_publication_ack_retains_completed_upload_without_failure_or_cleanup_mutation(self):
        await self.actual_operation(lost_ack=True)

    async def test_a_refused_upload_fails_only_its_variant_with_a_typed_retryable_code(self):
        await self.actual_operation(refused_upload=True)

    async def test_changed_source_probe_publishes_only_a_typed_permanent_failure_proof(self):
        await self.actual_operation(source_mismatch=True)

    async def test_two_hundred_frozen_assets_use_only_the_original_initial_grant_and_read_the_selected_asset_on_demand(self):
        await self.actual_operation(many_assets=True)

    async def test_three_hour_source_renders_a_ten_second_middle_window_without_reading_the_whole_source(self):
        await self.actual_operation(long_source=True)

    async def test_interruption_logs_only_bounded_numeric_phase_and_control_facts(self):
        identity,group_id=str(uuid4()),str(uuid4());input_hash='d'*64
        source={'storageKey':'execution/frozen/original','etag':'"source"','byteLength':5,'sha256':'a'*64}
        command={'version':1,'kind':'render_group','deliverable':'video','groupId':group_id,'preparation':{'source':source,'toolchainFingerprint':'a'*64},
            'variants':[{'renderId':identity}],'assets':{'visuals':[],'fonts':[],'audio':[],'logo':None}}
        outputs=[{'artifactId':str(uuid4()),'role':role,'bindingHash':artifact_binding(input_hash,identity,role),'contentType':mime,'contentTypes':[mime],'maxBytes':maximum}
            for role,mime,maximum in [('render_variant','video/mp4',1024),('render_outcome','application/json',65536)]]
        class Session:
            fence={'reference':{'inputHash':input_hash,'subject':{'kind':'render_group','id':group_id}},'attemptToken':str(uuid4()),'owner':str(uuid4())}
            remaining_seconds=60;cancel_event=threading.Event()
            def assert_live(self):pass
            def transfer(self,action,**fields):
                assert action=='work-package'
                return type('Result',(),{'disposition':{'functionName':'render_group','inputHash':input_hash,'input':{'kind':'inline','command':command},'sources':[{'name':'original',**source}],'outputs':outputs}})()
        async def verified(*_,**__):return 'a'*64
        result=ProcessResult(70,b'',('\n'.join(json.dumps(value) for value in [
            {'message':'clip_render_output_validation','accepted':False,'diagnosticCodes':['output_video_duration_mismatch','https://private.invalid',1],
                'expectedDurationSec':75.302,'videoDurationSec':75.242,'videoFrames':2255,'videoEndSec':float('nan'),
                'audioDurationSec':float('inf'),'caption':'private caption','facts':{'source':'https://signed.invalid/?key=private'}},
            {'message':'clip_render_attempt_metrics','counts':{'detectorExecutions':0},'phaseMs':{'probe':2,'encode':float('nan'),'private':'https://signed.invalid/?key=private'},'caption':'private caption'},
        ])).encode())
        session=Session();package=await load_work_package(session);logs=StringIO()
        with tempfile.TemporaryDirectory() as directory,patch('narriflow_media.render_runtime.run_owned_process_async',AsyncMock(return_value=result)),redirect_stderr(logs):
            with self.assertRaises(NativeOperationFailure):await run_render_group(session,package,Path(directory),verify_runtime=verified)
        diagnostic,measured=[json.loads(line) for line in logs.getvalue().splitlines()]
        self.assertEqual(diagnostic,{'level':'error','message':'clip_render_output_validation','accepted':False,
            'diagnosticCodes':['output_video_duration_mismatch'],'expectedDurationSec':75.302,'videoDurationSec':75.242,'videoFrames':2255})
        self.assertEqual(measured['phaseMs'],{'probe':2})
        self.assertEqual(measured['controlOperations'],{})
        self.assertEqual(measured['sourceBytesTransferred'],0)
        self.assertNotIn('private',logs.getvalue())

    async def test_a_render_past_its_own_deadline_is_retried_only_when_as_much_time_is_left(self):
        for elapsed,remaining,retryable in [(300,2400,True),(2400,240,False)]:
            identity,group_id=str(uuid4()),str(uuid4());input_hash='d'*64
            source={'storageKey':'execution/frozen/original','etag':'"source"','byteLength':5,'sha256':'a'*64}
            command={'version':1,'kind':'render_group','deliverable':'video','groupId':group_id,'preparation':{'source':source,'toolchainFingerprint':'a'*64},
                'variants':[{'renderId':identity}],'assets':{'visuals':[],'fonts':[],'audio':[],'logo':None}}
            outputs=[{'artifactId':str(uuid4()),'role':role,'bindingHash':artifact_binding(input_hash,identity,role),'contentType':mime,'contentTypes':[mime],'maxBytes':maximum}
                for role,mime,maximum in [('render_variant','video/mp4',1024),('render_outcome','application/json',65536)]]
            class Session:
                fence={'reference':{'inputHash':input_hash,'subject':{'kind':'render_group','id':group_id}},'attemptToken':str(uuid4()),'owner':str(uuid4())}
                remaining_seconds=remaining;cancel_event=threading.Event()
                def assert_live(self):pass
                def on_process_start(self,pid):pass
                def transfer(self,action,**fields):
                    assert action=='work-package'
                    return type('Result',(),{'disposition':{'functionName':'render_group','inputHash':input_hash,'input':{'kind':'inline','command':command},'sources':[{'name':'original',**source}],'outputs':outputs}})()
            async def verified(*_,**__):return 'a'*64
            clock=[1000.0]
            async def child(*_,on_start,**__):
                on_start(1);clock[0]+=elapsed
                return ProcessResult(75,b'',b'')
            session=Session();package=await load_work_package(session)
            with tempfile.TemporaryDirectory() as directory,patch('narriflow_media.render_runtime.run_owned_process_async',child),\
                    patch('narriflow_media.render_runtime.time') as fake,redirect_stderr(StringIO()):
                fake.monotonic.side_effect=lambda:clock[0]
                with self.assertRaises(NativeOperationFailure) as raised:await run_render_group(session,package,Path(directory),verify_runtime=verified)
            self.assertEqual((raised.exception.code,raised.exception.retryable),('render_deadline_exceeded',retryable))

    async def test_a_dub_narration_is_a_scoped_source_beside_the_original_and_the_frozen_assets(self):
        for dub,expected in [(None,['original']),({'audio':{'name':'dub_audio','object':{'storageKey':'execution/1/attempt/owner/audio','etag':'"audio"','byteLength':90000,'sha256':'b'*64}},
                'language':'ur','segments':[[{'text':'x','startSec':0,'endSec':1}]]},['original','dub_audio'])]:
            identity,group_id=str(uuid4()),str(uuid4());input_hash='d'*64
            source={'storageKey':'execution/frozen/original','etag':'"source"','byteLength':5,'sha256':'a'*64}
            music={'name':'audio_1','id':str(uuid4()),'title':'Music','durationSec':1,'object':{'storageKey':'audio/frozen/1','etag':'"library"','byteLength':7,'sha256':'c'*64}}
            command={'version':1,'kind':'render_group','deliverable':'video','groupId':group_id,'preparation':{'source':source,'toolchainFingerprint':'a'*64},'dub':dub,
                'variants':[{'renderId':identity}],'assets':{'visuals':[],'fonts':[],'audio':[music],'logo':None}}
            outputs=[{'artifactId':str(uuid4()),'role':role,'bindingHash':artifact_binding(input_hash,identity,role),'contentType':mime,'contentTypes':[mime],'maxBytes':maximum}
                for role,mime,maximum in [('render_variant','video/mp4',1024),('render_outcome','application/json',65536)]]
            class Session:
                fence={'reference':{'inputHash':input_hash,'subject':{'kind':'render_group','id':group_id}},'attemptToken':str(uuid4()),'owner':str(uuid4())}
                remaining_seconds=60;cancel_event=threading.Event()
                def assert_live(self):pass
                def transfer(self,action,**fields):
                    assert action=='work-package'
                    return type('Result',(),{'disposition':{'functionName':'render_group','inputHash':input_hash,'input':{'kind':'inline','command':command},'sources':[{'name':'original',**source}],'outputs':outputs}})()
            async def verified(*_,**__):return 'a'*64
            session=Session();package=await load_work_package(session)
            with tempfile.TemporaryDirectory() as directory,patch('narriflow_media.render_runtime.run_owned_process_async',AsyncMock(return_value=ProcessResult(70,b'',b''))),\
                    patch('narriflow_media.render_runtime.ScopedSourceServer',side_effect=ScopedSourceServer) as servers,redirect_stderr(StringIO()):
                with self.assertRaises(NativeOperationFailure):await run_render_group(session,package,Path(directory),verify_runtime=verified)
            scoped=servers.call_args.args[1]
            self.assertEqual([item['name'] for item in scoped],[*expected[:1],'audio_1',*expected[1:]])
            if dub is not None:self.assertEqual(scoped[-1],{'name':'dub_audio',**dub['audio']['object']})

    async def actual_operation(self,*,fingerprint='a'*64,enforce_runtime=False,lost_ack=False,source_mismatch=False,many_assets=False,long_source=False,source_path=None,source_sha256=None,prepared_bundle=None,resolution='720p',aspect_ratio='ratio_1_1',fixture_document=None,inspect_output=None,refused_upload=False):
        root=Path(__file__).resolve().parents[4]
        with tempfile.TemporaryDirectory() as directory:
            base=Path(directory);source=Path(source_path) if source_path is not None else base/'original.mp4';work=base/'work';work.mkdir()
            if source_path is None:
                subprocess.run(['ffmpeg','-nostdin','-hide_banner','-loglevel','error','-y','-f','lavfi','-i','testsrc2=s=320x180:r=30:d=4','-f','lavfi','-i','sine=f=330:sample_rate=48000:d=4','-c:v','libx264','-threads','1','-pix_fmt','yuv420p','-c:a','aac','-movflags','+faststart','-shortest',str(source)],check=True,timeout=10)
            if long_source:
                piece=base/'piece.mp4';source.rename(piece)
                subprocess.run(['ffmpeg','-nostdin','-hide_banner','-loglevel','error','-y','-stream_loop','2699','-i',str(piece),'-t','10800','-c','copy','-movflags','+faststart',str(source)],check=True,timeout=60)
            source_size=source.stat().st_size
            if source_sha256 is None:
                with source.open('rb') as stream:source_sha=hashlib.file_digest(stream,'sha256').hexdigest()
            else:
                self.assertRegex(source_sha256,r'^[a-f0-9]{64}$');source_sha=source_sha256
            payload=None if long_source or source_path is not None else source.read_bytes()
            library_payload=None;audio=[]
            if many_assets:
                library=base/'library.wav'
                subprocess.run(['ffmpeg','-nostdin','-hide_banner','-loglevel','error','-y','-f','lavfi','-i','sine=f=880:sample_rate=16000:d=1','-c:a','pcm_s16le',str(library)],check=True,timeout=10)
                library_payload=library.read_bytes()
                audio=[{'name':f'audio_{index}','id':str(uuid4()),'title':'Fixture library','durationSec':1,'object':{'storageKey':f'audio/frozen/{index}',
                    'etag':'"library"','byteLength':len(library_payload),'sha256':hashlib.sha256(library_payload).hexdigest()}} for index in range(200)]
            if prepared_bundle is None:
                script="""import {readFileSync} from 'node:fs';import {productionWorkerProcessModule as worker} from './apps/media/src/worker-process.ts';import {clipPreparationBinding} from './packages/services/src/clip-preparation-input.ts';import {clipPreparationEngineHash,clipPreparationSpeech} from './packages/services/src/clip-preparation-policy.ts';import {preparationNeed,preparationWindow,previewWindowOf} from './packages/services/src/clip-preparation-window.ts';import {clipPreparationInputSchema} from './packages/validators/src/clip-preparation.ts';import {editorDocumentSchema} from './packages/validators/src/editor-document.ts';const {sourcePath,fixtureDocument,edit,...raw}=JSON.parse(readFileSync(0,'utf8'));raw.sourceProbe=(await worker.inspectMedia({sourcePath,signal:new AbortController().signal,deadlineMs:10000})).sourceProbe;raw.engineHash=await clipPreparationEngineHash(raw.toolchainFingerprint);const document=fixtureDocument??JSON.parse(readFileSync('./apps/media/src/__fixtures__/render-golden/documents.json','utf8')).cases['solo-auto-vertical'].document;/*edits*/edit.document=editorDocumentSchema.parse(document);raw.window=preparationWindow(preparationNeed(edit.document,edit.llmModel),raw.sourceProbe.durationSec);const previewWindow=previewWindowOf(raw.window);raw.speech=clipPreparationSpeech(edit.document.transcriptSlice,previewWindow);const preparation=clipPreparationInputSchema.parse({...raw,bindingHash:await clipPreparationBinding(raw)});console.log(JSON.stringify({preparation,previewWindow,edit}));"""
                if source_mismatch:
                    script=script.replace('/*edits*/', 'raw.sourceProbe.video.width++;raw.sourceProbe.facts.videos[0].width++;/*edits*/')
                if many_assets:
                    script=script.replace('/*edits*/',f"""document.studioEdits.music={{blocks:[{{id:'bed',assetId:{json.dumps(audio[-1]["id"])},url:null,title:null,startSec:0,endSec:null,sourceStartSec:0,volume:35,fadeInSec:0,fadeOutSec:0}}],ducking:false}};/*edits*/""")
                if long_source:
                    script=script.replace('/*edits*/',"document.clipStartSec+=5400;document.clipEndSec+=5406;for(const utterance of document.transcriptSlice){utterance.startSec+=5400;utterance.endSec+=5400;for(const word of utterance.words??[]){word.startSec+=5400;word.endSec+=5400;}}/*edits*/")
                raw={'version':2,'kind':'prepare_clip','preparationId':str(uuid4()),'projectId':str(uuid4()),'clipId':str(uuid4()),'sourceRevision':1,
                    'toolchainFingerprint':fingerprint,'audiogramColor':None,'sourcePath':str(source),
                    'edit':{'editorRevision':0,'wholeSource':not long_source,'llmModel':'caption-only' if long_source or fixture_document is not None else 'fixture'},
                    'source':{'storageKey':'execution/frozen/original','etag':'"source"','byteLength':source_size,'sha256':source_sha}}
                if fixture_document is not None:raw['fixtureDocument']=fixture_document
                prepared=subprocess.run(['bun','-e',script],input=json.dumps(raw).encode(),capture_output=True,cwd=root,timeout=20,check=True)
                generated=json.loads(prepared.stdout);preparation=generated['preparation'];preview_window=generated['previewWindow'];edit=generated['edit']
            else:
                preparation=prepared_bundle['preparation'];preview_window=prepared_bundle['ready']['result']['preview'];edit=prepared_bundle['edit']
                self.assertEqual(preparation['source']['byteLength'],source_size);self.assertEqual(preparation['source']['sha256'],source_sha)
            layout={'version':2,'engine':'scene-evidence-v3','sourceIdentity':source_sha,'analyzedAtISO':'2026-01-01T00:00:00.000Z','state':'failed','reason':'analysis_unavailable'}
            render_id=str(uuid4());group_id=str(uuid4());hash='d'*64
            command={'version':1,'kind':'render_group','watermark':True,'deliverable':'video','dub':None,'groupId':group_id,'workflowRunId':str(uuid4()),'workSetGeneration':str(uuid4()),'preparation':preparation,'edit':edit,
                'prepared':{'result':{'version':1,'preparationId':preparation['preparationId'],'bindingHash':preparation['bindingHash'],
                    'preview':{'artifactId':str(uuid4()),'startSec':preview_window['startSec'],'durationSec':preview_window['durationSec']},'peaks':{'state':'unavailable','reason':'peaks_unavailable'},
                    'layout':layout},'layout':layout},
                'workspace':{'id':str(uuid4()),'ownerUserId':str(uuid4()),'pricingTier':'business' if long_source or prepared_bundle is not None else 'free'},'captionLanguage':None,'brandSnapshot':None,
                'clip':{'index':0,'title':None},
                'variants':[{'renderId':render_id,'aspectRatio':aspect_ratio,'resolution':resolution,'exportVariantId':None,'export':None}],
                'assets':{'visuals':[],'fonts':[],'audio':audio,'logo':None}}
            if prepared_bundle is not None:command['prepared']=prepared_bundle['ready']
            capsule=json.dumps(command,separators=(',',':'),ensure_ascii=False,allow_nan=False).encode()
            outputs=[{'artifactId':str(uuid4()),'role':role,'bindingHash':artifact_binding(hash,render_id,role),'contentType':mime,'contentTypes':[mime],'maxBytes':maximum}
                for role,mime,maximum in [('render_variant','video/mp4',512*1024**2),('render_outcome','application/json',65536)]]
            uploads={};upload_parts={};calls=[];starts=[];source_reads=[]
            class Session:
                fence={'reference':{'inputHash':hash,'subject':{'kind':'render_group','id':group_id}},'attemptToken':str(uuid4()),'owner':str(uuid4())}
                remaining_seconds=180;cancel_event=threading.Event()
                def assert_live(self):
                    if self.cancel_event.is_set():raise RuntimeError('cancelled')
                def on_process_start(self,pid):os.kill(pid,0);starts.append(pid)
                def transfer(self,action,**fields):
                    calls.append((action,fields));result={}
                    if action=='work-package':result={'disposition':'work_package','functionName':'render_group','inputHash':hash,'input':({'kind':'object','url':'https://scoped.invalid/capsule','headers':{},'storageKey':'projects/frozen/render-input.json',
                            'etag':'"capsule"','byteLength':len(capsule),'sha256':hashlib.sha256(capsule).hexdigest()} if many_assets or prepared_bundle is not None else {'kind':'inline','command':command}),
                        'sources':[{'name':'original',**preparation['source'],'url':'https://scoped.invalid/original','headers':{'if-match':'"source"'}}],'outputs':outputs}
                    elif action=='source-read':
                        assert starts
                        name=fields['sourceId'];frozen=preparation['source'] if name=='original' else next(item['object'] for item in audio if item['name']==name)
                        result={'disposition':'source_read','sourceId':name,'object':frozen,'grant':{'url':'https://scoped.invalid/'+name,'headers':{'if-match':frozen['etag']}}}
                    elif action=='upload-put':result=put_grant(fields,key='execution/'+fields['artifactId'],url='https://scoped.invalid/'+fields['artifactId']+'/1')
                    elif action=='upload-initialize':result={'disposition':'upload_ready','artifactId':fields['artifactId'],'uploadId':'fixture','byteLength':fields['byteLength'],'partSizeBytes':16777216,'partCount':(fields['byteLength']+16777215)//16777216,
                        'grants':[{'partNumber':part['partNumber'],'url':'https://scoped.invalid/'+fields['artifactId']+'/'+str(part['partNumber']),'headers':{}} for part in fields['parts']]}
                    elif action=='upload-parts':result={'disposition':'upload_parts','artifactId':fields['artifactId'],'grants':[{'partNumber':part['partNumber'],'url':'https://scoped.invalid/'+fields['artifactId']+'/'+str(part['partNumber']),'headers':{}} for part in fields['parts']]}
                    elif action=='upload-complete':
                        output=next(item for item in outputs if item['artifactId']==fields['artifactId'])
                        result={'disposition':'upload_completed','artifactId':output['artifactId'],'object':{'key':'execution/'+output['artifactId'],'etag':'"sealed"','byteLength':fields['byteLength'],'sha256':fields['sha256'],'contentType':output['contentType']}}
                    else:raise AssertionError(action)
                    return type('Result',(),{'disposition':result})()
                def confirm_started(self):
                    if self.command('read-disposition').disposition['disposition']!='started':
                        from narriflow_media.control import ExecutionControlError
                        raise ExecutionControlError('execution_authority_lost')
                def command(self,action,**fields):
                    calls.append((action,fields));assert starts
                    if action=='read-disposition':return type('Result',(),{'disposition':{'disposition':'started'}})()
                    assert action=='commit-artifact'
                    if lost_ack:
                        from narriflow_media.control import ExecutionControlError
                        raise ExecutionControlError('execution_http_unavailable')
                    failed=fields['artifact']['role']=='render_outcome'
                    return type('Result',(),{'disposition':{'disposition':'committed','artifactId':fields['artifact']['artifactId'],
                        'renderGroup':{'status':'failed' if failed else 'completed','requested':1,'succeeded':0 if failed else 1,'failed':1 if failed else 0,'superseded':0}}})()
            class Storage:
                async def request(self,grant,method,body,headers,*_):
                    if grant.url=='https://scoped.invalid/capsule':
                        self_size=len(capsule)
                        return TransferResponse(200,{'etag':'"capsule"','content-length':str(self_size)},capsule)
                    assert starts
                    if method=='GET':
                        original=grant.url.endswith('/original');data=payload if original else library_payload
                        etag='"source"' if original else '"library"'
                        assert headers['if-match']==etag;start,end=map(int,headers['range'][6:].split('-'))
                        if inspect_output is not None and original:source_reads.append({'start':start,'end':end,'ifMatch':headers['if-match']})
                        if original and payload is None:
                            with source.open('rb') as stream:stream.seek(start);body=stream.read(end-start+1)
                            size=source_size
                        else:
                            assert data is not None
                            body=data[start:end+1];size=len(data)
                        return TransferResponse(206,{'etag':etag,'content-length':str(end-start+1),'content-range':f'bytes {start}-{end}/{size}'},body)
                    artifact_id,part_number=grant.url.rsplit('/',2)[-2:]
                    if refused_upload and artifact_id==outputs[0]['artifactId']:return TransferResponse(400,{},b'')
                    upload_parts.setdefault(artifact_id,{})[int(part_number)]=bytes(body)
                    uploads[artifact_id]=b''.join(value for _,value in sorted(upload_parts[artifact_id].items()))
                    return TransferResponse(200,{'ETag':hashlib.md5(body,usedforsecurity=False).hexdigest()},b'')
            async def verified_runtime(*_,**__):return fingerprint
            session=Session();package=await load_work_package(session,transport=Storage())
            self.assertEqual([item['name'] for item in package.sources],['original'])
            if lost_ack:
                with self.assertRaises(ArtifactCommitUnconfirmed):
                    await run_render_group(session,package,work,transport=Storage(),source_transport=Storage(),**({} if enforce_runtime else {'verify_runtime':verified_runtime}))
                self.assertEqual([action for action,_ in calls if action in {'commit-artifact','fail','upload-abort'}],['commit-artifact'])
                self.assertEqual(list(uploads),[outputs[0]['artifactId']])
                return
            logs=StringIO()
            with redirect_stderr(logs):
                measured=await run_render_group(session,package,work,transport=Storage(),source_transport=Storage(),**({} if enforce_runtime else {'verify_runtime':verified_runtime}))
            metrics=[json.loads(value) for value in logs.getvalue().splitlines() if 'render_group_metrics' in value]
            self.assertEqual(len(metrics),1);self.assertIn('encode',metrics[0]['phaseMs']);self.assertEqual(metrics[0]['level'],'info')
            self.assertEqual(len(starts),1)
            self.assertEqual(measured['detectorExecutions'],0)
            commits=[fields['artifact'] for action,fields in calls if action=='commit-artifact']
            measured={**measured,'starts':len(starts),'artifacts':[{'role':item['role'],'byteLength':item['byteLength'],'sha256':item['sha256']} for item in commits]}
            if refused_upload:
                self.assertFalse(Session.cancel_event.is_set())
                self.assertEqual([item['role'] for item in commits],['render_outcome'])
                self.assertEqual(json.loads(uploads[outputs[1]['artifactId']]),{'version':1,'kind':'failed','renderId':render_id,
                    'bindingHash':outputs[1]['bindingHash'],'errorCode':'render_upload_failed','disposition':'retryable'})
                self.assertEqual(measured['outcome'],{'status':'failed','requested':1,'succeeded':0,'failed':1,'superseded':0})
                return measured
            if source_mismatch:
                self.assertEqual([item['role'] for item in commits],['render_outcome'])
                self.assertEqual(set(uploads),{outputs[1]['artifactId']})
                self.assertEqual(json.loads(uploads[outputs[1]['artifactId']]),{'version':1,'kind':'failed','renderId':render_id,
                    'bindingHash':outputs[1]['bindingHash'],'errorCode':'source_identity_mismatch','disposition':'permanent'})
                self.assertEqual(measured['outcome'],{'status':'failed','requested':1,'succeeded':0,'failed':1,'superseded':0})
                return measured
            self.assertEqual([item['role'] for item in commits],['render_variant'],uploads.get(outputs[1]['artifactId']))
            self.assertEqual(hashlib.sha256(uploads[outputs[0]['artifactId']]).hexdigest(),commits[0]['sha256'])
            self.assertEqual(measured['outcome'],{'status':'completed','requested':1,'succeeded':1,'failed':0,'superseded':0})
            if long_source:
                self.assertGreaterEqual(preparation['sourceProbe']['durationSec'],10800)
                self.assertEqual(edit['document']['clipStartSec'],5400)
                self.assertEqual(edit['document']['clipEndSec'],5410)
                self.assertLess(measured['bytesTransferred'],source_size)
                measured.update(sourceByteLength=source_size,sourceDurationSec=preparation['sourceProbe']['durationSec'],
                    requestedWindow={'startSec':5400,'endSec':5410},previewWindow=preview_window)
            if many_assets:
                names=sorted({fields['sourceId'] for action,fields in calls if action=='source-read'})
                self.assertEqual(names,['audio_199','original'])
                measured['frozenAssetCount']=len(audio);measured['sourceNamesRead']=names
            if inspect_output is not None:
                output_path=base/'uploaded-output.mp4';output_path.write_bytes(uploads[outputs[0]['artifactId']])
                measured['outputValidation']=inspect_output(output_path,source_reads)
            return measured
