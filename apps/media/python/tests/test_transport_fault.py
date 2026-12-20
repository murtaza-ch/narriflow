"""Only a failure with no HTTP answer marks the container for retirement.

These run the real session, multipart adapter and part retry loop. Refusals,
expired grants, a busy API and bad bodies are answers: the container reached
its peers, so it stays warm.
"""
from __future__ import annotations

import hashlib
import json
from pathlib import Path
import tempfile
import time
import unittest
from uuid import uuid4
from datetime import datetime, timezone

from narriflow_media.artifacts import AssignedArtifacts
from narriflow_media.control import ControlResponse, ExecutionControlClient, ExecutionControlError, ExecutorSession
from narriflow_media.multipart import MultipartTransferError, TransferResponse
from narriflow_media.transfer import load_work_package


def instant(seconds):
    return datetime.fromtimestamp(seconds, timezone.utc).isoformat().replace('+00:00', 'Z')


OUTPUT = {'artifactId': str(uuid4()), 'role': 'thumbnail', 'bindingHash': '1' * 64, 'maxBytes': 10,
          'contentType': 'image/png', 'contentTypes': ['image/png']}


class Storage:
    """Answers each PUT or GET from a script: a status, or a socket failure."""
    def __init__(self, script):
        self.script, self.requests = list(script), []

    async def request(self, grant, method, body, headers, *args):
        self.requests.append(method)
        step = self.script.pop(0) if self.script else 200
        if step == 'socket':
            raise MultipartTransferError('multipart_transport_failed', network=True)
        if isinstance(step, MultipartTransferError):
            raise step
        return TransferResponse(step, {'ETag': hashlib.md5(body or b'', usedforsecurity=False).hexdigest()}, b'')


