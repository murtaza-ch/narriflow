"""Upload and commit only the outputs in this invocation's verified package."""
from __future__ import annotations

import asyncio
from dataclasses import dataclass
import json
import math
from pathlib import Path
from threading import Lock
from typing import Any, Callable, TypedDict

from .control import ExecutionControlError, ExecutorSession
from .fetch import FileSnapshot
from .multipart import (PART_ATTEMPTS, SINGLE_PUT_MAX_BYTES, CompletedObject, MultipartTransferError,
                        SignedHttpTransport, put_file, upload_file)
from .transfer import (WorkPackage, ScopedMultipartControl, ScopedSinglePut, SHA, MIME, _id, _integer,
                       _object, _text, opening_parts)


class ArtifactRoleFacts(TypedDict, total=False):
    sourceAudio: dict[str, Any]
    sourceVideo: dict[str, Any]
    renderVariant: dict[str, Any]
    editorPackage: dict[str, Any]


class ArtifactCommitUnconfirmed(ExecutionControlError):
    def __init__(self, artifact_id: str, completed_object: CompletedObject):
        super().__init__('artifact_commit_unconfirmed')
        self.artifact_id, self.completed_object = artifact_id, completed_object


@dataclass(frozen=True)
class PublishedArtifact:
    artifact_id: str
    role: str
    binding_hash: str
    content_type: str
    object: CompletedObject
    render_group: dict[str, Any] | None = None


PAUSE_RANGES_MAX_VALUE = 8_640_000  # 24 hours in centiseconds
PAUSE_RANGES_MAX_ENTRIES = 16_000


def valid_pause_ranges(value):
    """Pause Ranges as whole-centisecond [gap, length, ...] run lengths."""
    if (not isinstance(value, list) or len(value) % 2 or len(value) > PAUSE_RANGES_MAX_ENTRIES
            or any(type(item) is not int or not 0 <= item <= PAUSE_RANGES_MAX_VALUE for item in value)):
        raise ValueError()
    return value


def _facts(role, builder, completed):
    try:
        value = {} if builder is None else builder(completed)
        # Allow only bounded role metadata. The API validates complete domain
        # schemas and compares the frozen input before its domain transaction.
        wire = json.dumps(value, separators=(',', ':'), allow_nan=False, ensure_ascii=False).encode()
        if len(wire) > 60*1024:
            raise ValueError()
        value = json.loads(wire)
        field = {'source_audio':'sourceAudio', 'source_video':'sourceVideo', 'render_variant':'renderVariant', 'editor_package':'editorPackage'}.get(role)
        _object(value, set(), ({field} if field else set()) | ({'pauseRanges'} if role == 'source_audio' else set()))
        if role in {'source_audio','source_video'} and field not in value:
            raise ValueError()
        if 'pauseRanges' in value:
            valid_pause_ranges(value['pauseRanges'])
        if field == 'sourceAudio':
            facts = _object(value[field], {'sourceAudioId','projectId','sourceRevision','mediaIdentity','audioTrack','object',
                'durationSeconds','wholeSource','audioStartTimeSec','probeVersion','toolchainFingerprint'})
            _id(facts['sourceAudioId'])
            if facts['object'] != {'key':completed.key,'etag':completed.etag,'byteLength':completed.byte_length,'sha256':completed.sha256}:
                raise ValueError()
        elif field == 'sourceVideo':
            facts = _object(value[field], {'projectId','sourceRevision','mediaIdentity','audioTrack','probe','wholeSource',
                'audioStartTimeSec','videoStartTimeSec','probeVersion','toolchainFingerprint'})
            if not isinstance(facts['probe'],dict) or not isinstance(facts['probe'].get('facts'),dict):
                raise ValueError()
        elif field in {'renderVariant','editorPackage'} and field in value:
            facts = _object(value[field], {'renderId','durationSec'}, {'captionDiagnostics'})
            _id(facts['renderId'])
            if type(facts['durationSec']) not in {int,float} or not math.isfinite(facts['durationSec']) or facts['durationSec'] <= 0:
                raise ValueError()
        if field in {'sourceAudio','sourceVideo'}:
            _id(facts['projectId'])
            _integer(facts['sourceRevision'],2**53-1)
            if facts['wholeSource'] is not True:
                raise ValueError()
            _text(facts['probeVersion'],160,r'[A-Za-z0-9][A-Za-z0-9._:-]*')
            _text(facts['toolchainFingerprint'],64,SHA)
        return value
    except Exception:
        raise ExecutionControlError('execution_artifact_facts_invalid') from None


