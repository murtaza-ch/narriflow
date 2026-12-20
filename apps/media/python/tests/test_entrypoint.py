from __future__ import annotations

import asyncio
import json
from datetime import datetime, timezone
import os
from pathlib import Path
import sys
import time
import unittest
from uuid import uuid4

from narriflow_media.control import ControlResponse, ExecutionControlClient, ExecutionControlError
from narriflow_media.entrypoint import invoke_native
from narriflow_media.artifacts import ArtifactCommitUnconfirmed
from narriflow_media.multipart import CompletedObject
from narriflow_media.fetch import SourceFetchFailure
from narriflow_media.native_runtime import NativeOperationFailure
from narriflow_media.process import MediaProcessError, run_owned_process_async
from narriflow_media.multipart import MultipartTransferError
from narriflow_media import log_context
from narriflow_media.http_pool import ConnectionPool
from narriflow_media.multipart import SignedGrant, SignedHttpTransport
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import io
import threading
from unittest.mock import patch


def instant(seconds):
    return datetime.fromtimestamp(seconds, timezone.utc).isoformat().replace("+00:00", "Z")


def ids(invocation, function_name="asset_validation"):
    reference = invocation["reference"]
    return {"dispatchId": reference["dispatchId"], "subjectKind": reference["subject"]["kind"],
            "subjectId": reference["subject"]["id"], "functionName": function_name}


