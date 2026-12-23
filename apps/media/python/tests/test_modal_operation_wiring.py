"""Every deployed Modal function hands invoke_native a callable operation."""
from __future__ import annotations

import inspect
from pathlib import Path
import sys
import unittest
from unittest.mock import AsyncMock, Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
import modal_app

NATIVE_FUNCTIONS = ("asset_validation", "outbound_delivery", "fetch_source", "pin_source",
                    "publication", "export_bundle", "dub_mix", "generated_image", "editor_package")
CLIP_OPERATIONS = {"clip_preparation": "run_prepare_clip", "render_group": "run_render_group"}


class ModalOperationWiringTests(unittest.IsolatedAsyncioTestCase):
    async def test_operations_accept_the_arguments_invoke_native_passes(self):
        calls = [(name, {}, None) for name in NATIVE_FUNCTIONS]
        calls += [("clip_media", {"reference": {"subject": {"kind": kind}}}, operation) for kind, operation in CLIP_OPERATIONS.items()]
        for name, invocation, operation in calls:
            with self.subTest(function=name, operation=operation):
                invoke = AsyncMock(return_value={"disposition": "completed"})
                with patch("narriflow_media.entrypoint.invoke_native", invoke), \
                        patch("narriflow_media.entrypoint.native_client", Mock()):
                    await getattr(modal_app, name).local(invocation)
                if operation:
                    self.assertEqual(invoke.call_args.kwargs["operation"].__name__, operation)
                # A required keyword here is a TypeError inside invoke_native,
                # which reports it as a retryable media_execution_failed.
                inspect.signature(invoke.call_args.kwargs["operation"]).bind(object(), object(), Path("work"))

    async def test_only_a_transport_fault_retires_a_clip_container(self):
        invocation = {"reference": {"subject": {"kind": "render_group"}}}
        cases = [({"disposition": "completed"}, False), ({"disposition": "not_acquired"}, False),
                 ({"disposition": "failed"}, False), ({"disposition": "retry_due"}, False),
                 ({"disposition": "unconfirmed"}, False), ({"disposition": "superseded"}, False),
                 ({"disposition": "unconfirmed", "transportFault": True}, True),
                 ({"disposition": "completed", "transportFault": True}, True)]
        for result, retired in cases:
            with self.subTest(result=result):
                retire = AsyncMock()
                with patch("narriflow_media.entrypoint.invoke_native", AsyncMock(return_value=result)), \
                        patch("narriflow_media.entrypoint.native_client", Mock()), patch.object(modal_app, "retire_container", retire):
                    self.assertEqual(await modal_app.clip_media.local(invocation), result)
                self.assertEqual(retire.await_count, int(retired))

    async def test_an_editor_package_runs_the_render_child_under_its_own_name(self):
        for result, retired in (({"disposition": "completed"}, 0), ({"disposition": "unconfirmed", "transportFault": True}, 1)):
            invoke, retire = AsyncMock(return_value=result), AsyncMock()
            with patch("narriflow_media.entrypoint.invoke_native", invoke), patch("narriflow_media.entrypoint.native_client", Mock()), \
                    patch.object(modal_app, "retire_container", retire):
                self.assertEqual(await modal_app.editor_package.local({}), result)
            self.assertEqual(invoke.call_args.args[1], "editor_package")
            self.assertEqual(invoke.call_args.kwargs["operation"].__name__, "run_render_group")
            self.assertEqual(retire.await_count, retired)

    async def test_the_bridge_sends_each_render_function_to_its_own_containers(self):
        with patch("narriflow_media.bridge_runtime.ModalBackend") as backend, patch("narriflow_media.bridge_runtime.parse_bridge_keys"), \
                patch.dict("os.environ", {"MODAL_BRIDGE_KEYS_JSON": "{}"}):
            modal_app.dispatch_bridge.local()
        functions = backend.call_args.args[1]
        self.assertIs(functions["editor_package"], modal_app.editor_package)
        self.assertIs(functions["render_group"], modal_app.clip_media)

    async def test_retiring_outside_a_container_never_loses_the_result(self):
        await modal_app.retire_container()


if __name__ == "__main__":
    unittest.main()
