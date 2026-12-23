from __future__ import annotations

import hashlib
import json
from pathlib import Path
import tempfile
import time
import unittest
from uuid import uuid4
from datetime import datetime,timezone

from narriflow_media.artifacts import AssignedArtifacts, ArtifactCommitUnconfirmed
from narriflow_media.control import ControlResponse, ExecutionControlClient, ExecutionControlError, ExecutorSession
from narriflow_media.multipart import TransferResponse,CompletedObject
from narriflow_media.transfer import load_work_package
from transfer_fakes import is_single_put, put_grant


def instant(seconds):
    return datetime.fromtimestamp(seconds,timezone.utc).isoformat().replace('+00:00','Z')


class AssignedArtifactTests(unittest.IsolatedAsyncioTestCase):
    def session(self, output, *, lost_commit=False,lost_complete=False,render_group=None):
        calls, stored, failures = [], [], []
        def transport(origin,target,body,headers,timeout):
            command,now=json.loads(body),time.time(); calls.append((target,command,body,dict(headers)))
            action=command['action']
            if action=='acquire':
                result={'disposition':'acquired','fence':{key:command[key] for key in ['reference','attemptToken','owner']},
                    'serverTime':instant(now),'leaseExpiresAt':instant(now+120),'operationDeadlineAt':instant(now+2700)}
            elif action=='work-package':
                result={'disposition':'work_package','functionName':'thumbnail','inputHash':'0'*64,
                    'input':{'kind':'inline','command':{'immutable':'input'}},'sources':[],'outputs':[output]}
            elif action=='upload-put':
                result=put_grant(command,expires_at=instant(now+60))
            elif action=='upload-initialize':
                result={'disposition':'upload_ready','artifactId':output['artifactId'],'uploadId':'private-upload',
                    'byteLength':command['byteLength'],'partSizeBytes':16777216,'partCount':(command['byteLength']+16777215)//16777216,
                    'grants':[{'partNumber':part['partNumber'],'url':'https://r2.example/private','headers':{},'expiresAt':instant(now+60)} for part in command['parts']]}
            elif action=='upload-parts':
                result={'disposition':'upload_parts','artifactId':output['artifactId'],'grants':[{'partNumber':1,
                    'url':'https://r2.example/private','headers':{},'expiresAt':instant(now+60)}]}
            elif action=='upload-complete':
                if lost_complete:raise TimeoutError('private completion acknowledgement lost')
                result={'disposition':'upload_completed','artifactId':output['artifactId'],'object':{
                    'key':'execution/server-assigned','etag':'"sealed"','byteLength':command['byteLength'],'sha256':command['sha256'],'contentType':output['contentType']}}
            elif action=='commit-artifact':
                failures.append(True)
                if lost_commit or len(failures)==1:
                    raise TimeoutError('commit succeeded, acknowledgement lost')
                result={'disposition':'committed','artifactId':output['artifactId']}
                if render_group is not None:result['renderGroup']=render_group
            else:
                self.fail('completed object was aborted or deleted')
            return ControlResponse(200,{'X-Execution-Server-Time':instant(now)},json.dumps(result).encode())
        class Storage:
            async def request(self,grant,method,body,headers,*args):
                stored.append(body)
                # A single PUT answers with the stored object's ETag; a part with its MD5.
                return TransferResponse(200,{'ETag':'"sealed"' if is_single_put(grant) else hashlib.md5(body,usedforsecurity=False).hexdigest()},b'')
        client=ExecutionControlClient(origin='https://api.example',key_id='dev',key=b'k'*32,transport=transport,retry_delay_seconds=0)
        return ExecutorSession.acquire(client,reference={'dispatchId':'fixture','inputHash':'0'*64},attempt_token='fixture'),calls,stored,Storage()

    async def test_only_an_assigned_output_is_uploaded_and_commit_retries_exactly_after_completion(self):
        output={'artifactId':str(uuid4()),'role':'thumbnail','bindingHash':'1'*64,'maxBytes':10,
            'contentType':'image/png','contentTypes':['image/png']}
        session,calls,stored,storage=self.session(output)
        with session,tempfile.TemporaryDirectory() as directory:
            package=await load_work_package(session)
            package.outputs[0]['artifactId']=str(uuid4())  # A caller cannot alter the verified assignment.
            artifacts=AssignedArtifacts(session,package)
            path=Path(directory)/'thumbnail.png'; path.write_bytes(b'hello')
            result=await artifacts.upload(output['artifactId'],path,content_type='image/png',byte_length=5,
                sha256=hashlib.sha256(b'hello').hexdigest(),transport=storage)
            self.assertEqual(result.artifact_id,output['artifactId'])
            self.assertEqual(result.object.key,'execution/server-assigned')
        self.assertEqual(stored,[b'hello'])
        commits=[call for call in calls if call[1]['action']=='commit-artifact']
        self.assertEqual(commits[0][2:],commits[1][2:])
        self.assertEqual(commits[0][1]['artifact'],{'artifactId':output['artifactId'],'role':'thumbnail','bindingHash':'1'*64,
            'contentType':'image/png','byteLength':5,'sha256':hashlib.sha256(b'hello').hexdigest(),'etag':'"sealed"'})

    async def test_a_pre_cancelled_assignment_never_opens_a_file_or_initializes_storage(self):
        output = {'artifactId': str(uuid4()), 'role': 'thumbnail', 'bindingHash': '1' * 64,
                  'maxBytes': 10, 'contentType': 'image/png', 'contentTypes': ['image/png']}
        session, calls, stored, storage = self.session(output)
        with session:
            artifacts = AssignedArtifacts(session, await load_work_package(session))
            before = len(calls)
            session.cancel_event.set()
            with self.assertRaisesRegex(ExecutionControlError, 'execution_authority_lost'):
                await artifacts.upload(output['artifactId'], Path('/file-is-never-opened.png'),
                    content_type='image/png', byte_length=5, sha256='a' * 64, transport=storage)
            self.assertEqual(len(calls), before)
            self.assertEqual(stored, [])

    async def test_uploaded_render_bytes_can_wait_for_measured_facts_before_the_real_domain_commit(self):
        for role,mime,field in [('render_variant','video/mp4','renderVariant'),('editor_package','application/zip','editorPackage')]:
            with self.subTest(role=role):
                output={'artifactId':str(uuid4()),'role':role,'bindingHash':'1'*64,'maxBytes':10,'contentType':mime,'contentTypes':[mime]}
                outcome={'status':'completed','requested':1,'succeeded':1,'failed':0,'superseded':0}
                session,calls,stored,storage=self.session(output,render_group=outcome)
                with session,tempfile.TemporaryDirectory() as directory:
                    artifacts=AssignedArtifacts(session,await load_work_package(session))
                    path=Path(directory)/'render';path.write_bytes(b'hello')
                    completed=await artifacts.upload_only(output['artifactId'],path,content_type=mime,byte_length=5,
                        sha256=hashlib.sha256(b'hello').hexdigest(),transport=storage)
                    self.assertEqual(completed.key,'execution/server-assigned')
                    self.assertNotIn('commit-artifact',[call[1]['action'] for call in calls])
                    render_id=str(uuid4())
                    result=await artifacts.commit_uploaded(output['artifactId'],facts_builder=lambda completed:{field:{'renderId':render_id,'durationSec':4.25}})
                    self.assertEqual(result.object,completed)
                    self.assertEqual(result.render_group,outcome)
                    self.assertEqual(calls[-1][1]['artifact'][field],{'renderId':render_id,'durationSec':4.25})
                    with self.assertRaises(ExecutionControlError):
                        await artifacts.commit_uploaded(output['artifactId'])
                self.assertEqual(stored,[b'hello'])

    async def test_final_render_ack_preserves_authoritative_prior_retry_counts(self):
        output={'artifactId':str(uuid4()),'role':'render_outcome','bindingHash':'1'*64,'maxBytes':10,
            'contentType':'application/json','contentTypes':['application/json']}
        outcome={'status':'partial','requested':3,'succeeded':2,'failed':1,'superseded':0}
        session,calls,stored,storage=self.session(output,render_group=outcome)
        with session,tempfile.TemporaryDirectory() as directory:
            artifacts=AssignedArtifacts(session,await load_work_package(session))
            path=Path(directory)/'outcome.json';path.write_bytes(b'hello')
            result=await artifacts.upload(output['artifactId'],path,content_type='application/json',byte_length=5,
                sha256=hashlib.sha256(b'hello').hexdigest(),transport=storage)
            self.assertEqual(result.render_group,outcome)
        self.assertEqual(stored,[b'hello'])
        commits=[call for call in calls if call[1]['action']=='commit-artifact']
        self.assertEqual(commits[0][2:],commits[1][2:])

    async def test_a_completed_pin_is_committed_without_reuploading_or_deleting_it(self):
        output={'artifactId':str(uuid4()),'role':'thumbnail','bindingHash':'1'*64,'maxBytes':10,
            'contentType':'image/png','contentTypes':['image/png'],'sourceByteLength':5,'sourceEtag':'"frozen"'}
        session,calls,stored,_storage=self.session(output)
        with session:
            artifacts=AssignedArtifacts(session,await load_work_package(session))
            result=await artifacts.commit_completed(output['artifactId'],CompletedObject('execution/server-assigned','"sealed"',5,hashlib.sha256(b'hello').hexdigest()),content_type='image/png')
            self.assertEqual(result.object.key,'execution/server-assigned')
        self.assertEqual(stored,[])
        self.assertEqual([call[1]['action'] for call in calls],['acquire','work-package','commit-artifact','commit-artifact'])
        self.assertEqual(calls[-1][2:],calls[-2][2:])

    async def test_unassigned_id_and_mime_or_size_overrides_are_refused_before_upload_initialization(self):
        output={'artifactId':str(uuid4()),'role':'thumbnail','bindingHash':'1'*64,'maxBytes':4,
            'contentType':'image/png','contentTypes':['image/png']}
        session,calls,stored,storage=self.session(output)
        with session,tempfile.TemporaryDirectory() as directory:
            artifacts=AssignedArtifacts(session,await load_work_package(session))
            path=Path(directory)/'file'; path.write_bytes(b'hello')
            for identity,mime,length in [(str(uuid4()),'image/png',5),(output['artifactId'],'image/jpeg',5),(output['artifactId'],'image/png',5)]:
                with self.assertRaises(ExecutionControlError):
                    await artifacts.upload(identity,path,content_type=mime,byte_length=length,sha256=hashlib.sha256(b'hello').hexdigest(),transport=storage)
        self.assertEqual([call[1]['action'] for call in calls],['acquire','work-package'])
        self.assertEqual(stored,[])

    async def test_lost_commit_ack_retains_the_completed_object_and_exposes_only_reconciliation_identity(self):
        output={'artifactId':str(uuid4()),'role':'thumbnail','bindingHash':'1'*64,'maxBytes':10,
            'contentType':'image/png','contentTypes':['image/png']}
        session,calls,stored,storage=self.session(output,lost_commit=True)
        with session,tempfile.TemporaryDirectory() as directory:
            artifacts=AssignedArtifacts(session,await load_work_package(session))
            path=Path(directory)/'file'; path.write_bytes(b'hello')
            with self.assertRaises(ArtifactCommitUnconfirmed) as uncertain:
                await artifacts.upload(output['artifactId'],path,content_type='image/png',byte_length=5,
                    sha256=hashlib.sha256(b'hello').hexdigest(),transport=storage)
            self.assertEqual(uncertain.exception.artifact_id,output['artifactId'])
            self.assertEqual(str(uncertain.exception),'artifact_commit_unconfirmed')
        self.assertEqual([call[1]['action'] for call in calls],['acquire','work-package','upload-put']+['commit-artifact']*4)
        commits=calls[-3:]
        self.assertTrue(all(call[2:]==commits[0][2:] for call in commits))

    async def test_unknown_multipart_completion_is_control_uncertainty_without_abort_or_second_mutation(self):
        output={'artifactId':str(uuid4()),'role':'thumbnail','bindingHash':'1'*64,'maxBytes':32*1024**2,'contentType':'image/png','contentTypes':['image/png']}
        session,calls,_stored,storage=self.session(output,lost_complete=True)
        # One byte over one part is multipart, the only upload the API completes.
        content=b'x'*(16*1024**2+1)
        with session,tempfile.TemporaryDirectory() as directory:
            artifacts=AssignedArtifacts(session,await load_work_package(session));path=Path(directory)/'file';path.write_bytes(content)
            with self.assertRaises(ExecutionControlError) as uncertainty:
                await artifacts.upload(output['artifactId'],path,content_type='image/png',byte_length=len(content),sha256=hashlib.sha256(content).hexdigest(),transport=storage)
            self.assertEqual(uncertainty.exception.code,'execution_completion_unconfirmed')
        self.assertEqual([call[1]['action'] for call in calls],['acquire','work-package','upload-initialize']+['upload-complete']*4)
        self.assertEqual(calls[-1][2:],calls[-2][2:])

    async def test_source_audio_facts_bind_the_full_source_to_the_completed_server_object(self):
        output={'artifactId':str(uuid4()),'role':'source_audio','bindingHash':'1'*64,'maxBytes':10,
            'contentType':'audio/wav','contentTypes':['audio/wav']}
        session,calls,stored,storage=self.session(output)
        source_audio_id,project_id=str(uuid4()),str(uuid4())
        def facts(completed):
            return {'sourceAudio':{'sourceAudioId':source_audio_id,'projectId':project_id,'sourceRevision':1,
                'mediaIdentity':{'provider':'youtube','mediaId':'_123456789-'},'audioTrack':{'id':'140','language':None,'codec':'pcm_s16le','sampleRate':16000,'channels':1},
                'object':{'key':completed.key,'etag':completed.etag,'byteLength':completed.byte_length,'sha256':completed.sha256},
                'durationSeconds':1.0,'wholeSource':True,'audioStartTimeSec':0.0,'probeVersion':'normalized-probe-v1','toolchainFingerprint':'2'*64}}
        with session,tempfile.TemporaryDirectory() as directory:
            artifacts=AssignedArtifacts(session,await load_work_package(session))
            path=Path(directory)/'source.wav';path.write_bytes(b'hello')
            result=await artifacts.upload(output['artifactId'],path,content_type='audio/wav',byte_length=5,
                sha256=hashlib.sha256(b'hello').hexdigest(),transport=storage,facts_builder=facts)
        artifact=calls[-1][1]['artifact']
        self.assertEqual(artifact['sourceAudio']['object'],{'key':result.object.key,'etag':'"sealed"','byteLength':5,'sha256':hashlib.sha256(b'hello').hexdigest()})
        self.assertEqual(artifact['sourceAudio']['sourceAudioId'],source_audio_id)
        self.assertEqual(artifact['bindingHash'],'1'*64)

    async def publish_source_audio_with(self, pause_ranges):
        output={'artifactId':str(uuid4()),'role':'source_audio','bindingHash':'1'*64,'maxBytes':10,
            'contentType':'audio/wav','contentTypes':['audio/wav']}
        session,calls,stored,storage=self.session(output)
        source_audio_id,project_id=str(uuid4()),str(uuid4())
        def facts(completed):
            value={'sourceAudio':{'sourceAudioId':source_audio_id,'projectId':project_id,'sourceRevision':1,
                'mediaIdentity':{'provider':'youtube','mediaId':'_123456789-'},'audioTrack':{'id':'140','language':None,'codec':'pcm_s16le','sampleRate':16000,'channels':1},
                'object':{'key':completed.key,'etag':completed.etag,'byteLength':completed.byte_length,'sha256':completed.sha256},
                'durationSeconds':1.0,'wholeSource':True,'audioStartTimeSec':0.0,'probeVersion':'normalized-probe-v1','toolchainFingerprint':'2'*64}}
            if pause_ranges is not None: value['pauseRanges']=pause_ranges
            return value
        with session,tempfile.TemporaryDirectory() as directory:
            artifacts=AssignedArtifacts(session,await load_work_package(session))
            path=Path(directory)/'source.wav';path.write_bytes(b'hello')
            await artifacts.upload(output['artifactId'],path,content_type='audio/wav',byte_length=5,
                sha256=hashlib.sha256(b'hello').hexdigest(),transport=storage,facts_builder=facts)
        return calls[-1][1]['artifact']

    async def test_source_audio_pause_ranges_ride_beside_the_binding(self):
        artifact=await self.publish_source_audio_with([20,100,5,40])
        self.assertEqual(artifact['pauseRanges'],[20,100,5,40])
        self.assertNotIn('pauseRanges',artifact['sourceAudio'])
        artifact=await self.publish_source_audio_with([])
        self.assertEqual(artifact['pauseRanges'],[])
        artifact=await self.publish_source_audio_with(None)
        self.assertNotIn('pauseRanges',artifact)

    async def test_malformed_pause_ranges_are_refused(self):
        for bad in ([150],[1,2,3],[-1,5],[1.5,2],[True,2],['1',2],{'a':1},'150',[8_640_001,1],[1]*16_002):
            with self.subTest(bad=bad),self.assertRaisesRegex(ExecutionControlError,'execution_artifact_facts_invalid'):
                await self.publish_source_audio_with(bad)

    async def test_pause_ranges_belong_to_source_audio_only(self):
        output={'artifactId':str(uuid4()),'role':'render_variant','bindingHash':'1'*64,'maxBytes':10,
            'contentType':'audio/wav','contentTypes':['audio/wav']}
        session,calls,stored,storage=self.session(output)
        facts=lambda completed:{'renderVariant':{'renderId':str(uuid4()),'durationSec':1.0},'pauseRanges':[150,200]}
        with session,tempfile.TemporaryDirectory() as directory:
            artifacts=AssignedArtifacts(session,await load_work_package(session))
            path=Path(directory)/'source.wav';path.write_bytes(b'hello')
            with self.assertRaisesRegex(ExecutionControlError,'execution_artifact_facts_invalid'):
                await artifacts.upload(output['artifactId'],path,content_type='audio/wav',byte_length=5,
                    sha256=hashlib.sha256(b'hello').hexdigest(),transport=storage,facts_builder=facts)


if __name__=='__main__':
    unittest.main()
