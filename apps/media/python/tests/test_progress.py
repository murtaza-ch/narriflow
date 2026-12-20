from __future__ import annotations

from datetime import datetime, timezone
import json
import sys
from threading import Event
import time
import unittest

from narriflow_media.control import PROGRESS_MAX_SENDS, ControlResponse, ExecutionControlClient, ExecutorSession
from narriflow_media.fetch_runtime import _report_progress_line, printed_output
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
        client = ExecutionControlClient(origin='https://api.example', key_id='dev', key=b'k' * 32, transport=transport,
                                        max_attempts=1, retry_delay_seconds=0)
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

    def test_only_a_rise_of_ten_points_after_five_seconds_goes_out_at_most_six_times(self):
        sent = []
        session = self.session(lambda command: (sent.append(command['progress']), self.reply('progress_recorded'))[1])
        session.report_progress('downloading', 50)  # Too soon after the start.
        self.due(session)
        # 5 has not risen 10 points; 12.9 goes out as 12; 22 then comes too soon after it.
        for value in [5, 12.9, 22, float('nan'), 'x']:
            session.report_progress('downloading', value)
            self.settle(session)
        for value in [40, 60, 70, 80, 90, 100, 100]:
            self.due(session)
            session.report_progress('downloading', value)
            self.settle(session)
        self.due(session)
        session.report_progress('unknown', 100)
        self.assertEqual(sent, [12, 40, 60, 70, 80, 90])
        self.assertEqual(len(sent), PROGRESS_MAX_SENDS)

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
            _report_progress_line(line, values.append)
        self.assertEqual(values, [12.5, 40.0, 100.0])
        self.assertEqual(printed_output(b'narriflow-progress:5\n2: narriflow-progress:NA\n/work/video.mp4\nnarriflow-progress:100.0\n').strip(),
                         b'/work/video.mp4')


if __name__ == '__main__':
    unittest.main()
