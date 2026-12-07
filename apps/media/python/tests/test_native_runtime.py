from __future__ import annotations

from datetime import datetime,timezone
import hashlib
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
import json
import os
from pathlib import Path
import shutil
import ssl
import subprocess
import tempfile
import threading
import time
import unittest
from uuid import uuid4

from narriflow_media.control import ControlResponse,ExecutionControlClient
from narriflow_media.entrypoint import invoke_native
from narriflow_media.multipart import TransferResponse
from narriflow_media.native_runtime import run_asset_validation,run_outbound_delivery
from narriflow_media.signing import verify_execution_request


def instant(seconds): return datetime.fromtimestamp(seconds,timezone.utc).isoformat().replace('+00:00','Z')


class NativeOperationTests(unittest.IsolatedAsyncioTestCase):
    async def asset_or_notification_operation(self,mode='success'):
        root=Path(__file__).resolve().parents[4]
        font=root/'packages/caption-fonts/fonts/Inter-SemiBold.ttf'
        payload=font.read_bytes();digest=hashlib.sha256(payload).hexdigest()
        state={'started':False};calls=[];uploads={};outputs=[]
        notification=mode.startswith('notification')
        event_id,workspace_id=str(uuid4()),str(uuid4())
        if notification:
            payload=json.dumps({'id':event_id,'workspaceId':workspace_id}).encode();digest=hashlib.sha256(payload).hexdigest()
        command={'kind':'signed_notification','deliveryId':str(uuid4()),'eventId':event_id,'workspaceId':workspace_id,'inputHash':'d'*64,
            'url':'https://127.0.0.1/private-NO-LOG','body':{'source':'notification_body','byteLength':len(payload),'sha256':digest},
            'headers':{'content-type':'application/json','user-agent':'Narriflow-Callbacks/1','webhook-id':event_id,
                'webhook-timestamp':str(int(time.time())),'webhook-signature':'v1,'+'a'*43+'='}} if notification else {
            'kind':'font','expected':{'contentType':'font/ttf','byteLength':len(payload),'sha256':digest}}
        if mode=='notification_changed_binding':command['body']['sha256']='f'*64
        function_name='outbound_delivery' if notification else 'asset_validation'
        roles=[('outbound_receipt','application/json',65536)] if notification else [('validated_font','font/ttf',len(payload)),('probe','application/json',65536)]
        for role,mime,limit in roles:
            outputs.append({'artifactId':str(uuid4()),'role':role,'contentType':mime,'contentTypes':[mime], 'maxBytes':limit,'bindingHash':'a'*64})
        class Source(BaseHTTPRequestHandler):
            def log_message(self,*args):pass
            def do_GET(self):
                state['get_after_start']=state['started'];state['if_match']=self.headers.get('If-Match')
                self.send_response(200)
                if mode=='oversized_headers':self.send_header('X-Padding','a'*70000)
                self.send_header('ETag','"changed"' if mode=='changed_source' else '"font"');self.send_header('Content-Length',str(len(payload)));self.end_headers();self.wfile.write(payload)
        with tempfile.TemporaryDirectory() as directory:
            path=Path(directory);cert,key=path/'cert.pem',path/'key.pem'
            subprocess.run(['openssl','req','-x509','-newkey','rsa:2048','-nodes','-keyout',str(key),'-out',str(cert),'-days','1',
                '-subj','/CN=127.0.0.1','-addext','subjectAltName=IP:127.0.0.1'],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=10)
            server=ThreadingHTTPServer(('127.0.0.1',0),Source);context=ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER);context.load_cert_chain(cert,key)
            server.socket=context.wrap_socket(server.socket,server_side=True);thread=threading.Thread(target=server.serve_forever,daemon=True);thread.start()
            previous=os.environ.get('CURL_CA_BUNDLE');os.environ['CURL_CA_BUNDLE']=str(cert)
            command_value=command
            def transport(origin,target,body,headers,timeout):
                verify_execution_request(signature=json.loads(headers['X-Execution-Signature']),key_ring={'fixture':b'k'*32},audience='executor-control',method='POST',target=target,body=body,now_seconds=int(time.time()))
                command,now=json.loads(body),time.time();calls.append(command);action=command['action']
                if action=='acquire':result={'disposition':'acquired','fence':{k:command[k] for k in ['reference','attemptToken','owner']},'serverTime':instant(now),'leaseExpiresAt':instant(now+120),'operationDeadlineAt':instant(now+600)}
                elif action=='work-package':result={'disposition':'work_package','functionName':function_name,'inputHash':'a'*64,
                    'input':{'kind':'inline','command':command_value},
                    'sources':[{'name':'notification_body' if notification else 'asset_source','storageKey':'frozen/font','etag':'"font"','byteLength':len(payload),'sha256':digest,
                        'url':f'https://127.0.0.1:{server.server_port}/font','headers':{'If-Match':'"font"'},'expiresAt':instant(now+90)}], 'outputs':outputs}
                elif action=='process-start':
                    state['started']=True
                    if mode=='lost_start_ack':raise TimeoutError('private start acknowledgement')
                    result={'disposition':'started'}
                elif action=='upload-initialize':result={'disposition':'upload_ready','artifactId':command['artifactId'],'uploadId':'private','byteLength':command['byteLength'],'partSizeBytes':16777216,'partCount':1}
                elif action=='upload-parts':result={'disposition':'upload_parts','artifactId':command['artifactId'],'grants':[{'partNumber':1,'url':f'https://r2.example/{command["artifactId"]}','headers':{},'expiresAt':instant(now+60)}]}
                elif action=='upload-complete':
                    output=next(v for v in outputs if v['artifactId']==command['artifactId']);result={'disposition':'upload_completed','artifactId':output['artifactId'],'object':{'key':f'execution/{output["artifactId"]}','etag':'"sealed"','byteLength':command['byteLength'],'sha256':command['sha256'],'contentType':output['contentType']}}
                elif action=='commit-artifact':
                    if command['artifact']['role'] in {'probe','outbound_receipt'}:state['completed']=True
                    if mode=='lost_commit_ack':raise TimeoutError('private commit acknowledgement')
                    result={'disposition':'committed','artifactId':command['artifact']['artifactId']}
                elif action=='fail':state['failed']=True;result={'disposition':'retry_due','dueAt':instant(now+1)}
                elif action=='read-disposition':
                    result={'disposition':'completed' if state.get('completed') else 'failed' if state.get('failed') else 'started'}
                    if result['disposition']=='failed':result['failureCode']='media_execution_failed'
                else:raise AssertionError(action)
                return ControlResponse(200,{'X-Execution-Server-Time':instant(now)},json.dumps(result).encode())
            class Storage:
                async def request(self,grant,method,body,headers,*args):
                    uploads[grant.url.rsplit('/',1)[-1]]=bytes(body)
                    return TransferResponse(200,{'ETag':hashlib.md5(body,usedforsecurity=False).hexdigest()},b'')
            client=ExecutionControlClient(origin='https://api.example',key_id='fixture',key=b'k'*32,transport=transport,retry_delay_seconds=0)
            try:
                invocation={'reference':{'dispatchId':str(uuid4()),'deploymentEpoch':1,'kind':'modal_execution','subject':{'kind':'outbound_delivery' if notification else 'native_validation','id':str(uuid4())},'generation':1,'inputHash':'a'*64},'attemptToken':str(uuid4())}
                async def operation(session,package,work):
                    if notification:await run_outbound_delivery(session,package,work,transport=Storage())
                    else:await run_asset_validation(session,package,work,transport=Storage())
                outcome=await invoke_native(invocation,function_name,client=client,operation=operation,max_operation_seconds=600)
                if mode=='lost_start_ack':
                    self.assertEqual(outcome,{'disposition':'unconfirmed'});self.assertNotIn('get_after_start',state);self.assertEqual(uploads,{})
                    self.assertNotIn('fail',[c['action'] for c in calls]);return
                if mode=='notification_changed_binding':
                    self.assertEqual(outcome,{'disposition':'failed'});self.assertNotIn('get_after_start',state);self.assertEqual(uploads,{})
                    self.assertNotIn('process-start',[c['action'] for c in calls]);return
                if mode in {'changed_source','oversized_headers'}:
                    self.assertEqual(outcome,{'disposition':'failed'});self.assertEqual(uploads,{})
                    self.assertNotIn('upload-initialize',[c['action'] for c in calls]);return
                if mode=='lost_commit_ack':
                    self.assertEqual(outcome,{'disposition':'unconfirmed'});self.assertEqual(set(uploads),{outputs[0]['artifactId']})
                    self.assertEqual(uploads[outputs[0]['artifactId']],payload)
                    self.assertEqual([c['action'] for c in calls].count('commit-artifact'),4)
                    self.assertNotIn('fail',[c['action'] for c in calls]);self.assertNotIn('upload-abort',[c['action'] for c in calls]);return
                self.assertEqual(outcome,{'disposition':'completed'})
                self.assertTrue(state['get_after_start']);self.assertEqual(state['if_match'],'"font"')
                self.assertEqual([c['action'] for c in calls].count('process-start'),1)
                if notification:
                    receipt=json.loads(uploads[outputs[0]['artifactId']]);self.assertEqual(receipt['kind'],'signed_notification')
                    self.assertEqual(receipt['eventId'],event_id);self.assertEqual(receipt['workspaceId'],workspace_id)
                    self.assertEqual(receipt['bodySha256'],digest);self.assertEqual(receipt['errorCode'],'remote_url_unsafe')
                    self.assertNotIn('private-NO-LOG',json.dumps(receipt));self.assertEqual(len(uploads),1);return
                self.assertEqual(uploads[outputs[0]['artifactId']],payload)
                evidence=json.loads(uploads[outputs[1]['artifactId']]);self.assertEqual(evidence['kind'],'font');self.assertEqual(evidence['sha256'],digest)
                self.assertEqual([c['artifact']['role'] for c in calls if c['action']=='commit-artifact'],['validated_font','probe'])
            finally:
                if previous is None:os.environ.pop('CURL_CA_BUNDLE',None)
                else:os.environ['CURL_CA_BUNDLE']=previous
                server.shutdown();server.server_close();thread.join(2)

    @unittest.skipUnless(shutil.which('openssl') and shutil.which('curl') and shutil.which('bun'),'native tools required')
    async def test_actual_font_download_validation_and_two_commits_start_only_after_owned_process_ack(self):
        await self.asset_or_notification_operation()

    async def test_signed_notification_downloads_verified_body_then_records_only_a_bounded_receipt(self):
        await self.asset_or_notification_operation('notification')

    async def test_notification_body_assignment_mismatch_starts_no_process_or_upload(self):
        await self.asset_or_notification_operation('notification_changed_binding')

    async def test_changed_source_etag_never_creates_an_upload(self):
        await self.asset_or_notification_operation('changed_source')

    async def test_oversized_source_headers_are_rejected_before_upload(self):
        await self.asset_or_notification_operation('oversized_headers')

    async def test_lost_native_start_ack_delivers_no_source_grant_and_makes_no_second_mutation(self):
        await self.asset_or_notification_operation('lost_start_ack')

    async def test_lost_binary_commit_ack_preserves_object_and_stops_before_probe_upload(self):
        await self.asset_or_notification_operation('lost_commit_ack')

    async def test_rss_typed_child_receipt_is_uploaded_only_after_start_ack_and_with_a_sanitized_environment(self):
        calls=[];stored=[];state={'completed':False};artifact=str(uuid4())
        with tempfile.TemporaryDirectory() as directory:
            path=Path(directory);marker=path/'started';executable=path/'rss-child'
            # Decode gated stdin before checking the ACK, like the trusted CLI.
            executable.write_text('#!'+os.sys.executable+'\n'+
                'import json,os,sys\nfrom pathlib import Path\n'+
                'command=json.load(sys.stdin)\n'+
                f'assert Path({str(marker)!r}).read_text()=="acknowledged"\n'+
                'assert os.environ.get("DATABASE_URL") is None\n'+
                'assert not os.environ.get("HTTPS_PROXY")\n'+
                'body=json.dumps({"title":"Fixture","episodes":[],"etag":None,"lastModified":None,"finalUrl":command["input"]["url"],"notModified":False}).encode()\n'+
                'Path(command["outputPath"]).write_bytes(body);print(json.dumps({"byteLength":len(body)}))\n')
            executable.chmod(0o700)
            def control(origin,target,body,headers,timeout):
                command,now=json.loads(body),time.time();calls.append(command);action=command['action']
                if action=='acquire':result={'disposition':'acquired','fence':{key:command[key] for key in ['reference','attemptToken','owner']},'serverTime':instant(now),'leaseExpiresAt':instant(now+120),'operationDeadlineAt':instant(now+600)}
                elif action=='work-package':result={'disposition':'work_package','functionName':'outbound_delivery','inputHash':'a'*64,'input':{'kind':'inline','command':{'kind':'rss_feed','url':'https://feed.example/rss','etag':None,'lastModified':None}},'sources':[],'outputs':[{'artifactId':artifact,'role':'outbound_receipt','contentType':'application/json','contentTypes':['application/json'],'maxBytes':4194304,'bindingHash':'a'*64}]}
                elif action=='process-start':time.sleep(1);marker.write_text('acknowledged');result={'disposition':'started'}
                elif action=='upload-initialize':result={'disposition':'upload_ready','artifactId':artifact,'uploadId':'private','byteLength':command['byteLength'],'partSizeBytes':16777216,'partCount':1}
                elif action=='upload-parts':result={'disposition':'upload_parts','artifactId':artifact,'grants':[{'partNumber':1,'url':'https://r2.example/rss','headers':{},'expiresAt':instant(now+60)}]}
                elif action=='upload-complete':result={'disposition':'upload_completed','artifactId':artifact,'object':{'key':'execution/assigned','etag':'"sealed"','byteLength':command['byteLength'],'sha256':command['sha256'],'contentType':'application/json'}}
                elif action=='commit-artifact':state['completed']=True;result={'disposition':'committed','artifactId':artifact}
                elif action=='read-disposition':result={'disposition':'completed' if state['completed'] else 'started'}
                else:raise AssertionError(action)
                return ControlResponse(200,{'X-Execution-Server-Time':instant(now)},json.dumps(result).encode())
            class Storage:
                async def request(self,grant,method,body,headers,*args):
                    stored.append(bytes(body));return TransferResponse(200,{'ETag':hashlib.md5(body,usedforsecurity=False).hexdigest()},b'')
            client=ExecutionControlClient(origin='https://api.example',key_id='fixture',key=b'k'*32,transport=control,retry_delay_seconds=0)
            invocation={'reference':{'dispatchId':str(uuid4()),'deploymentEpoch':1,'kind':'modal_execution','subject':{'kind':'outbound_probe','id':str(uuid4())},'generation':1,'inputHash':'a'*64},'attemptToken':str(uuid4())}
            async def operation(session,package,work):
                await run_outbound_delivery(session,package,work,transport=Storage(),bun_executable=str(executable))
            previous=os.environ.get('DATABASE_URL');os.environ['DATABASE_URL']='synthetic-private-database'
            try:outcome=await invoke_native(invocation,'outbound_delivery',client=client,operation=operation,max_operation_seconds=600)
            finally:
                if previous is None:os.environ.pop('DATABASE_URL',None)
                else:os.environ['DATABASE_URL']=previous
            self.assertEqual(outcome,{'disposition':'completed'})
            self.assertEqual(len(stored),1);self.assertEqual(json.loads(stored[0])['title'],'Fixture')
            self.assertEqual([call['action'] for call in calls].count('process-start'),1)
            self.assertEqual(calls[-1]['action'],'read-disposition')



