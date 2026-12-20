"""An output of at most one part is one create-only PUT, and a 412 alone never proves success."""
from __future__ import annotations

import base64
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import tempfile
import time
import unittest
from uuid import uuid4

from narriflow_media.artifacts import AssignedArtifacts
from narriflow_media.control import ControlResponse, ExecutionControlClient, ExecutionControlError, ExecutorSession
from narriflow_media.multipart import PART_SIZE_BYTES, SINGLE_PUT_MAX_BYTES, MultipartTransferError, TransferResponse
from narriflow_media.transfer import load_work_package, validate_transfer_command
from transfer_fakes import put_grant

KEY = 'execution/server-assigned'


def instant(seconds):
    return datetime.fromtimestamp(seconds, timezone.utc).isoformat().replace('+00:00', 'Z')


class Storage:
    """R2 behind the grants. A single PUT is create-only; `script` replaces answers in order."""
    def __init__(self, script=()):
        self.script, self.requests, self.objects = list(script), [], {}

    async def request(self, grant, method, body, headers, *args):
        headers = {name.lower(): value for name, value in grant.headers.items()}
        self.requests.append((grant.url, headers))
        step = self.script.pop(0) if self.script else None
        if 'if-none-match' not in headers:
            return TransferResponse(200, {'ETag': hashlib.md5(body, usedforsecurity=False).hexdigest()}, b'')
        if step == 'stored_then_lost':
            # R2 stored the bytes, but the answer never reached the executor.
            self.objects[grant.url] = bytes(body)
            raise MultipartTransferError('multipart_transport_failed', network=True)
        if step == 'refuse':
            return TransferResponse(400, {}, b'')
        if step == 'other':
            self.objects[grant.url] = b'other bytes'
        if grant.url in self.objects:
            return TransferResponse(412, {}, b'')
        if base64.b64encode(hashlib.sha256(body).digest()).decode() != headers['x-amz-checksum-sha256']:
            return TransferResponse(400, {}, b'')
        self.objects[grant.url] = bytes(body)
        return TransferResponse(200, {'ETag': '"stored"'}, b'')