class NativeEntrypointTests(unittest.IsolatedAsyncioTestCase):
    def fixture(self, *, duplicate=False, package_function="asset_validation", unreachable=()):
        state, calls = {"completed": False}, []
        invocation = {"reference": {"dispatchId": str(uuid4()), "deploymentEpoch": 1, "kind": "modal_execution",
            "subject": {"kind": "thumbnail_frame", "id": str(uuid4())}, "generation": 1, "inputHash": "a"*64}, "attemptToken": str(uuid4())}
        def transport(origin, target, body, headers, timeout):
            command, now = json.loads(body), time.time()
            calls.append(command)
            action = command["action"]
            if action in unreachable:
                raise ConnectionResetError()
            if action == "fail" and state.get("busy"):
                return ControlResponse(503, {}, b"{}")
            if action == "acquire":
                result = {"disposition": "busy", "leaseExpiresAt": instant(now+120)} if duplicate else {
                    "disposition": "acquired", "fence": {key: command[key] for key in ["reference", "attemptToken", "owner"]},
                    "serverTime": instant(now), "leaseExpiresAt": instant(now+120), "operationDeadlineAt": instant(now+600)}
            elif action == "work-package":
                result = {"disposition": "work_package", "functionName": package_function, "inputHash": "a"*64,
                    "input": {"kind": "inline", "command": {"kind": "font"}}, "sources": [], "outputs": []}
            elif action == "process-start":
                result = {"disposition": "started"}
            elif action == "fail" and state.get("fence_lost"):
                return ControlResponse(409, {}, b"{}")
            elif action == "fail":
                state["failed"] = True
                result = {"disposition": "retry_due", "dueAt": instant(now+1)}
            elif action == "release":
                state["released"] = command["reason"]
                result = {"disposition": "released", "dueAt": None}
            elif action == "commit-artifact":
                result = {"disposition": "committed", "artifactId": command["artifact"]["artifactId"],
                          **({"renderGroup": state["renderGroup"]} if "renderGroup" in state else {})}
            elif action == "publication-command":
                result = {"disposition": "publication_recorded", "result": {"kind": "recorded"}}
            elif action == "renew":
                if "hold_renewal" in state:
                    # Keep this renewal on the wire until the disposition is read, or two seconds pass.
                    state["renewing"].set()
                    state["hold_renewal"].wait(2)
                result = {"disposition": state["renew"]} if "renew" in state else {"disposition": "renewed", "leaseExpiresAt": instant(now+120)}
            elif action == "read-disposition" and "hold_renewal" in state:
                state["hold_renewal"].set()
                result = {"disposition": "completed"}
            elif action == "read-disposition" and "read" in state:
                result = {"disposition": state["read"]}
            elif action == "read-disposition":
                result = {"disposition": "released", "dueAt": None} if "released" in state else {
                    "disposition": "completed" if state["completed"] else "failed" if state.get("failed") else "started"}
                if state.get("failed"): result["failureCode"] = "media_execution_failed"
            else:
                raise AssertionError("Unexpected native action")
            return ControlResponse(200, {"X-Execution-Server-Time": instant(now)}, json.dumps(result).encode())
        client = ExecutionControlClient(origin="https://api.example", key_id="fixture", key=b"k"*32,
                                        transport=transport, retry_delay_seconds=0)
        return invocation, client, state, calls

    async def test_duplicate_starts_no_process_and_reads_no_package(self):
        invocation, client, state, calls = self.fixture(duplicate=True)
        async def operation(*args): self.fail("Duplicate ran native work")
        self.assertEqual(await invoke_native(invocation, "asset_validation", client=client, operation=operation,
            max_operation_seconds=600), {"disposition": "not_acquired"})
        self.assertEqual([call["action"] for call in calls], ["acquire"])

    async def test_actual_process_is_acknowledged_before_input_and_completion_requires_ledger(self):
        invocation, client, state, calls = self.fixture()
        async def operation(session, package, work):
            self.assertEqual([call["action"] for call in calls], ["acquire", "work-package"])
            result = await run_owned_process_async([sys.executable, "-c", "import sys;assert sys.stdin.buffer.read()==b'assigned'"],
                input_bytes=b"assigned", timeout_seconds=5, env={key: os.environ[key] for key in ["PATH"] if key in os.environ},
                on_start=session.on_process_start, cancel_event=session.cancel_event)
            self.assertEqual(result.returncode, 0)
            self.assertEqual(calls[-1]["action"], "process-start")
            state["completed"] = True
        self.assertEqual(await invoke_native(invocation, "asset_validation", client=client, operation=operation,
            max_operation_seconds=600), {"disposition": "completed"})
        self.assertEqual(calls[-1]["action"], "read-disposition")

    async def test_a_lost_control_ack_cannot_become_a_second_mutation(self):
        invocation, client, state, calls = self.fixture(unreachable={"publication-command"})
        async def operation(session, *args):
            await asyncio.to_thread(session.command, "publication-command", stage="encode")
        with self.assertLogs("narriflow_media.entrypoint", level="WARNING") as logs:
            # No HTTP answer at all is a transport fault, so Modal retires this container.
            self.assertEqual(await invoke_native(invocation, "asset_validation", client=client, operation=operation,
                max_operation_seconds=600), {"disposition": "unconfirmed", "transportFault": True})
        record = json.loads(logs.records[0].getMessage())
        self.assertEqual(record, {"level": "warn", "message": "native_control_unconfirmed",
            "functionName": "asset_validation", "stage": "operation",
            "errorCode": "execution_transport_unavailable", "status": None, **ids(invocation)})
        self.assertNotIn(invocation["attemptToken"], logs.output[0])
        self.assertEqual([call["action"] for call in calls], ["acquire", "work-package"] + ["publication-command"] * 4 + ["read-disposition"])

    async def test_unexpected_failures_export_only_a_fixed_code(self):
        invocation, client, state, calls = self.fixture()
        async def operation(*args): raise RuntimeError("private signed grant and credential")
        with self.assertLogs("narriflow_media.entrypoint", level="WARNING") as logs:
            result = await invoke_native(invocation, "asset_validation", client=client, operation=operation, max_operation_seconds=600)
        self.assertEqual(result, {"disposition": "failed"})
        self.assertEqual(json.loads(logs.records[0].getMessage()), {"level": "warn", "message": "native_operation_failed",
            "functionName": "asset_validation", "stage": "operation", "errorType": "RuntimeError", **ids(invocation)})
        self.assertNotIn("private", logs.output[0])
        self.assertNotIn("private", json.dumps(calls))
        self.assertEqual(next(call for call in calls if call["action"] == "fail")["failureCode"], "media_execution_failed")

    async def test_lost_publication_ack_uses_committed_outcome_without_fail_or_release(self):
        invocation, client, state, calls = self.fixture()
        async def operation(*args):
            state["completed"] = True
            raise ArtifactCommitUnconfirmed(str(uuid4()), CompletedObject("assigned/retained", '"sealed"', 5, "a"*64))
        result = await invoke_native(invocation, "asset_validation", client=client, operation=operation, max_operation_seconds=600)
        self.assertEqual(result, {"disposition": "completed"})
        self.assertEqual([call["action"] for call in calls], ["acquire", "work-package", "read-disposition"])

    async def committed_then(self, outcome, *, after=None, raises=None):
        """Run an operation whose last commit reply carries `outcome`, and return the result and actions."""
        invocation, client, state, calls = self.fixture()
        if outcome is not None:
            state["renderGroup"] = outcome
        state["completed"] = True
        async def operation(session, *args):
            await asyncio.to_thread(session.command, "commit-artifact", artifact={"artifactId": str(uuid4())})
            if after is not None:
                await after(session)
            if raises is not None:
                raise raises
        result = await invoke_native(invocation, "asset_validation", client=client, operation=operation, max_operation_seconds=600)
        return result, [call["action"] for call in calls]

    async def test_each_confirmed_terminal_group_outcome_skips_the_trailing_read(self):
        group = {"requested": 2, "succeeded": 0, "failed": 0, "superseded": 0}
        for status, counts, disposition in [("completed", {"succeeded": 2}, "completed"), ("partial", {"succeeded": 1, "failed": 1}, "completed"),
                                            ("failed", {"failed": 2}, "failed"), ("superseded", {"superseded": 2}, "superseded")]:
            with self.subTest(status=status):
                result, actions = await self.committed_then({**group, **counts, "status": status})
                self.assertEqual(result, {"disposition": disposition})
                self.assertEqual(actions, ["acquire", "work-package", "commit-artifact"])

    async def test_a_queued_retry_no_outcome_or_an_unknown_status_still_reads(self):
        queued = {"status": "queued", "requested": 2, "succeeded": 1, "failed": 0, "superseded": 0}
        for outcome in [queued, None, {**queued, "status": "archived"}]:
            with self.subTest(outcome=outcome):
                result, actions = await self.committed_then(outcome)
                self.assertEqual(result, {"disposition": "completed"})
                self.assertEqual(actions, ["acquire", "work-package", "commit-artifact", "read-disposition"])

    async def test_a_terminal_outcome_followed_by_another_command_or_a_failure_still_reads(self):
        completed = {"status": "completed", "requested": 1, "succeeded": 1, "failed": 0, "superseded": 0}
        async def another(session):
            await asyncio.to_thread(session.command, "publication-command", stage="encode")
        result, actions = await self.committed_then(completed, after=another)
        self.assertEqual(actions[-2:], ["publication-command", "read-disposition"])
        with self.assertLogs("narriflow_media.entrypoint", level="WARNING"):
            result, actions = await self.committed_then(completed, raises=RuntimeError("after the commit"))
        self.assertEqual(actions[-1], "read-disposition")

    async def test_an_unanswered_commit_reads_instead_of_trusting_an_earlier_outcome(self):
        unreachable = set()
        invocation, client, state, calls = self.fixture(unreachable=unreachable)
        state["renderGroup"] = {"status": "completed", "requested": 2, "succeeded": 2, "failed": 0, "superseded": 0}
        async def operation(session, *args):
            await asyncio.to_thread(session.command, "commit-artifact", artifact={"artifactId": str(uuid4())})
            unreachable.add("commit-artifact")
            await asyncio.to_thread(session.command, "commit-artifact", artifact={"artifactId": str(uuid4())})
        with self.assertLogs("narriflow_media.entrypoint", level="WARNING"):
            await invoke_native(invocation, "asset_validation", client=client, operation=operation, max_operation_seconds=600)
        self.assertEqual(calls[-1]["action"], "read-disposition")

    async def test_a_renewal_refused_after_the_final_commit_reads_instead_of_trusting_it(self):
        invocation, client, state, calls = self.fixture()
        state["renderGroup"] = {"status": "completed", "requested": 1, "succeeded": 1, "failed": 0, "superseded": 0}
        async def operation(session, *args):
            session.on_process_start(os.getpid())
            await asyncio.to_thread(session.command, "commit-artifact", artifact={"artifactId": str(uuid4())})
            # The epoch moved on while the work wound down: the next renewal is answered `superseded`.
            state["renew"] = state["read"] = "superseded"
            await asyncio.to_thread(session.cancel_event.wait, 5)
        with patch("narriflow_media.control.RENEW_INTERVAL_SECONDS", 0.05), self.assertLogs("narriflow_media.control", level="WARNING"):
            result = await invoke_native(invocation, "asset_validation", client=client, operation=operation, max_operation_seconds=600)
        self.assertEqual(result, {"disposition": "superseded"})
        actions = [call["action"] for call in calls]
        self.assertEqual(actions[-2:], ["renew", "read-disposition"])

    async def test_a_renewal_still_on_the_wire_when_the_work_returns_means_the_disposition_is_read(self):
        invocation, client, state, calls = self.fixture()
        state["renderGroup"] = {"status": "completed", "requested": 1, "succeeded": 1, "failed": 0, "superseded": 0}
        state["hold_renewal"], state["renewing"] = threading.Event(), threading.Event()
        async def operation(session, *args):
            session.on_process_start(os.getpid())
            await asyncio.to_thread(session.command, "commit-artifact", artifact={"artifactId": str(uuid4())})
            # Return while a renewal sent after the commit has not been answered.
            self.assertTrue(await asyncio.to_thread(state["renewing"].wait, 5))
        with patch("narriflow_media.control.RENEW_INTERVAL_SECONDS", 0.05):
            result = await invoke_native(invocation, "asset_validation", client=client, operation=operation, max_operation_seconds=600)
        self.assertEqual(result, {"disposition": "completed"})
        actions = [call["action"] for call in calls]
        self.assertEqual(actions[actions.index("commit-artifact") + 1:], ["renew", "read-disposition"])

    async def test_a_commit_reply_that_lands_after_a_later_call_began_is_not_trusted(self):
        invocation, client, state, calls = self.fixture()
        state["renderGroup"] = {"status": "completed", "requested": 1, "succeeded": 1, "failed": 0, "superseded": 0}
        state["completed"] = True
        async def operation(session, *args):
            original = client.command
            def delayed(command, **kwargs):
                if command["action"] == "commit-artifact":
                    # Another authoritative command starts while this commit is still on the wire.
                    other = threading.Thread(target=session.command, args=("publication-command",), kwargs={"stage": "encode"})
                    other.start()
                    other.join(5)
                return original(command, **kwargs)
            with patch.object(client, "command", delayed):
                await asyncio.to_thread(session.command, "commit-artifact", artifact={"artifactId": str(uuid4())})
            self.assertIsNone(session.commit_outcome)
        result = await invoke_native(invocation, "asset_validation", client=client, operation=operation, max_operation_seconds=600)
        self.assertEqual(result, {"disposition": "completed"})
        self.assertEqual([call["action"] for call in calls][-3:], ["publication-command", "commit-artifact", "read-disposition"])

    async def test_malformed_invocations_are_rejected_before_any_control_request(self):
        invocation, client, state, calls = self.fixture()
        invocation["reference"]["kind"] = "operation_driver"
        with self.assertRaisesRegex(ExecutionControlError, "execution_invocation_invalid"):
            await invoke_native(invocation, "asset_validation", client=client, operation=lambda *args: None, max_operation_seconds=600)
        self.assertEqual(calls, [])

    async def test_provider_access_denial_keeps_its_typed_permanent_failure(self):
        invocation, client, state, calls = self.fixture()
        async def operation(*args): raise SourceFetchFailure("source_provider_access_denied", False)
        await invoke_native(invocation, "asset_validation", client=client, operation=operation, max_operation_seconds=600)
        failure = next(call for call in calls if call["action"] == "fail")
        self.assertEqual((failure["failureCode"],failure["retryable"]),("source_provider_access_denied",False))

    async def test_native_source_mismatch_keeps_its_typed_permanent_failure(self):
        invocation, client, state, calls = self.fixture()
        async def operation(*args): raise NativeOperationFailure("source_identity_mismatch", False)
        await invoke_native(invocation, "asset_validation", client=client, operation=operation, max_operation_seconds=600)
        failure = next(call for call in calls if call["action"] == "fail")
        self.assertEqual((failure["failureCode"], failure["retryable"]), ("source_identity_mismatch", False))

    async def test_permanent_failure_after_local_cancellation_keeps_its_code(self):
        invocation, client, state, calls = self.fixture()
        async def operation(session, package, work):
            # A render control handler cancels the session before its failure
            # surfaces, so the child is reaped and the code would otherwise die here.
            session.cancel_event.set()
            raise NativeOperationFailure("native_source_changed", False)
        result = await invoke_native(invocation, "asset_validation", client=client, operation=operation, max_operation_seconds=600)
        self.assertEqual(result, {"disposition": "failed"})
        failure = next(call for call in calls if call["action"] == "fail")
        self.assertEqual((failure["failureCode"], failure["retryable"]), ("native_source_changed", False))

    async def test_failure_after_a_real_process_is_stopped_reaches_the_api(self):
        invocation, client, state, calls = self.fixture()
        async def operation(session, package, work):
            def started(pid):
                session.on_process_start(pid)
                session.cancel_event.set()
            with self.assertRaisesRegex(MediaProcessError, "media_execution_cancelled"):
                await run_owned_process_async([sys.executable, "-c", "import time;time.sleep(30)"], timeout_seconds=5, kill_grace_seconds=.1,
                    env={key: os.environ[key] for key in ["PATH"] if key in os.environ}, on_start=started, cancel_event=session.cancel_event)
            raise NativeOperationFailure("render_command_invalid", False)
        await invoke_native(invocation, "asset_validation", client=client, operation=operation, max_operation_seconds=600)
        self.assertEqual(next(call for call in calls if call["action"] == "fail")["failureCode"], "render_command_invalid")

    async def test_a_report_the_api_refuses_stays_unconfirmed(self):
        invocation, client, state, calls = self.fixture()
        state["fence_lost"] = True
        async def operation(session, package, work):
            session.cancel_event.set()
            raise NativeOperationFailure("native_source_changed", False)
        result = await invoke_native(invocation, "asset_validation", client=client, operation=operation, max_operation_seconds=600)
        self.assertEqual(result, {"disposition": "unconfirmed"})
        self.assertNotIn("failed", state)

    async def test_shutdown_releases_the_attempt_instead_of_failing_it(self):
        for stopped in (asyncio.CancelledError(), KeyboardInterrupt(), SystemExit()):
            invocation, client, state, calls = self.fixture()
            async def operation(*args): raise stopped
            result = await invoke_native(invocation, "asset_validation", client=client, operation=operation, max_operation_seconds=600)
            self.assertEqual(result, {"disposition": "released"})
            self.assertEqual(state["released"], "shutdown")
            self.assertNotIn("fail", [call["action"] for call in calls])