STUB_CLI=r"""
import hashlib,json,sys
from pathlib import Path
spec=json.loads(SPEC)
command=json.load(sys.stdin)
Path(command['outputPath']).parent.joinpath('stub-ran').write_text(json.dumps(command))
if spec.get('fail'):
    print(json.dumps({'level':'error','errorCode':spec['fail'],'retryable':False}),file=sys.stderr);sys.exit(1)
source=Path(command['sourcePath']).read_bytes()
output=bytes.fromhex(spec['output']) if 'output' in spec else source
Path(command['outputPath']).write_bytes(output)
evidence=dict(spec['evidence'],sha256=hashlib.sha256(output).hexdigest(),byteLength=len(output))
tile_path=command.get('thumbnailPath') or (str(Path(command['outputPath']).parent/'thumbnail.webp') if spec.get('stray_tile') else None)
if 'tile' in spec and tile_path:
    tile=bytes.fromhex(spec['tile']);Path(tile_path).write_bytes(tile)
    evidence['thumbnail']={'sha256':hashlib.sha256(tile).hexdigest(),'byteLength':len(tile),'width':48,'height':27}
print(json.dumps(evidence))
"""


class AssetValidationProtocolTests(unittest.IsolatedAsyncioTestCase):
    """The wrapper half of the validation protocol, with a stub CLI in place of the TypeScript executor."""

    async def run_job(self,command,payload,roles,spec,*,real_cli=False):
        calls=[];uploads={};state={}
        outputs=[{'artifactId':str(uuid4()),'role':role,'contentType':types[0],'contentTypes':types,'maxBytes':limit,'bindingHash':'a'*64} for role,types,limit in roles]
        digest=hashlib.sha256(payload).hexdigest()
        class Source(BaseHTTPRequestHandler):
            def log_message(self,*args):pass
            def do_GET(self):
                self.send_response(200);self.send_header('ETag','"asset"');self.send_header('Content-Length',str(len(payload)));self.end_headers();self.wfile.write(payload)
        with tempfile.TemporaryDirectory() as directory:
            path=Path(directory);cert,key=path/'cert.pem',path/'key.pem';stub=path/'stub-cli'
            stub.write_text('#!'+os.sys.executable+'\nSPEC='+repr(json.dumps(spec))+'\n'+STUB_CLI);stub.chmod(0o700)
            subprocess.run(['openssl','req','-x509','-newkey','rsa:2048','-nodes','-keyout',str(key),'-out',str(cert),'-days','1',
                '-subj','/CN=127.0.0.1','-addext','subjectAltName=IP:127.0.0.1'],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=10)
            server=ThreadingHTTPServer(('127.0.0.1',0),Source);context=ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER);context.load_cert_chain(cert,key)
            server.socket=context.wrap_socket(server.socket,server_side=True);thread=threading.Thread(target=server.serve_forever,daemon=True);thread.start()
            previous=os.environ.get('CURL_CA_BUNDLE');os.environ['CURL_CA_BUNDLE']=str(cert)
            def transport(origin,target,body,headers,timeout):
                request,now=json.loads(body),time.time();calls.append(request);action=request['action']
                if action=='acquire':result={'disposition':'acquired','fence':{k:request[k] for k in ['reference','attemptToken','owner']},'serverTime':instant(now),'leaseExpiresAt':instant(now+120),'operationDeadlineAt':instant(now+600)}
                elif action=='work-package':result={'disposition':'work_package','functionName':'asset_validation','inputHash':'a'*64,
                    'input':{'kind':'inline','command':command},
                    'sources':[{'name':'asset_source','storageKey':'frozen/asset','etag':'"asset"','byteLength':len(payload),'sha256':digest,
                        'url':f'https://127.0.0.1:{server.server_port}/asset','headers':{'If-Match':'"asset"'},'expiresAt':instant(now+90)}],'outputs':outputs}
                elif action=='process-start':result={'disposition':'started'}
                elif action=='upload-initialize':result={'disposition':'upload_ready','artifactId':request['artifactId'],'uploadId':'private','byteLength':request['byteLength'],'partSizeBytes':16777216,'partCount':1}
                elif action=='upload-parts':result={'disposition':'upload_parts','artifactId':request['artifactId'],'grants':[{'partNumber':1,'url':f'https://r2.example/{request["artifactId"]}','headers':{},'expiresAt':instant(now+60)}]}
                elif action=='upload-complete':
                    output=next(v for v in outputs if v['artifactId']==request['artifactId'])
                    result={'disposition':'upload_completed','artifactId':output['artifactId'],'object':{'key':f'execution/{output["artifactId"]}','etag':'"sealed"','byteLength':request['byteLength'],'sha256':request['sha256'],'contentType':request.get('contentType',output['contentType'])}}
                elif action=='commit-artifact':
                    if request['artifact']['role']=='probe':state['completed']=True
                    result={'disposition':'committed','artifactId':request['artifact']['artifactId']}
                elif action=='fail':state['failed']=request.get('failureCode') or request.get('code') or True;result={'disposition':'retry_due','dueAt':instant(now+1)}
                elif action=='read-disposition':
                    result={'disposition':'completed' if state.get('completed') else 'failed' if state.get('failed') else 'started'}
                    if result['disposition']=='failed':result['failureCode']='media_execution_failed'
                else:raise AssertionError(action)
                return ControlResponse(200,{'X-Execution-Server-Time':instant(now)},json.dumps(result).encode())
            class Storage:
                async def request(self,grant,method,body,headers,*args):
                    uploads[grant.url.rsplit('/',1)[-1]]=bytes(body)
                    return TransferResponse(200,{'ETag':hashlib.md5(body,usedforsecurity=False).hexdigest()},b'')
            client=ExecutionControlClient(origin='https://api.example',key_id='fixture',key=b'k'*32,transport=transport,retry_delay_seconds=0)
            seen={}
            try:
                invocation={'reference':{'dispatchId':str(uuid4()),'deploymentEpoch':1,'kind':'modal_execution','subject':{'kind':'native_validation','id':str(uuid4())},'generation':1,'inputHash':'a'*64},'attemptToken':str(uuid4())}
                async def operation(session,package,work):
                    try:await run_asset_validation(session,package,work,transport=Storage(),executable=None if real_cli else [str(stub)])
                    finally:
                        ran=Path(work).resolve()/'stub-ran'
                        if ran.exists():seen['command']=json.loads(ran.read_text())
                outcome=await invoke_native(invocation,'asset_validation',client=client,operation=operation,max_operation_seconds=600)
            finally:
                if previous is None:os.environ.pop('CURL_CA_BUNDLE',None)
                else:os.environ['CURL_CA_BUNDLE']=previous
                server.shutdown();server.server_close();thread.join(2)
        by_role={output['role']:uploads.get(output['artifactId']) for output in outputs}
        fail=next((c for c in calls if c['action']=='fail'),None)
        return {'outcome':outcome,'uploads':{role:value for role,value in by_role.items() if value is not None},'calls':calls,'cli':seen.get('command'),'fail':fail}

    AUDIO=b'ID3'+b'\x00'*61
    def audio(self,**expected):
        payload=self.AUDIO
        command={'kind':'audio','expected':{'contentType':'audio/mpeg','byteLength':len(payload),'sha256':hashlib.sha256(payload).hexdigest(),'storedContentTypes':['audio/mpeg'],**expected}}
        roles=[('validated_asset',['audio/mpeg','audio/wav'],len(payload)),('probe',['application/json'],65536)]
        return command,payload,roles

    def visual(self,content_type,stored,*,tile=True,binary_types=None):
        payload=b'<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"/>' if content_type=='image/svg+xml' else b'\x89PNG fixture'
        command={'kind':'visual','expected':{'contentType':content_type,'byteLength':len(payload),'sha256':hashlib.sha256(payload).hexdigest(),'storedContentTypes':stored}}
        roles=[('validated_asset',binary_types or ['image/png','image/jpeg','image/webp'],33554432),('probe',['application/json'],65536)]
        if tile:roles.append(('thumbnail',['image/webp'],262144))
        return command,payload,roles

    STILL={'kind':'visual','contentType':'image/png','mediaKind':'image','width':4,'height':4,'durationSec':None,'converted':False}

    def assert_failed(self,result,code,*,cli_ran):
        self.assertEqual(result['outcome'],{'disposition':'failed'})
        self.assertEqual(result['fail']['failureCode'],code)
        self.assertEqual(result['uploads'],{})
        self.assertEqual(result['cli'] is not None,cli_ran)

    @unittest.skipUnless(shutil.which('openssl') and shutil.which('curl'),'native tools required')
    async def test_audio_job_uploads_the_unchanged_binary_and_probe_only(self):
        command,payload,roles=self.audio()
        result=await self.run_job(command,payload,roles,{'evidence':{'kind':'audio','contentType':'audio/mpeg','durationSec':1.5}})
        self.assertEqual(result['outcome'],{'disposition':'completed'})
        self.assertEqual(set(result['uploads']),{'validated_asset','probe'});self.assertEqual(result['uploads']['validated_asset'],payload)
        self.assertNotIn('thumbnailPath',result['cli']);self.assertEqual(result['cli']['expected']['storedContentTypes'],['audio/mpeg'])
        self.assertEqual(json.loads(result['uploads']['probe'])['durationSec'],1.5)

    @unittest.skipUnless(shutil.which('openssl') and shutil.which('curl'),'native tools required')
    async def test_a_command_without_stored_types_or_with_a_type_the_output_refuses_never_runs_the_cli(self):
        command,payload,roles=self.audio()
        del command['expected']['storedContentTypes']
        self.assert_failed(await self.run_job(command,payload,roles,{'evidence':{}}),'native_command_invalid',cli_ran=False)
        for stored,code in [([],'native_command_invalid'),('audio/mpeg','native_command_invalid'),(['audio/mpeg','audio/mpeg'],'native_command_invalid'),
                (['audio/mp4'],'native_assignment_invalid')]:
            command,payload,roles=self.audio(storedContentTypes=stored)
            result=await self.run_job(command,payload,roles,{'evidence':{}})
            self.assert_failed(result,code,cli_ran=False);self.assertNotIn('process-start',[c['action'] for c in result['calls']])
        command,payload,roles=self.visual('image/svg+xml',['image/png'],binary_types=['image/svg+xml'])
        self.assert_failed(await self.run_job(command,payload,roles,{'evidence':{}}),'native_assignment_invalid',cli_ran=False)

    @unittest.skipUnless(shutil.which('openssl') and shutil.which('curl'),'native tools required')
    async def test_a_result_type_outside_the_stored_types_is_invalid(self):
        command,payload,roles=self.audio()
        result=await self.run_job(command,payload,roles,{'evidence':{'kind':'audio','contentType':'audio/wav','durationSec':1.5}})
        self.assert_failed(result,'native_result_invalid',cli_ran=True)
        command,payload,roles=self.visual('image/png',['image/png'])
        result=await self.run_job(command,payload,roles,{'evidence':dict(self.STILL,contentType='image/jpeg'),'tile':'52494646'})
        self.assert_failed(result,'native_result_invalid',cli_ran=True)

    @unittest.skipUnless(shutil.which('openssl') and shutil.which('curl'),'native tools required')
    async def test_unconverted_results_must_be_the_uploaded_bytes(self):
        command,payload,roles=self.visual('image/png',['image/png'])
        result=await self.run_job(command,payload,roles,{'evidence':self.STILL,'output':'00ff','tile':'52494646'})
        self.assert_failed(result,'native_result_invalid',cli_ran=True)
        result=await self.run_job(command,payload,roles,{'evidence':self.STILL,'tile':'52494646'})
        self.assertEqual(result['outcome'],{'disposition':'completed'})
        self.assertEqual(set(result['uploads']),{'validated_asset','thumbnail','probe'})
        self.assertEqual(result['uploads']['validated_asset'],payload);self.assertEqual(result['uploads']['thumbnail'],bytes.fromhex('52494646'))
        self.assertEqual([c['artifact']['role'] for c in result['calls'] if c['action']=='commit-artifact'],['validated_asset','thumbnail','probe'])

    @unittest.skipUnless(shutil.which('openssl') and shutil.which('curl'),'native tools required')
    async def test_a_converted_svg_may_store_a_png_of_its_own(self):
        command,payload,roles=self.visual('image/svg+xml',['image/png'])
        png='89504e47'+'00'*12
        result=await self.run_job(command,payload,roles,{'evidence':dict(self.STILL,converted=True),'output':png,'tile':'52494646'})
        self.assertEqual(result['outcome'],{'disposition':'completed'})
        self.assertEqual(result['uploads']['validated_asset'],bytes.fromhex(png))
        evidence=json.loads(result['uploads']['probe']);self.assertTrue(evidence['converted']);self.assertEqual(evidence['contentType'],'image/png')
        # Claiming a conversion while keeping the input type is still refused.
        command,payload,roles=self.visual('image/png',['image/png'])
        self.assert_failed(await self.run_job(command,payload,roles,{'evidence':dict(self.STILL,converted=True),'output':png,'tile':'52494646'}),'native_result_invalid',cli_ran=True)

    @unittest.skipUnless(shutil.which('openssl') and shutil.which('curl'),'native tools required')
    async def test_a_listed_thumbnail_must_be_written_and_an_unlisted_one_must_not(self):
        command,payload,roles=self.visual('image/png',['image/png'])
        result=await self.run_job(command,payload,roles,{'evidence':self.STILL})
        self.assert_failed(result,'native_result_invalid',cli_ran=True);self.assertTrue(result['cli']['thumbnailPath'].endswith('thumbnail.webp'))
        command,payload,roles=self.visual('image/png',['image/png'],tile=False)
        result=await self.run_job(command,payload,roles,{'evidence':self.STILL,'tile':'52494646','stray_tile':True})
        self.assert_failed(result,'native_result_invalid',cli_ran=True)
        command,payload,roles=self.audio()
        result=await self.run_job(command,payload,roles,{'evidence':{'kind':'audio','contentType':'audio/mpeg','durationSec':1.5},'tile':'52494646','stray_tile':True})
        self.assert_failed(result,'native_result_invalid',cli_ran=True)
        # A tile whose evidence does not match the written file is refused too.
        command,payload,roles=self.visual('image/png',['image/png'])
        result=await self.run_job(command,payload,roles,{'evidence':dict(self.STILL,thumbnail={'sha256':'0'*64,'byteLength':4,'width':48,'height':27})})
        self.assert_failed(result,'native_result_invalid',cli_ran=True)

    @unittest.skipUnless(shutil.which('openssl') and shutil.which('curl'),'native tools required')
    async def test_a_font_or_audio_package_may_not_list_a_thumbnail(self):
        command,payload,roles=self.audio()
        roles.append(('thumbnail',['image/webp'],262144))
        self.assert_failed(await self.run_job(command,payload,roles,{'evidence':{}}),'native_assignment_invalid',cli_ran=False)

    @unittest.skipUnless(shutil.which('openssl') and shutil.which('curl') and shutil.which('bun'),'native tools required')
    async def test_the_real_cli_stores_a_png_unchanged_and_writes_its_tile(self):
        import struct,zlib
        def chunk(kind,data):return struct.pack('>I',len(data))+kind+data+struct.pack('>I',zlib.crc32(kind+data))
        payload=b'\x89PNG\r\n\x1a\n'+chunk(b'IHDR',struct.pack('>IIBBBBB',8,4,8,2,0,0,0))+chunk(b'IDAT',zlib.compress(b''.join(b'\x00'+b'\x40\x80\xc0'*8 for _ in range(4))))+chunk(b'IEND',b'')
        command={'kind':'visual','expected':{'contentType':'image/png','byteLength':len(payload),'sha256':hashlib.sha256(payload).hexdigest(),'storedContentTypes':['image/png']}}
        roles=[('validated_asset',['image/png'],len(payload)),('probe',['application/json'],65536),('thumbnail',['image/webp'],262144)]
        result=await self.run_job(command,payload,roles,{},real_cli=True)
        self.assertEqual(result['outcome'],{'disposition':'completed'})
        self.assertEqual(result['uploads']['validated_asset'],payload);self.assertEqual(result['uploads']['thumbnail'][8:12],b'WEBP')
        evidence=json.loads(result['uploads']['probe'])
        self.assertEqual({key:evidence[key] for key in ['contentType','width','height','converted']},{'contentType':'image/png','width':8,'height':4,'converted':False})
        self.assertEqual(evidence['thumbnail']['sha256'],hashlib.sha256(result['uploads']['thumbnail']).hexdigest())

    @unittest.skipUnless(shutil.which('openssl') and shutil.which('curl'),'native tools required')
    async def test_audio_asset_codes_pass_the_stderr_whitelist(self):
        command,payload,roles=self.audio()
        result=await self.run_job(command,payload,roles,{'fail':'audio_asset_probe_failed'})
        self.assert_failed(result,'audio_asset_probe_failed',cli_ran=True)


if __name__=='__main__':unittest.main()
