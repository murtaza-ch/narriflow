from __future__ import annotations

from datetime import datetime, timezone
from functools import partial
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import shutil
import sys
import tempfile
from threading import Event, Thread
import time
from types import SimpleNamespace
import unittest
from uuid import uuid4

from narriflow_media.control import PROGRESS_MAX_SENDS, ControlResponse, ExecutionControlClient, ExecutionControlError, ExecutorSession
from narriflow_media.file_source_runtime import NativeFileRuntime
from narriflow_media.process import printed_output, report_progress_line
from narriflow_media.source_runtime import run_fetch_source, run_service_youtube_source
from narriflow_media.transfer import WorkPackage, _wire
from narriflow_media.process import run_owned_process


def instant(seconds):
    return datetime.fromtimestamp(seconds, timezone.utc).isoformat().replace('+00:00', 'Z')


class ProgressReportTests(unittest.TestCase):
    def session(self, progress):
        """A started session whose `progress` commands go to `progress(command)`."""
        def transport(origin, target, body, headers, timeout):
            command, now = json.loads(body), time.time()
            if command['action'] != 'acquire':
                return progress(command)
            response = {'disposition': 'acquired',
                        'fence': {'reference': command['reference'], 'attemptToken': command['attemptToken'], 'owner': command['owner']},
                        'serverTime': instant(now), 'leaseExpiresAt': instant(now + 120), 'operationDeadlineAt': instant(now + 2700)}
            return ControlResponse(200, {'X-Execution-Server-Time': instant(now)}, json.dumps(response).encode())
        # The default client retries an authoritative command up to four times.
        client = ExecutionControlClient(origin='https://api.example', key_id='dev', key=b'k' * 32, transport=transport,
                                        retry_delay_seconds=0)
        session = ExecutorSession.acquire(client, reference={'dispatchId': 'fixture'}, attempt_token='fixture')
        session._started = True
        self.addCleanup(session.close)
        return session

    @staticmethod
    def reply(disposition):
        return ControlResponse(200, {'X-Execution-Server-Time': instant(time.time())}, json.dumps({'disposition': disposition}).encode())

    @staticmethod
    def settle(session):
        for _ in range(200):
            with session._progress_lock:
                if not session._progress_busy:
                    return
            time.sleep(.01)
        raise AssertionError('progress send never finished')

    @staticmethod
    def due(session):
        with session._progress_lock:
            session._progress_at = time.monotonic() - 10

    def test_a_failed_or_ending_reply_never_cancels_or_raises(self):
        def failing(command):
            raise OSError('unreachable')
        for progress in [failing, lambda command: ControlResponse(503, {}, b''), lambda command: ControlResponse(409, {}, b''),
                         lambda command: self.reply('superseded'), lambda command: ControlResponse(200, {}, b'not json')]:
            session = self.session(progress)
            self.due(session)
            session.report_progress('downloading', 50)
            self.settle(session)
            self.assertFalse(session.cancel_event.is_set())
            self.assertFalse(session.transport_faulted)
            session.assert_live()

    def test_each_report_is_one_http_attempt_even_when_the_transport_fails(self):
        for failure in [lambda: (_ for _ in ()).throw(OSError('unreachable')), lambda: ControlResponse(503, {}, b'')]:
            calls = []
            def progress(command):
                calls.append(command['action'])
                return failure()
            session = self.session(progress)
            for value in [20, 40, 60]:
                self.due(session)
                session.report_progress('downloading', value)
                self.settle(session)
            self.assertEqual(calls, ['progress'] * 3)
            self.assertFalse(session.cancel_event.is_set())

    def test_the_generic_command_refuses_progress(self):
        session = self.session(lambda command: self.reply('progress_recorded'))
        with self.assertRaises(ExecutionControlError):
            session.command('progress', phase='downloading', progress=50)
        self.assertFalse(session.cancel_event.is_set())

    def test_a_blocked_send_never_holds_up_the_work_and_only_one_is_in_flight(self):
        release, sent = Event(), []
        def blocked(command):
            sent.append(command)
            release.wait(5)
            return self.reply('progress_recorded')
        session = self.session(blocked)
        self.due(session)
        began = time.monotonic()
        session.report_progress('encoding', 20)
        self.due(session)
        session.report_progress('encoding', 60)
        self.assertLess(time.monotonic() - began, .5)
        release.set()
        self.settle(session)
        self.assertEqual([(command['action'], command['phase'], command['progress']) for command in sent], [('progress', 'encoding', 20)])
        self.assertEqual(sent[0]['fence'], session.fence)

    def test_only_a_rise_of_ten_points_after_five_seconds_goes_out_up_to_the_cap(self):
        sent = []
        session = self.session(lambda command: (sent.append(command['progress']), self.reply('progress_recorded'))[1])
        session.report_progress('downloading', 50)  # Too soon after the start.
        self.due(session)
        # 5 has not risen 10 points; 12.9 goes out as 12; 22 then comes too soon after it.
        for value in [5, 12.9, 22, float('nan'), 'x']:
            session.report_progress('downloading', value)
            self.settle(session)
        for value in [23, 34, 45, 56, 66, 76, 86, 96, 97, 100]:
            self.due(session)
            session.report_progress('downloading', value)
            self.settle(session)
        self.due(session)
        session.report_progress('unknown', 100)
        self.assertEqual(sent, [12, 23, 34, 45, 56, 66, 76, 86, 96])
        self.assertLess(len(sent), PROGRESS_MAX_SENDS)

    def test_no_report_before_the_native_start_or_after_the_work_stopped(self):
        sent = []
        session = self.session(lambda command: (sent.append(command), self.reply('progress_recorded'))[1])
        session._started = False
        self.due(session)
        session.report_progress('downloading', 50)
        session._started = True
        session.cancel_event.set()
        session.report_progress('downloading', 50)
        self.assertEqual(sent, [])