class TransportFaultTests(unittest.IsolatedAsyncioTestCase):
    """Modal retires a container only when its invocation reports a transport fault."""
    fixture = NativeEntrypointTests.fixture

    async def test_an_ordinary_failure_reports_no_transport_fault(self):
        for error in (NativeOperationFailure("render_command_invalid", False), RuntimeError("bug"),
                      SourceFetchFailure("source_provider_access_denied", False)):
            with self.subTest(error=type(error).__name__):
                invocation, client, state, calls = self.fixture()
                async def operation(*args): raise error
                result = await invoke_native(invocation, "asset_validation", client=client, operation=operation, max_operation_seconds=600)
                self.assertEqual(result, {"disposition": "failed"})

    async def test_an_unreachable_api_reports_a_transport_fault(self):
        invocation, client, state, calls = self.fixture(unreachable={"fail", "read-disposition"})
        async def operation(*args): raise NativeOperationFailure("render_command_invalid", False)
        self.assertEqual(await invoke_native(invocation, "asset_validation", client=client, operation=operation,
            max_operation_seconds=600), {"disposition": "unconfirmed", "transportFault": True})

    async def test_an_unreachable_acquire_reports_a_transport_fault(self):
        invocation, client, state, calls = self.fixture(unreachable={"acquire"})
        async def operation(*args): self.fail("Unacquired work ran")
        with self.assertLogs("narriflow_media.entrypoint", level="WARNING"):
            self.assertEqual(await invoke_native(invocation, "asset_validation", client=client, operation=operation,
                max_operation_seconds=600), {"disposition": "unconfirmed", "transportFault": True})

    async def test_a_busy_api_is_not_a_transport_fault(self):
        # The API answered 503 on every attempt. It was reachable, only busy.
        invocation, client, state, calls = self.fixture()
        state["busy"] = True
        async def operation(*args): raise NativeOperationFailure("render_command_invalid", False)
        result = await invoke_native(invocation, "asset_validation", client=client, operation=operation, max_operation_seconds=600)
        self.assertEqual(result, {"disposition": "unconfirmed"})

    async def test_an_error_code_alone_never_retires_the_container(self):
        # Only the place that saw the failure knows whether anything answered.
        # These codes also cover refusals, expired grants and a busy API.
        for error in (MultipartTransferError("multipart_transport_failed"), ExecutionControlError("execution_source_unavailable"),
                      ExecutionControlError("execution_input_unavailable"), ExecutionControlError("execution_transport_unavailable")):
            with self.subTest(code=error.code):
                invocation, client, state, calls = self.fixture()
                async def operation(*args): raise error
                with self.assertLogs("narriflow_media.entrypoint", level="WARNING"):
                    result = await invoke_native(invocation, "asset_validation", client=client, operation=operation, max_operation_seconds=600)
                self.assertNotIn("transportFault", result)

    def renewing_fixture(self, renew_reply):
        """A completed invocation whose last renewal is still on the wire when it closes."""
        invocation = {"reference": {"dispatchId": str(uuid4()), "deploymentEpoch": 1, "kind": "modal_execution",
            "subject": {"kind": "thumbnail_frame", "id": str(uuid4())}, "generation": 1, "inputHash": "a"*64}, "attemptToken": str(uuid4())}
        renewing, held, renews = threading.Event(), [], []
        def transport(origin, target, body, headers, timeout):
            command, now = json.loads(body), time.time()
            action = command["action"]
            if action == "renew":
                renews.append(action)
                renewing.set()
                # Hold the renewal until close() has begun, after the final disposition read.
                held[0]._stop.wait(5)
                if renew_reply is None:
                    raise ConnectionResetError()
                result = {"disposition": renew_reply}
            elif action == "acquire":
                result = {"disposition": "acquired", "fence": {key: command[key] for key in ["reference", "attemptToken", "owner"]},
                    "serverTime": instant(now), "leaseExpiresAt": instant(now+120), "operationDeadlineAt": instant(now+600)}
            elif action == "work-package":
                result = {"disposition": "work_package", "functionName": "asset_validation", "inputHash": "a"*64,
                    "input": {"kind": "inline", "command": {"kind": "font"}}, "sources": [], "outputs": []}
            elif action == "process-start":
                result = {"disposition": "started"}
            elif action == "read-disposition":
                result = {"disposition": "completed"}
            else:
                raise AssertionError(action)
            return ControlResponse(200, {"X-Execution-Server-Time": instant(now)}, json.dumps(result).encode())
        client = ExecutionControlClient(origin="https://api.example", key_id="fixture", key=b"k"*32,
                                        transport=transport, retry_delay_seconds=0)
        async def operation(session, package, work):
            held.append(session)
            session.on_process_start(os.getpid())
            await asyncio.to_thread(renewing.wait, 5)
        return invocation, client, operation, renews

    async def test_a_renewal_that_fails_while_the_invocation_closes_still_retires_the_container(self):
        invocation, client, operation, renews = self.renewing_fixture(None)
        with patch("narriflow_media.control.RENEW_INTERVAL_SECONDS", 0.05):
            result = await invoke_native(invocation, "asset_validation", client=client, operation=operation, max_operation_seconds=600)
        self.assertEqual(renews, ["renew"] * 4)
        self.assertEqual(result, {"disposition": "completed", "transportFault": True})

    async def test_a_renewal_refused_after_the_work_stopped_is_logged_as_late(self):
        invocation, client, operation, renews = self.renewing_fixture("superseded")
        with patch("narriflow_media.control.RENEW_INTERVAL_SECONDS", 0.05), \
                self.assertLogs("narriflow_media.control", level="WARNING") as logs:
            result = await invoke_native(invocation, "asset_validation", client=client, operation=operation, max_operation_seconds=600)
            for _ in range(100):
                if logs.records: break
                await asyncio.sleep(.01)
        self.assertEqual(result, {"disposition": "completed"})
        records = [json.loads(record.getMessage()) for record in logs.records]
        self.assertEqual([(record["action"], record["stage"], record["replyDisposition"], record["late"]) for record in records],
                         [("renew", "renew_disposition", "superseded", True)])
        self.assertEqual({key: records[0][key] for key in ids(invocation)}, ids(invocation))

    async def test_a_storage_failure_that_outlives_its_invocation_keeps_its_ids(self):
        held, arrived = threading.Event(), threading.Event()
        class Hangup(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"
            def log_message(self, *_): pass
            def do_GET(self):
                arrived.set()
                held.wait(5)
                self.close_connection = True
        server = ThreadingHTTPServer(("127.0.0.1", 0), Hangup)
        server.daemon_threads = True
        threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        transport = SignedHttpTransport(allow_loopback_http=True, pool=ConnectionPool())
        grant = SignedGrant(f"http://127.0.0.1:{server.server_address[1]}/object", {})
        pending = []
        first, client_a, state_a, _ = self.fixture()
        async def start_and_leave(*args):
            pending.append(asyncio.get_running_loop().create_task(transport.request(grant, "GET", None, {}, 64, lambda: False)))
            await asyncio.to_thread(arrived.wait, 5)
            state_a["completed"] = True
        second, client_b, state_b, _ = self.fixture()
        async def release_the_first(*args):
            held.set()
            with self.assertRaises(MultipartTransferError):
                await pending[0]
            state_b["completed"] = True
        with patch("sys.stderr", new_callable=io.StringIO) as stderr:
            await invoke_native(first, "asset_validation", client=client_a, operation=start_and_leave, max_operation_seconds=600)
            await invoke_native(second, "asset_validation", client=client_b, operation=release_the_first, max_operation_seconds=600)
        lines = [json.loads(line) for line in stderr.getvalue().splitlines() if "native_storage_transport_failed" in line]
        self.assertEqual(len(lines), 1)
        self.assertEqual({key: lines[0][key] for key in ids(first)}, ids(first))

    async def test_a_fault_recorded_during_the_work_is_reported_even_after_completion(self):
        invocation, client, state, calls = self.fixture()
        async def operation(session, package, work):
            session.note_transport_fault()
            state["completed"] = True
        self.assertEqual(await invoke_native(invocation, "asset_validation", client=client, operation=operation,
            max_operation_seconds=600), {"disposition": "completed", "transportFault": True})

    async def test_log_lines_from_other_threads_carry_the_ids_and_never_the_attempt_token(self):
        invocation, client, state, calls = self.fixture()
        seen = []
        async def operation(*args):
            await asyncio.to_thread(lambda: seen.append(log_context.line({"message": "probe"})))
            thread = threading.Thread(target=lambda: seen.append(log_context.line({"message": "probe"})))
            thread.start(); thread.join()
            state["completed"] = True
        await invoke_native(invocation, "asset_validation", client=client, operation=operation, max_operation_seconds=600)
        self.assertEqual([json.loads(line) for line in seen], [{"message": "probe", **ids(invocation)}] * 2)
        self.assertNotIn(invocation["attemptToken"], "".join(seen))
        self.assertEqual(log_context.fields(), {})
