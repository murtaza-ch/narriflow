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
from transfer_fakes import put_grant


def instant(seconds): return datetime.fromtimestamp(seconds,timezone.utc).isoformat().replace('+00:00','Z')


def tiny_mp4():
    """A one-second 32 x 24 H.264 MP4 made by the local FFmpeg."""
    with tempfile.TemporaryDirectory() as directory:
        path=Path(directory)/'source.mp4'
        subprocess.run(['ffmpeg','-hide_banner','-loglevel','error','-nostdin','-f','lavfi','-i','color=c=blue:s=32x24:r=24:d=1',
            '-c:v','libx264','-pix_fmt','yuv420p','-y',str(path)],check=True,timeout=30)
        return path.read_bytes()


class NativeOperationTests(unittest.IsolatedAsyncioTestCase):
    async def asset_or_notification_operation(self,mode='success'):
        notification=mode.startswith('notification')
        payload=b'' if notification else tiny_mp4();digest=hashlib.sha256(payload).hexdigest()
        state={'started':False};calls=[];uploads={};outputs=[]
        event_id,workspace_id=str(uuid4()),str(uuid4())
        if notification:
            payload=json.dumps({'id':event_id,'workspaceId':workspace_id}).encode();digest=hashlib.sha256(payload).hexdigest()
        command={'kind':'signed_notification','deliveryId':str(uuid4()),'eventId':event_id,'workspaceId':workspace_id,'inputHash':'d'*64,
            'url':'https://127.0.0.1/private-NO-LOG','body':{'source':'notification_body','byteLength':len(payload),'sha256':digest},
            'headers':{'content-type':'application/json','user-agent':'Narriflow-Callbacks/1','webhook-id':event_id,
                'webhook-timestamp':str(int(time.time())),'webhook-signature':'v1,'+'a'*43+'='}} if notification else {
            'kind':'thumbnail','expected':{'contentType':'video/mp4','byteLength':len(payload),'sha256':digest},'sourceTimeMs':500}
        if mode=='notification_changed_binding':command['body']['sha256']='f'*64
        function_name='outbound_delivery' if notification else 'asset_validation'
        roles=[('outbound_receipt','application/json',65536)] if notification else [('thumbnail','image/jpeg',20*1024**2),('probe','application/json',65536)]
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
                elif action=='upload-put':result=put_grant(command,key=f'execution/{command["artifactId"]}',url=f'https://r2.example/{command["artifactId"]}',expires_at=instant(now+60))
                elif action=='upload-initialize':result={'disposition':'upload_ready','artifactId':command['artifactId'],'uploadId':'private','byteLength':command['byteLength'],'partSizeBytes':16777216,'partCount':1,
                    'grants':[{'partNumber':1,'url':f'https://r2.example/{command["artifactId"]}','headers':{},'expiresAt':instant(now+60)}]}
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
                invocation={'reference':{'dispatchId':str(uuid4()),'deploymentEpoch':1,'kind':'modal_execution','subject':{'kind':'outbound_delivery' if notification else 'thumbnail_frame','id':str(uuid4())},'generation':1,'inputHash':'a'*64},'attemptToken':str(uuid4())}
                async def operation(session,package,work):
                    if notification:await run_outbound_delivery(session,package,work,transport=Storage())
                    else:await run_asset_validation(session,package,work,transport=Storage())
                outcome=await invoke_native(invocation,function_name,client=client,operation=operation,max_operation_seconds=600)
                if mode=='lost_start_ack':
                    # The start acknowledgement got no HTTP answer: a transport fault, so Modal retires the container.
                    self.assertEqual(outcome,{'disposition':'unconfirmed','transportFault':True});self.assertNotIn('get_after_start',state);self.assertEqual(uploads,{})
                    self.assertNotIn('fail',[c['action'] for c in calls]);return
                if mode=='notification_changed_binding':
                    self.assertEqual(outcome,{'disposition':'failed'});self.assertNotIn('get_after_start',state);self.assertEqual(uploads,{})
                    self.assertNotIn('process-start',[c['action'] for c in calls]);return
                if mode in {'changed_source','oversized_headers'}:
                    self.assertEqual(outcome,{'disposition':'failed'});self.assertEqual(uploads,{})
                    self.assertNotIn('upload-initialize',[c['action'] for c in calls]);return
                if mode=='lost_commit_ack':
                    # The commit acknowledgement got no HTTP answer: a transport fault.
                    self.assertEqual(outcome,{'disposition':'unconfirmed','transportFault':True});self.assertEqual(set(uploads),{outputs[0]['artifactId']})
                    self.assertEqual(uploads[outputs[0]['artifactId']][:2],b'\xff\xd8')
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
                frame=uploads[outputs[0]['artifactId']];self.assertEqual(frame[:2],b'\xff\xd8')
                evidence=json.loads(uploads[outputs[1]['artifactId']])
                self.assertEqual(evidence,{'kind':'thumbnail','sha256':hashlib.sha256(frame).hexdigest(),'byteLength':len(frame),
                    'contentType':'image/jpeg','mediaKind':'image','width':32,'height':24,'durationSec':None})
                self.assertEqual([c['artifact']['role'] for c in calls if c['action']=='commit-artifact'],['thumbnail','probe'])
            finally:
                if previous is None:os.environ.pop('CURL_CA_BUNDLE',None)
                else:os.environ['CURL_CA_BUNDLE']=previous
                server.shutdown();server.server_close();thread.join(2)

    @unittest.skipUnless(shutil.which('openssl') and shutil.which('curl') and shutil.which('bun') and shutil.which('ffmpeg'),'native tools required')
    async def test_actual_frame_download_extraction_and_two_commits_start_only_after_owned_process_ack(self):
        await self.asset_or_notification_operation()

    async def test_signed_notification_downloads_verified_body_then_records_only_a_bounded_receipt(self):
        await self.asset_or_notification_operation('notification')

    async def test_notification_body_assignment_mismatch_starts_no_process_or_upload(self):
        await self.asset_or_notification_operation('notification_changed_binding')

    @unittest.skipUnless(shutil.which('ffmpeg'),'ffmpeg required')
    async def test_changed_source_etag_never_creates_an_upload(self):
        await self.asset_or_notification_operation('changed_source')

    @unittest.skipUnless(shutil.which('ffmpeg'),'ffmpeg required')
    async def test_oversized_source_headers_are_rejected_before_upload(self):
        await self.asset_or_notification_operation('oversized_headers')

    @unittest.skipUnless(shutil.which('ffmpeg'),'ffmpeg required')
    async def test_lost_native_start_ack_delivers_no_source_grant_and_makes_no_second_mutation(self):
        await self.asset_or_notification_operation('lost_start_ack')

    @unittest.skipUnless(shutil.which('ffmpeg'),'ffmpeg required')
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
                elif action=='upload-put':result=put_grant(command,key='execution/assigned',url='https://r2.example/rss',expires_at=instant(now+60))
                elif action=='upload-initialize':result={'disposition':'upload_ready','artifactId':artifact,'uploadId':'private','byteLength':command['byteLength'],'partSizeBytes':16777216,'partCount':1,
                    'grants':[{'partNumber':1,'url':'https://r2.example/rss','headers':{},'expiresAt':instant(now+60)}]}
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
print(json.dumps(evidence))
"""


class AssetValidationProtocolTests(unittest.IsolatedAsyncioTestCase):
    """The wrapper half of the validation protocol, with a stub CLI in place of the TypeScript executor."""

    async def run_job(self,command,payload,roles,spec):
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
                elif action=='upload-put':result=put_grant(request,key=f'execution/{request["artifactId"]}',url=f'https://r2.example/{request["artifactId"]}',expires_at=instant(now+60))
                elif action=='upload-initialize':result={'disposition':'upload_ready','artifactId':request['artifactId'],'uploadId':'private','byteLength':request['byteLength'],'partSizeBytes':16777216,'partCount':1,
                    'grants':[{'partNumber':1,'url':f'https://r2.example/{request["artifactId"]}','headers':{},'expiresAt':instant(now+60)}]}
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
                invocation={'reference':{'dispatchId':str(uuid4()),'deploymentEpoch':1,'kind':'modal_execution','subject':{'kind':'thumbnail_frame','id':str(uuid4())},'generation':1,'inputHash':'a'*64},'attemptToken':str(uuid4())}
                async def operation(session,package,work):
                    try:await run_asset_validation(session,package,work,transport=Storage(),executable=[str(stub)])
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

    JPEG='ffd8ffe0'+'00'*12
    THUMB={'kind':'thumbnail','contentType':'image/jpeg','mediaKind':'image','width':32,'height':24,'durationSec':None}

    def thumbnail(self,*,command=None,roles=None):
        payload=b'\x00\x00\x00\x18ftypmp42 fixture'
        command=command or {'kind':'thumbnail','expected':{'contentType':'video/mp4','byteLength':len(payload),'sha256':hashlib.sha256(payload).hexdigest()},'sourceTimeMs':500}
        roles=roles or [('thumbnail',['image/jpeg'],20*1024**2),('probe',['application/json'],65536)]
        return command,payload,roles

    def assert_failed(self,result,code,*,cli_ran):
        self.assertEqual(result['outcome'],{'disposition':'failed'})
        self.assertEqual(result['fail']['failureCode'],code)
        self.assertEqual(result['uploads'],{})
        self.assertEqual(result['cli'] is not None,cli_ran)

    @unittest.skipUnless(shutil.which('openssl') and shutil.which('curl'),'native tools required')
    async def test_a_thumbnail_job_uploads_the_frame_then_its_probe(self):
        command,payload,roles=self.thumbnail()
        result=await self.run_job(command,payload,roles,{'evidence':self.THUMB,'output':self.JPEG})
        self.assertEqual(result['outcome'],{'disposition':'completed'})
        self.assertEqual(result['uploads']['thumbnail'],bytes.fromhex(self.JPEG))
        self.assertEqual(result['cli']['sourceTimeMs'],500);self.assertNotIn('thumbnailPath',result['cli'])
        self.assertEqual(json.loads(result['uploads']['probe'])['sha256'],hashlib.sha256(bytes.fromhex(self.JPEG)).hexdigest())
        self.assertEqual([c['artifact']['role'] for c in result['calls'] if c['action']=='commit-artifact'],['thumbnail','probe'])

    @unittest.skipUnless(shutil.which('openssl') and shutil.which('curl'),'native tools required')
    async def test_an_upload_kind_or_a_malformed_command_never_runs_the_cli(self):
        _,payload,_=self.thumbnail()
        expected={'contentType':'video/mp4','byteLength':len(payload),'sha256':hashlib.sha256(payload).hexdigest()}
        for command in [
            {'kind':'visual','expected':dict(expected,contentType='image/png')},
            {'kind':'font','expected':dict(expected,contentType='font/ttf')},
            {'kind':'audio','expected':dict(expected,contentType='audio/mpeg',storedContentTypes=['audio/mpeg'])},
            {'kind':'thumbnail','expected':expected},
            {'kind':'thumbnail','expected':dict(expected,contentType='video/quicktime'),'sourceTimeMs':0},
            {'kind':'thumbnail','expected':dict(expected,storedContentTypes=['image/jpeg']),'sourceTimeMs':0},
        ]:
            result=await self.run_job(*self.thumbnail(command=command),{'evidence':{}})
            self.assert_failed(result,'native_command_invalid',cli_ran=False);self.assertNotIn('process-start',[c['action'] for c in result['calls']])

    @unittest.skipUnless(shutil.which('openssl') and shutil.which('curl'),'native tools required')
    async def test_an_assignment_without_a_jpeg_frame_output_never_runs_the_cli(self):
        for roles in [[('thumbnail',['image/webp'],262144),('probe',['application/json'],65536)],
                [('thumbnail',['image/jpeg'],20*1024**2),('probe',['application/json'],65536),('validated_asset',['image/png'],1024)]]:
            result=await self.run_job(*self.thumbnail(roles=roles),{'evidence':{}})
            self.assert_failed(result,'native_assignment_invalid',cli_ran=False)

    @unittest.skipUnless(shutil.which('openssl') and shutil.which('curl'),'native tools required')
    async def test_evidence_must_describe_the_written_jpeg_exactly(self):
        command,payload,roles=self.thumbnail()
        for evidence in [dict(self.THUMB,contentType='image/png'),dict(self.THUMB,durationSec=1),dict(self.THUMB,converted=False),dict(self.THUMB,kind='visual')]:
            self.assert_failed(await self.run_job(command,payload,roles,{'evidence':evidence,'output':self.JPEG}),'native_result_invalid',cli_ran=True)

    @unittest.skipUnless(shutil.which('openssl') and shutil.which('curl'),'native tools required')
    async def test_only_visual_asset_and_asset_validation_codes_pass_the_stderr_whitelist(self):
        command,payload,roles=self.thumbnail()
        self.assert_failed(await self.run_job(command,payload,roles,{'fail':'visual_asset_probe_failed'}),'visual_asset_probe_failed',cli_ran=True)
        self.assert_failed(await self.run_job(command,payload,roles,{'fail':'audio_asset_probe_failed'}),'native_validation_failed',cli_ran=True)


if __name__=='__main__':unittest.main()
