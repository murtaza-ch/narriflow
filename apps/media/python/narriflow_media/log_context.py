"""Correlation fields on every executor log line.

A Modal executor container and the laptop agent run one invocation at a time per
process. The binding is process-wide, so a plain thread the invocation starts
still finds it. It is also a context variable, which asyncio tasks and
`asyncio.to_thread` copy, so a storage request keeps its own invocation's IDs.

Work that can outlive its invocation captures `fields()` when it starts and
passes them to `line()` or runs under `use()`: the renewal thread, loopback
helper servers and their request handlers. Their late diagnostics then carry
the dispatch that started them, never the next one.

Only the dispatch, its subject and the function name are bound. The attempt
token is a credential and never appears here.
"""
from __future__ import annotations

from contextlib import contextmanager
from contextvars import ContextVar
import json
from threading import Lock
from typing import Any, Mapping

_lock = Lock()
_fields: dict[str, str] = {}
_current: ContextVar[Mapping[str, str] | None] = ContextVar('narriflow_log_fields', default=None)


@contextmanager
def bound(reference: Mapping[str, Any], function_name: str):
    """Bind one invocation's IDs for its duration."""
    subject = reference.get('subject') if isinstance(reference.get('subject'), dict) else {}
    values = {'dispatchId': reference.get('dispatchId'), 'subjectKind': subject.get('kind'),
              'subjectId': subject.get('id'), 'functionName': function_name}
    values = {key: value for key, value in values.items() if isinstance(value, str)}
    with _lock:
        _fields.clear()
        _fields.update(values)
    token = _current.set(values)
    try:
        yield
    finally:
        _current.reset(token)
        with _lock:
            if _fields == values:
                _fields.clear()


@contextmanager
def use(values: Mapping[str, str]):
    """Run helper work under the IDs it captured when it started."""
    token = _current.set(dict(values))
    try:
        yield
    finally:
        _current.reset(token)


def fields() -> dict[str, str]:
    current = _current.get()
    if current is not None:
        return dict(current)
    with _lock:
        return dict(_fields)


def line(record: Mapping[str, Any], values: Mapping[str, str] | None = None) -> str:
    """One JSON log line: the record, then the invocation's correlation fields."""
    return json.dumps({**record, **(fields() if values is None else values)})
