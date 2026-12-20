"""Fake API answers to the single-PUT transfer commands, shaped like the real grant."""
from __future__ import annotations

import base64


def put_headers(command):
    """The headers a real `upload-put` grant signs: exact length, type and SHA-256, and create-only."""
    return {'Content-Length': str(command['byteLength']), 'Content-Type': command['contentType'], 'If-None-Match': '*',
            'x-amz-checksum-sha256': base64.b64encode(bytes.fromhex(command['sha256'])).decode('ascii')}


def put_grant(command, *, key='execution/server-assigned', url='https://r2.example/put', expires_at=None):
    grant = {'url': url, 'headers': put_headers(command)}
    if expires_at is not None:
        grant['expiresAt'] = expires_at
    return {'disposition': 'upload_put', 'artifactId': command['artifactId'], 'key': key,
            'byteLength': command['byteLength'], 'sha256': command['sha256'], 'grant': grant}


def is_single_put(grant):
    """Whether a fake storage request carries a single-PUT grant rather than a part grant."""
    return any(name.lower() == 'if-none-match' for name in grant.headers)
