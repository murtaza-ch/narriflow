"""A small file's part grants arrive with its upload, and every other case still asks for its own."""
from __future__ import annotations

import base64
import hashlib
from pathlib import Path
import tempfile
from threading import Event
from types import SimpleNamespace
import unittest

from narriflow_media.control import ExecutionControlError
from narriflow_media.multipart import PART_SIZE_BYTES, TransferResponse, upload_file
from narriflow_media.transfer import OPENING_PARTS, ScopedMultipartControl, check_transfer_response, opening_parts

ARTIFACT = '11111111-1111-4111-8111-111111111111'


class Session:
    def __init__(self, *, expired=False):
        self.calls, self.expired = [], expired

    def transfer(self, action, **fields):
        self.calls.append((action, fields))
        grants = [{'partNumber': part['partNumber'], 'url': f"https://r2.fixture.invalid/{action}/{part['partNumber']}", 'headers': {}}
                  for part in fields.get('parts', [])]
        if action == 'upload-initialize':
            if self.expired and grants:
                raise ExecutionControlError('execution_grant_expired')
            size = fields['byteLength']
            return SimpleNamespace(disposition={'uploadId': 'private', 'byteLength': size, 'partSizeBytes': PART_SIZE_BYTES,
                'partCount': (size + PART_SIZE_BYTES - 1) // PART_SIZE_BYTES, **({'grants': grants} if grants else {})})
        if action == 'upload-parts':
            return SimpleNamespace(disposition={'grants': grants})
        return SimpleNamespace(disposition={'object': {'key': 'sealed', 'etag': '"sealed"', 'byteLength': fields['byteLength'],
            'sha256': fields['sha256'], 'contentType': 'video/mp4'}})

    @property
    def actions(self):
        return [action for action, _ in self.calls]


class Storage:
    def __init__(self, refuse_first=0):
        self.urls, self.refuse = [], refuse_first

    async def request(self, grant, _method, body, _headers, *_args):
        self.urls.append(grant.url)
        if len(self.urls) <= self.refuse:
            return TransferResponse(503, {}, b'')
        return TransferResponse(200, {'ETag': hashlib.md5(body, usedforsecurity=False).hexdigest()}, b'')


class OpeningPartsTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name) / 'output.mp4'

    async def upload(self, session, storage, size):
        with self.path.open('wb') as output:
            output.truncate(size)
        control = await ScopedMultipartControl.initialize(session, artifact_id=ARTIFACT, byte_length=size,
            content_type='video/mp4', parts=opening_parts(self.path, size))
        return await upload_file(self.path, control.destination, control=control, transport=storage,
            assert_owned=lambda: None, cancel_event=Event())

    async def test_a_small_file_uploads_every_part_without_asking_for_grants(self):
        session, storage = Session(), Storage()
        await self.upload(session, storage, PART_SIZE_BYTES + 5)
        self.assertEqual(session.actions, ['upload-initialize', 'upload-complete'])
        self.assertEqual(sorted(storage.urls), [f'https://r2.fixture.invalid/upload-initialize/{number}' for number in (1, 2)])

    async def test_a_refused_part_asks_for_a_fresh_grant(self):
        session, storage = Session(), Storage(refuse_first=1)
        await self.upload(session, storage, 5)
        self.assertEqual(session.actions, ['upload-initialize', 'upload-parts', 'upload-complete'])
        self.assertEqual(storage.urls, ['https://r2.fixture.invalid/upload-initialize/1', 'https://r2.fixture.invalid/upload-parts/1'])

    async def test_grants_that_arrive_too_late_leave_each_part_to_ask(self):
        session, storage = Session(expired=True), Storage()
        await self.upload(session, storage, 5)
        self.assertEqual(session.actions, ['upload-initialize', 'upload-initialize', 'upload-parts', 'upload-complete'])
        self.assertNotIn('parts', session.calls[1][1])

    async def test_a_changed_file_never_uses_a_grant_made_for_other_bytes(self):
        session = Session()
        self.path.write_bytes(b'hello')
        control = await ScopedMultipartControl.initialize(session, artifact_id=ARTIFACT, byte_length=5,
            content_type='video/mp4', parts=opening_parts(self.path, 5))
        changed = [base64.b64encode(hashed.digest()).decode() for hashed in (hashlib.sha256(b'other'), hashlib.md5(b'other', usedforsecurity=False))]
        self.assertIn('/upload-parts/', (await control.authorize_part(1, 5, *changed)).url)

    async def test_a_larger_shrunk_or_missing_file_sends_no_parts(self):
        with self.path.open('wb') as output:
            output.truncate(OPENING_PARTS * PART_SIZE_BYTES + 1)
        self.assertIsNone(opening_parts(self.path, OPENING_PARTS * PART_SIZE_BYTES + 1))
        self.assertEqual(len(opening_parts(self.path, OPENING_PARTS * PART_SIZE_BYTES)), OPENING_PARTS)
        self.path.write_bytes(b'hel')
        self.assertIsNone(opening_parts(self.path, 5))
        self.path.unlink()
        self.assertIsNone(opening_parts(self.path, 5))

    async def test_the_answer_must_carry_exactly_the_requested_grants(self):
        fence = {'reference': {}, 'attemptToken': 'a', 'owner': 'b'}
        command = {'action': 'upload-initialize', 'fence': fence, 'artifactId': ARTIFACT, 'byteLength': 5, 'contentType': 'video/mp4',
            'parts': [{'partNumber': 1, 'byteLength': 5, 'checksumSha256': 'x', 'checksumMd5': 'y'}]}
        answer = SimpleNamespace(disposition={'disposition': 'upload_ready', 'artifactId': ARTIFACT, 'uploadId': 'private', 'byteLength': 5,
            'partSizeBytes': PART_SIZE_BYTES, 'partCount': 1}, server_time=0)
        with self.assertRaises(ExecutionControlError):
            check_transfer_response(command, answer)


if __name__ == '__main__':
    unittest.main()