class AssignedArtifacts:
    def __init__(self, session: ExecutorSession, package: WorkPackage):
        if not isinstance(package,WorkPackage):
            raise ExecutionControlError('execution_work_package_mismatch')
        package.assert_session(session)
        self._session = session
        self._outputs = {value['artifactId']:value for value in package.outputs}
        self._in_flight, self._completed = set(), set()
        self._uploaded, self._commit_attempted = {}, set()
        self._lock = Lock()

    async def upload(self, artifact_id: str, path: Path, *, content_type: str, byte_length: int, sha256: str,
                     facts_builder: Callable[[CompletedObject], ArtifactRoleFacts] | None = None, transport=None) -> PublishedArtifact:
        await self.upload_only(artifact_id,path,content_type=content_type,byte_length=byte_length,sha256=sha256,
            facts_builder=facts_builder,transport=transport)
        return await self.commit_uploaded(artifact_id,facts_builder=facts_builder)

    async def upload_only(self, artifact_id: str, path: Path, *, content_type: str, byte_length: int, sha256: str,
                          facts_builder: Callable[[CompletedObject], ArtifactRoleFacts] | None = None, transport=None,
                          part_attempts: int = PART_ATTEMPTS) -> CompletedObject:
        """Complete immutable assigned bytes without claiming domain publication."""
        self._session.assert_live()
        assigned = self._outputs.get(artifact_id)
        try:
            if assigned is None or content_type not in assigned['contentTypes']:
                raise ValueError()
            _text(content_type,128,MIME)
            _integer(byte_length,assigned['maxBytes'])
            _text(sha256,64,SHA)
            if (assigned.get('sourceByteLength',byte_length) != byte_length or path.is_symlink()
                    or FileSnapshot.read(path).size != byte_length
                    or assigned['role'] in {'source_audio','source_video'} and facts_builder is None):
                raise ValueError()
        except (ValueError,TypeError,OSError,ExecutionControlError):
            raise ExecutionControlError('execution_artifact_invalid') from None
        with self._lock:
            if artifact_id in self._in_flight or artifact_id in self._completed:
                raise ExecutionControlError('execution_artifact_already_claimed')
            self._in_flight.add(artifact_id)
        try:
            storage = transport if transport is not None else SignedHttpTransport()
            if byte_length <= SINGLE_PUT_MAX_BYTES:
                control = ScopedSinglePut(self._session, artifact_id=artifact_id, byte_length=byte_length,
                    content_type=content_type, sha256=sha256)
                upload = put_file(path, byte_length, control=control, transport=storage, assert_owned=self._session.assert_live,
                    cancel_event=self._session.cancel_event, expected_sha256=sha256, attempts=part_attempts)
            else:
                control = await ScopedMultipartControl.initialize(self._session, artifact_id=artifact_id,
                    byte_length=byte_length, content_type=content_type, parts=await asyncio.to_thread(opening_parts, path, byte_length))
                upload = upload_file(path, control.destination, control=control, transport=storage,
                    assert_owned=self._session.assert_live, cancel_event=self._session.cancel_event, expected_sha256=sha256,
                    part_attempts=part_attempts)
            try:
                completed = await upload
            except BaseException as error:
                # Storage that never answered any attempt of a part is a fault
                # of this container's network. Modal retires it after this input.
                if isinstance(error, MultipartTransferError) and error.network:
                    self._session.note_transport_fault()
                if control.completion_started:
                    raise ExecutionControlError('execution_completion_unconfirmed') from None
                raise
            with self._lock:
                self._completed.add(artifact_id)
                self._uploaded[artifact_id]=(completed,content_type)
            return completed
        finally:
            with self._lock:
                self._in_flight.discard(artifact_id)

    async def commit_uploaded(self,artifact_id:str,*,facts_builder:Callable[[CompletedObject],ArtifactRoleFacts]|None=None)->PublishedArtifact:
        """Publish a completed upload once its measured role facts are available."""
        self._session.assert_live()
        with self._lock:
            if artifact_id not in self._uploaded or artifact_id in self._commit_attempted:
                raise ExecutionControlError('execution_artifact_not_pending')
            self._commit_attempted.add(artifact_id)
            completed,content_type=self._uploaded[artifact_id]
        return await self._commit(self._outputs[artifact_id],completed,content_type,facts_builder)

    async def _commit(self,assigned,completed,content_type,facts_builder):
        artifact = {'artifactId':assigned['artifactId'],'role':assigned['role'],'bindingHash':assigned['bindingHash'],
            'contentType':content_type,'byteLength':completed.byte_length,'sha256':completed.sha256,'etag':completed.etag,
            **_facts(assigned['role'],facts_builder,completed)}
        # command() retains exact body, timestamp and delivery ID across its
        # finite retries. Never abort or delete a completed object, including
        # when the domain commit acknowledgement cannot be recovered.
        try:
            result = await asyncio.to_thread(self._session.command,'commit-artifact',artifact=artifact)
            acknowledgement=result.disposition
            if (acknowledgement.get('disposition')!='committed' or acknowledgement.get('artifactId')!=assigned['artifactId']
                    or set(acknowledgement)-{'disposition','artifactId','renderGroup'}
                    or 'renderGroup' in acknowledgement and assigned['role'] not in {'render_variant','editor_package','render_outcome'}):
                raise ExecutionControlError('execution_response_invalid')
        except ExecutionControlError:
            raise ArtifactCommitUnconfirmed(assigned['artifactId'],completed) from None
        return PublishedArtifact(assigned['artifactId'],assigned['role'],assigned['bindingHash'],content_type,completed,
            acknowledgement.get('renderGroup'))


    async def commit_completed(self,artifact_id:str,completed:CompletedObject,*,content_type:str,
                               facts_builder:Callable[[CompletedObject],ArtifactRoleFacts]|None=None)->PublishedArtifact:
        """Commit a server-completed conditional pin. It never creates a new upload."""
        self._session.assert_live();assigned=self._outputs.get(artifact_id)
        try:
            if assigned is None or not isinstance(completed,CompletedObject) or content_type not in assigned['contentTypes']:
                raise ValueError()
            _integer(completed.byte_length,assigned['maxBytes']);_text(completed.sha256,64,SHA)
            _text(completed.key,1024);_text(completed.etag,160,r'[\x21-\x7e]+')
            if assigned.get('sourceByteLength',completed.byte_length)!=completed.byte_length:
                raise ValueError()
        except (ValueError,TypeError,ExecutionControlError):
            raise ExecutionControlError('execution_artifact_invalid') from None
        with self._lock:
            if artifact_id in self._in_flight or artifact_id in self._completed:
                raise ExecutionControlError('execution_artifact_already_claimed')
            self._in_flight.add(artifact_id);self._completed.add(artifact_id)
        try:
            return await self._commit(assigned,completed,content_type,facts_builder)
        finally:
            with self._lock:self._in_flight.discard(artifact_id)