class TransportFaultCauseTests(unittest.IsolatedAsyncioTestCase):
    def session(self, *, grants_expired=False, parts_busy_after=None, package_input=None):
        calls = []
        def transport(origin, target, body, headers, timeout):
            command, now = json.loads(body), time.time()
            action = command['action']
            calls.append(action)
            expires = instant(now - 1 if grants_expired else now + 60)
            if action == 'acquire':
                result = {'disposition': 'acquired', 'fence': {key: command[key] for key in ['reference', 'attemptToken', 'owner']},
                          'serverTime': instant(now), 'leaseExpiresAt': instant(now + 120), 'operationDeadlineAt': instant(now + 2700)}
            elif action == 'work-package':
                result = {'disposition': 'work_package', 'functionName': 'thumbnail', 'inputHash': '0' * 64,
                          'input': package_input or {'kind': 'inline', 'command': {'immutable': 'input'}},
                          'sources': [], 'outputs': [OUTPUT]}
                if package_input is not None:
                    result['input'] = {**package_input, 'expiresAt': instant(now + 60)}
            elif action == 'upload-initialize':
                result = {'disposition': 'upload_ready', 'artifactId': OUTPUT['artifactId'], 'uploadId': 'private-upload',
                          'byteLength': command['byteLength'], 'partSizeBytes': 16777216, 'partCount': 1}
                if 'parts' in command:
                    result['grants'] = [{'partNumber': part['partNumber'], 'url': 'https://r2.example/private', 'headers': {},
                                         'expiresAt': expires} for part in command['parts']]
            elif action == 'upload-parts':
                if parts_busy_after is not None and calls.count('upload-parts') > parts_busy_after:
                    return ControlResponse(503, {}, b'{}')
                result = {'disposition': 'upload_parts', 'artifactId': OUTPUT['artifactId'], 'grants': [
                    {'partNumber': 1, 'url': 'https://r2.example/private', 'headers': {}, 'expiresAt': expires}]}
            elif action == 'upload-abort':
                result = {'disposition': 'upload_aborted', 'artifactId': OUTPUT['artifactId']}
            else:
                raise AssertionError(action)
            return ControlResponse(200, {'X-Execution-Server-Time': instant(now)}, json.dumps(result).encode())
        client = ExecutionControlClient(origin='https://api.example', key_id='dev', key=b'k' * 32,
                                        transport=transport, retry_delay_seconds=0)
        session = ExecutorSession.acquire(client, reference={'dispatchId': 'fixture', 'inputHash': '0' * 64}, attempt_token='fixture')
        return session, calls

    async def upload(self, session, storage, *, part_attempts=6):
        with tempfile.TemporaryDirectory() as directory:
            artifacts = AssignedArtifacts(session, await load_work_package(session))
            path = Path(directory) / 'thumbnail.png'
            path.write_bytes(b'hello')
            return await artifacts.upload_only(OUTPUT['artifactId'], path, content_type='image/png', byte_length=5,
                sha256=hashlib.sha256(b'hello').hexdigest(), transport=storage, part_attempts=part_attempts)

    async def test_grants_that_arrive_already_expired_are_not_a_fault(self):
        session, calls = self.session(grants_expired=True)
        storage = Storage([])
        with session:
            with self.assertRaisesRegex(MultipartTransferError, 'multipart_transport_failed'):
                await self.upload(session, storage, part_attempts=3)
            self.assertFalse(session.transport_faulted)
        self.assertEqual(calls.count('upload-parts'), 3)
        self.assertEqual(storage.requests, [])

    async def test_refused_puts_then_a_busy_api_are_not_a_fault(self):
        # The opening grant and one more serve the two 403s; the API then answers 503 on every attempt.
        session, calls = self.session(parts_busy_after=1)
        storage = Storage([403, 403])
        with session:
            with self.assertRaisesRegex(MultipartTransferError, 'multipart_transport_failed'):
                await self.upload(session, storage, part_attempts=3)
            self.assertFalse(session.transport_faulted)
        self.assertEqual(storage.requests, ['PUT', 'PUT'])
        self.assertEqual(calls.count('upload-parts'), 1 + 4)

    async def test_storage_refusing_every_put_is_not_a_fault(self):
        for status in (403, 429, 503):
            with self.subTest(status=status):
                session, _ = self.session()
                storage = Storage([status] * 6)
                with session:
                    with self.assertRaisesRegex(MultipartTransferError, 'multipart_transport_failed'):
                        await self.upload(session, storage)
                    self.assertFalse(session.transport_faulted)
                self.assertEqual(len(storage.requests), 6)

    async def test_storage_that_never_answered_any_put_is_a_fault(self):
        session, _ = self.session()
        with session:
            with self.assertRaises(MultipartTransferError) as failed:
                await self.upload(session, Storage(['socket'] * 6))
            self.assertTrue(failed.exception.network)
            self.assertTrue(session.transport_faulted)
        # One HTTP answer among the attempts shows the network worked.
        session, _ = self.session()
        with session:
            with self.assertRaises(MultipartTransferError):
                await self.upload(session, Storage(['socket'] * 5 + [503]))
            self.assertFalse(session.transport_faulted)
        session, _ = self.session()
        with session:
            with self.assertRaises(MultipartTransferError):
                await self.upload(session, Storage([503] + ['socket'] * 5))
            self.assertFalse(session.transport_faulted)

    async def test_a_work_package_input_that_is_too_large_is_not_a_fault(self):
        raw = b'{"native":true}'
        package_input = {'kind': 'object', 'storageKey': 'assigned-input', 'etag': '"immutable"', 'byteLength': len(raw),
                         'sha256': hashlib.sha256(raw).hexdigest(), 'url': 'https://r2.example/secret', 'headers': {}}
        session, _ = self.session(package_input=package_input)
        with session:
            with self.assertRaisesRegex(ExecutionControlError, 'execution_input_unavailable'):
                await load_work_package(session, transport=Storage([MultipartTransferError('multipart_response_too_large')]))
            self.assertFalse(session.transport_faulted)
        session, _ = self.session(package_input=package_input)
        with session:
            with self.assertRaisesRegex(ExecutionControlError, 'execution_input_unavailable'):
                await load_work_package(session, transport=Storage(['socket'] * 3))
            self.assertTrue(session.transport_faulted)
        session, _ = self.session(package_input=package_input)
        with session:
            with self.assertRaisesRegex(ExecutionControlError, 'execution_input_unavailable'):
                await load_work_package(session, transport=Storage([503, 'socket', 'socket']))
            self.assertFalse(session.transport_faulted)


if __name__ == '__main__':
    unittest.main()