class SinglePutTests(unittest.IsolatedAsyncioTestCase):
    def session(self, output, storage, *, grant=put_grant):
        calls = []
        def transport(origin, target, body, headers, timeout):
            command, now = json.loads(body), time.time()
            calls.append(command)
            action = command['action']
            if action == 'acquire':
                result = {'disposition': 'acquired', 'fence': {key: command[key] for key in ['reference', 'attemptToken', 'owner']},
                          'serverTime': instant(now), 'leaseExpiresAt': instant(now + 120), 'operationDeadlineAt': instant(now + 2700)}
            elif action == 'work-package':
                result = {'disposition': 'work_package', 'functionName': 'thumbnail', 'inputHash': '0' * 64,
                          'input': {'kind': 'inline', 'command': {}}, 'sources': [], 'outputs': [output]}
            elif action == 'upload-put':
                result = grant(command, key=KEY, url='https://r2.example/put', expires_at=instant(now + 60))
            elif action == 'upload-complete':
                # The API's read-back: only R2's own copy of these exact bytes completes.
                stored = storage.objects.get('https://r2.example/put')
                if stored is None or hashlib.sha256(stored).hexdigest() != command['sha256'] or len(stored) != command['byteLength']:
                    return ControlResponse(409, {}, b'{"code":"storage_object_mismatch"}')
                result = {'disposition': 'upload_completed', 'artifactId': output['artifactId'], 'object': {'key': KEY, 'etag': '"stored"',
                          'byteLength': command['byteLength'], 'sha256': command['sha256'], 'contentType': output['contentType']}}
            elif action == 'upload-initialize':
                result = {'disposition': 'upload_ready', 'artifactId': output['artifactId'], 'uploadId': 'private', 'byteLength': command['byteLength'],
                          'partSizeBytes': PART_SIZE_BYTES, 'partCount': (command['byteLength'] + PART_SIZE_BYTES - 1) // PART_SIZE_BYTES,
                          'grants': [{'partNumber': part['partNumber'], 'url': f"https://r2.example/part/{part['partNumber']}", 'headers': {},
                                      'expiresAt': instant(now + 60)} for part in command.get('parts', [])]}
                if not result['grants']:
                    del result['grants']
            else:
                raise AssertionError(action)
            return ControlResponse(200, {'X-Execution-Server-Time': instant(now)}, json.dumps(result).encode())
        client = ExecutionControlClient(origin='https://api.example', key_id='dev', key=b'k' * 32, transport=transport, retry_delay_seconds=0)
        return ExecutorSession.acquire(client, reference={'dispatchId': 'fixture', 'inputHash': '0' * 64}, attempt_token='fixture'), calls

    async def upload(self, content, storage=None, **options):
        output = {'artifactId': str(uuid4()), 'role': 'thumbnail', 'bindingHash': '1' * 64, 'maxBytes': 32 * 1024 ** 2,
                  'contentType': 'image/png', 'contentTypes': ['image/png']}
        storage = storage or Storage()
        session, calls = self.session(output, storage, **options)
        with session, tempfile.TemporaryDirectory() as directory:
            artifacts = AssignedArtifacts(session, await load_work_package(session))
            path = Path(directory) / 'output.png'
            path.write_bytes(content)
            try:
                completed = await artifacts.upload_only(output['artifactId'], path, content_type='image/png', byte_length=len(content),
                                                        sha256=hashlib.sha256(content).hexdigest(), transport=storage)
            except BaseException as error:
                return error, [call['action'] for call in calls[2:]], storage
            return completed, [call['action'] for call in calls[2:]], storage

    async def test_exactly_one_part_is_one_create_only_put_and_one_byte_more_is_multipart(self):
        self.assertEqual(SINGLE_PUT_MAX_BYTES, PART_SIZE_BYTES)
        content = b'x' * SINGLE_PUT_MAX_BYTES
        completed, actions, storage = await self.upload(content)
        self.assertEqual(actions, ['upload-put'])
        self.assertEqual((completed.key, completed.etag, completed.byte_length, completed.sha256),
                         (KEY, '"stored"', len(content), hashlib.sha256(content).hexdigest()))
        url, headers = storage.requests[0]
        self.assertEqual(url, 'https://r2.example/put')
        self.assertEqual(headers['if-none-match'], '*')
        self.assertEqual(headers['content-length'], str(len(content)))
        self.assertEqual(headers['x-amz-checksum-sha256'], base64.b64encode(hashlib.sha256(content).digest()).decode())
        _, actions, storage = await self.upload(content + b'x')
        self.assertEqual(actions[0], 'upload-initialize')
        self.assertNotIn('upload-put', actions)
        self.assertEqual(len(storage.requests), 2)

    async def test_a_lost_put_answer_is_recovered_only_by_reading_back_the_stored_bytes(self):
        content = b'hello'
        completed, actions, storage = await self.upload(content, Storage(['stored_then_lost']))
        # The retry met 412: the API read back R2's object and found exactly these bytes.
        self.assertEqual(actions, ['upload-put', 'upload-put', 'upload-complete'])
        self.assertEqual([url for url, _ in storage.requests], ['https://r2.example/put'] * 2)
        self.assertEqual((completed.key, completed.byte_length, completed.sha256), (KEY, 5, hashlib.sha256(content).hexdigest()))

    async def test_a_412_over_other_bytes_fails_and_never_counts_as_uploaded(self):
        error, actions, _ = await self.upload(b'hello', Storage(['other']))
        self.assertIsInstance(error, ExecutionControlError)
        self.assertEqual(error.code, 'execution_completion_unconfirmed')
        self.assertEqual(actions, ['upload-put', 'upload-complete'])

    async def test_a_grant_that_could_overwrite_or_store_other_bytes_is_never_used(self):
        def without(name):
            def grant(command, **options):
                value = put_grant(command, **options)
                value['grant']['headers'] = {key: content for key, content in value['grant']['headers'].items() if key != name}
                return value
            return grant
        for name in ('If-None-Match', 'x-amz-checksum-sha256', 'Content-Length'):
            with self.subTest(name=name):
                error, actions, storage = await self.upload(b'hello', grant=without(name))
                self.assertIsInstance(error, MultipartTransferError)
                self.assertEqual(error.code, 'multipart_grant_invalid')
                self.assertEqual(storage.requests, [])

    async def test_a_refused_put_is_not_retried(self):
        # R2's 400 (BadDigest, say) is an answer about these bytes. A retry cannot change it.
        error, actions, storage = await self.upload(b'hello', Storage(['refuse']))
        self.assertIsInstance(error, MultipartTransferError)
        self.assertEqual((error.code, error.network), ('multipart_part_refused', False))
        self.assertEqual((actions, len(storage.requests)), (['upload-put'], 1))

    def test_a_single_put_command_is_bounded_by_one_part(self):
        fence = {'reference': {}, 'attemptToken': 'a', 'owner': 'b'}
        command = {'action': 'upload-put', 'fence': fence, 'artifactId': str(uuid4()), 'byteLength': SINGLE_PUT_MAX_BYTES,
                   'contentType': 'image/png', 'sha256': 'a' * 64}
        validate_transfer_command(command)
        with self.assertRaises(ExecutionControlError):
            validate_transfer_command({**command, 'byteLength': SINGLE_PUT_MAX_BYTES + 1})


if __name__ == '__main__':
    unittest.main()
