"""Correlation fields on every executor log line.

A Modal executor container and the laptop agent run one invocation at a time per
process, so one process-wide binding reaches every thread the invocation starts:
renewal, loopback servers and storage transfers. A thread-local or context
variable would miss those threads.

Only the dispatch, its subject and the function name are bound. The attempt
token is a credential and never appears here.
"""
from __future__ import annotations

import json
from threading import Lock
from typing import Any, Mapping

_lock = Lock()
_fields: dict[str, str] = {}


def bind(reference: Mapping[str, Any], function_name: str) -> None:
    subject = reference.get('subject') if isinstance(reference.get('subject'), dict) else {}
    values = {'dispatchId': reference.get('dispatchId'), 'subjectKind': subject.get('kind'),
              'subjectId': subject.get('id'), 'functionName': function_name}
    with _lock:
        _fields.clear()
        _fields.update({key: value for key, value in values.items() if isinstance(value, str)})


def clear() -> None:
    with _lock:
        _fields.clear()


def fields() -> dict[str, str]:
    with _lock:
        return dict(_fields)


def line(record: Mapping[str, Any]) -> str:
    """One JSON log line: the record, then the invocation's correlation fields."""
    return json.dumps({**record, **fields()})