class StdoutTapTests(unittest.TestCase):
    def test_complete_stdout_lines_reach_the_observer_while_stdout_stays_whole(self):
        lines = []
        script = 'import sys,time\nfor i in range(3):\n  sys.stdout.write("line %d\\n" % i); sys.stdout.flush(); time.sleep(.05)\nsys.stdout.write("tail")'
        result = run_owned_process([sys.executable, '-c', script], timeout_seconds=20, on_stdout_line=lines.append)
        self.assertEqual(result.returncode, 0)
        self.assertEqual(result.stdout, b'line 0\nline 1\nline 2\ntail')
        self.assertEqual(lines, [b'line 0', b'line 1', b'line 2'])

    def test_an_observer_error_never_fails_the_command(self):
        def broken(_line):
            raise RuntimeError('observer')
        result = run_owned_process([sys.executable, '-c', 'print("one")'], timeout_seconds=20, on_stdout_line=broken)
        self.assertEqual((result.returncode, result.stdout), (0, b'one\n'))


class YtDlpProgressLineTests(unittest.TestCase):
    def test_progress_lines_are_read_and_kept_out_of_the_printed_path(self):
        values = []
        for line in [b'narriflow-progress:12.5', b'1: narriflow-progress:40.0\r', b'narriflow-progress:NA', b'narriflow-progress:140',
                     b'/work/video.mp4', b'narriflow-progress:100.0']:
            report_progress_line(line, values.append)
        self.assertEqual(values, [12.5, 40.0, 100.0])
        self.assertEqual(printed_output(b'narriflow-progress:5\n2: narriflow-progress:NA\n/work/video.mp4\nnarriflow-progress:100.0\n').strip(),
                         b'/work/video.mp4')


class ServiceDownloadProgressTests(unittest.IsolatedAsyncioTestCase):
    async def test_a_streamed_service_download_reports_its_byte_percent_and_keeps_its_result(self):
        """The proxy-plus-token branch: the download service's link, read by the real Bun downloader."""
        chunk, chunks = 100 * 1024, 20
        size = chunk * chunks
        class Media(BaseHTTPRequestHandler):
            def log_message(self, *_):
                pass
            def do_GET(self):
                self.send_response(200)
                self.send_header('Content-Type', 'video/mp4')
                self.send_header('Content-Length', str(size))
                self.end_headers()
                for _ in range(chunks):
                    self.wfile.write(b'\0' * chunk)
                    self.wfile.flush()
                    time.sleep(.02)
        server = ThreadingHTTPServer(('127.0.0.1', 0), Media)
        Thread(target=server.serve_forever, kwargs={'poll_interval': .05}, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        root = Path(__file__).resolve().parents[2]
        reported, downloaded = [], []
        class Stop(Exception):
            pass
        class Runtime(NativeFileRuntime):
            async def remux_faststart(self, path, work, *, timeout):
                downloaded.append(path.stat().st_size)
                raise Stop()
        class Session:
            fence = {'reference': {'dispatchId': 'fixture'}, 'attemptToken': str(uuid4()), 'owner': str(uuid4())}
            cancel_event, remaining_seconds = Event(), 120
            def assert_live(self):
                pass
            def on_process_start(self, _pid):
                pass
            def report_progress(self, phase, percent):
                reported.append((phase, percent))
        async def resolve(token, media_id, timeout, request):
            return SimpleNamespace(url=f'http://127.0.0.1:{server.server_address[1]}/video', duration_seconds=60)
        async def verified(*_args, **_options):
            return 'd' * 64
        with tempfile.TemporaryDirectory() as directory:
            work = Path(directory)
            # The guarded transport refuses loopback, so only this test replaces it.
            wrapper = work / 'downloader.ts'
            wrapper.write_text(f'import {{ runDirectSourceCli }} from {json.dumps(str(root / "src/direct-source-cli.ts"))};\n'
                               'await runDirectSourceCli({ fetch: (url, init) => fetch(url, { signal: init?.signal, headers: init?.headers }) });\n')
            session = Session()
            command = {'kind': 'youtube_source', 'mediaId': 'hWe-j78vNpc', 'audioPolicy': 'required', 'maxSourceSeconds': 600, 'maxShortSidePx': 1080,
                       'toolchainFingerprint': 'd' * 64, 'sourceRevision': 1, 'existingSourceAudio': None, 'projectId': str(uuid4())}
            package = WorkPackage('fetch_source', 'a' * 64, _wire(command), _wire([]), _wire([]), _wire(session.fence))
            runtime = Runtime(session, download_executable=[shutil.which('bun'), str(wrapper)])
            with self.assertRaises(Stop):
                await run_fetch_source(session, package, work, mode='proxy', development=False, token_server_home=work,
                                       download_service_token='apify_api_' + 'T' * 36, verify_runtime=verified,
                                       sink_class=lambda *_args, **_options: None,
                                       service_operation=partial(run_service_youtube_source, resolve=resolve, runtime=runtime))
        self.assertEqual(downloaded, [size])
        percents = [percent for phase, percent in reported]
        self.assertEqual({phase for phase, _ in reported}, {'downloading'})
        self.assertEqual(percents, sorted(set(percents)))
        self.assertGreater(len(percents), 2)
        self.assertEqual(percents[-1], 100)


if __name__ == '__main__':
    unittest.main()
