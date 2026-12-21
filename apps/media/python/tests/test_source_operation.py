from __future__ import annotations

import hashlib
from pathlib import Path
import tempfile
from threading import Event
from types import SimpleNamespace
import unittest
from unittest.mock import patch
from uuid import uuid4

from narriflow_media.fetch import FileSnapshot,SourceFetchFailure
from narriflow_media.file_source_runtime import publish_original
from narriflow_media.source_runtime import run_fetch_source,run_pin_source,run_service_youtube_source
from narriflow_media.transfer import WorkPackage, _wire


class SourceOperationTests(unittest.IsolatedAsyncioTestCase):
    def fixture(self, *, seeded=False, fingerprint="a"*64):
        trace = []
        fence = {"reference": {"inputHash": "b"*64}, "attemptToken": str(uuid4()), "owner": str(uuid4())}
        session = SimpleNamespace(fence=fence, assert_live=lambda: None, cancel_event=Event(), remaining_seconds=120,
                                  on_process_start=lambda pid: trace.append("start"))
        project_id, audio_id = str(uuid4()), str(uuid4())
        audio = {"sourceAudioId": audio_id, "projectId": project_id, "sourceRevision": 1,
            "mediaIdentity": {"provider":"youtube","mediaId":"dQw4w9WgXcQ"},
            "audioTrack": {"id":"140","language":"en","codec":"aac","sampleRate":48000,"channels":2},
            "object": {"key":"assigned/audio","etag":'"etag"',"byteLength":5,"sha256":"c"*64},
            "durationSeconds":120,"wholeSource":True,"audioStartTimeSec":0,
            "probeVersion":"normalized-probe-v1","toolchainFingerprint":"a"*64}
        command = {"kind":"youtube_source","audioPolicy":"pending_pack","projectId":project_id,"sourceRevision":1,"mediaId":"dQw4w9WgXcQ",
            "maxSourceSeconds":3600,"sourceAudioId": audio_id, "toolchainFingerprint":"a"*64,"probeVersion":"normalized-probe-v1",
            "existingSourceAudio":audio if seeded else None,"languageProbe":None}
        package = WorkPackage("fetch_source","b"*64,_wire(command),_wire([]),_wire([]),_wire(fence))
        class Runtime:
            def __init__(self, **options):
                trace.append("runtime"); self.start = options["on_process_start"]
                assert options["max_source_seconds"] == 3600
            async def resolve(self, source, proxy, work): self.start(123); return source
        class Sink:
            def __init__(self, *args, **options): pass
            async def refresh_optional_probe(self):
                if trace[-1] != "start": raise AssertionError("Probe assigned before the real metadata start")
                trace.append("seeded_probe")
        async def verify(*args, **options): trace.append("verify"); return fingerprint
        async def fetch(source, **options):
            self.assertEqual(source.media_id,"dQw4w9WgXcQ")
            await options["runtime"].resolve(source,None,options["work_directory"])
            trace.append("fetch")
            self.assertEqual(options["mode"],"local")
            self.assertEqual(options["existing_audio"] is not None,seeded)
        return session,package,trace,Runtime,Sink,verify,fetch

    async def test_same_library_starts_from_verified_input_and_refreshes_seeded_probe_after_real_start(self):
        session,package,trace,runtime,sink,verify,fetch = self.fixture(seeded=True)
        with tempfile.TemporaryDirectory() as directory:
            await run_fetch_source(session,package,Path(directory),mode="local",development=True,
                token_server_home=Path("/trusted/token-helper"),runtime_class=runtime,sink_class=sink,verify_runtime=verify,fetch=fetch)
        self.assertEqual(trace,["verify","runtime","start","seeded_probe","fetch"])

    async def test_direct_sources_use_verified_native_work_without_a_youtube_proxy_configuration(self):
        session,package,trace,_runtime,_sink,verify,_fetch=self.fixture()
        command=package.command;command.pop('mediaId');command.update(kind='direct_source',mediaIdentity={'provider':'rss','mediaId':'episode1'},source={'provider':'rss','url':'https://feed.example/audio','authorization':None})
        package=WorkPackage('fetch_source',package.input_hash,_wire(command),_wire([]),_wire([]),_wire(session.fence))
        async def direct(session,package,work,**options):trace.append('direct')
        with tempfile.TemporaryDirectory() as directory:
            await run_fetch_source(session,package,Path(directory),mode='proxy',development=False,proxy_template=None,
                token_server_home=Path('/trusted/token-helper'),verify_runtime=verify,direct_operation=direct)
        self.assertEqual(trace,['verify','direct'])

    async def test_pin_source_verifies_the_image_before_starting_its_conditional_copy(self):
        session,package,trace,_runtime,_sink,verify,_fetch=self.fixture()
        command=package.command;command.pop('mediaId');command.update(kind='upload_source',mediaIdentity={'provider':'upload','mediaId':str(uuid4())},source={'storageKey':'uploads/frozen','etag':'"frozen"','byteLength':5,'contentType':'video/mp4'})
        package=WorkPackage('pin_source',package.input_hash,_wire(command),_wire([]),_wire([]),_wire(session.fence))
        async def pin(session,package,work,**options):trace.append('pin')
        with tempfile.TemporaryDirectory() as directory:
            await run_pin_source(session,package,Path(directory),verify_runtime=verify,pin_operation=pin)
        self.assertEqual(trace,['verify','pin'])

    async def test_wrong_image_fingerprint_starts_no_metadata_or_media_process(self):
        session,package,trace,runtime,sink,verify,fetch = self.fixture(fingerprint="e"*64)
        with tempfile.TemporaryDirectory() as directory:
            with self.assertRaisesRegex(SourceFetchFailure,"source_runtime_invalid"):
                await run_fetch_source(session,package,Path(directory),mode="local",development=True,
                    token_server_home=Path("/trusted/token-helper"),runtime_class=runtime,sink_class=sink,verify_runtime=verify,fetch=fetch)
        self.assertEqual(trace,["verify"])

    async def test_production_local_or_unconfigured_proxy_is_refused_before_native_preflight(self):
        for mode in ["local","proxy"]:
            session,package,trace,runtime,sink,verify,fetch = self.fixture()
            with self.assertRaisesRegex(SourceFetchFailure,"source_fetch_mode_forbidden"):
                await run_fetch_source(session,package,Path("/unused"),mode=mode,development=False,static_proxy_urls="  ",
                    token_server_home=Path("/trusted/token-helper"),runtime_class=runtime,sink_class=sink,verify_runtime=verify,fetch=fetch)
            self.assertEqual(trace,[])

    async def test_a_download_service_token_takes_the_service_route_without_any_proxy(self):
        session,package,trace,runtime,sink,verify,fetch = self.fixture()
        async def service(session,package,work,**options):trace.append(("service",options["token"]))
        with tempfile.TemporaryDirectory() as directory:
            await run_fetch_source(session,package,Path(directory),mode="proxy",development=False,
                download_service_token="apify_api_"+"T"*36,token_server_home=Path("/trusted/token-helper"),
                runtime_class=runtime,sink_class=sink,verify_runtime=verify,fetch=fetch,service_operation=service)
        self.assertEqual(trace,["verify",("service","apify_api_"+"T"*36)])

    async def test_the_service_route_refuses_an_over_cap_video_before_its_transfer(self):
        session,package,trace,_runtime,_sink,_verify,_fetch = self.fixture()
        downloads=[]
        class Runtime:
            async def download(self,source,work,attempts=None):
                assert attempts==1
                downloads.append(source);raise SourceFetchFailure("download_reached")
        class Sink:
            def __init__(self,*args,**options):pass
        async def resolve(token,media_id,timeout,request):
            self.assertEqual(media_id,"dQw4w9WgXcQ")
            return SimpleNamespace(url="https://api.fastsaver.io/v1/tunnel?id=x",duration_seconds=seconds)
        for seconds,expected in [(3601,"ingest_max_duration_exceeded"),(3600,"download_reached"),(None,"download_reached")]:
            with self.subTest(seconds=seconds), tempfile.TemporaryDirectory() as directory:
                with self.assertRaisesRegex(SourceFetchFailure,expected):
                    await run_service_youtube_source(session,package,Path(directory),token="apify_api_"+"T"*36,
                        sink_class=Sink,resolve=resolve,runtime=Runtime())
        self.assertEqual(downloads,[{"provider":"direct","url":"https://api.fastsaver.io/v1/tunnel?id=x","authorization":None}]*2)

    async def test_a_service_link_that_returns_no_media_is_tried_again_with_a_fresh_link(self):
        session,package,_trace,_runtime,_sink,_verify,_fetch = self.fixture()
        async def resolve(token,media_id,timeout,request):
            return SimpleNamespace(url="https://api.fastsaver.io/v1/tunnel?id=x",duration_seconds=60)
        for code,expected,retryable in [("remote_media_invalid_content_type","source_download_failed",True),("remote_media_too_large","remote_media_too_large",False)]:
            class Runtime:
                async def download(self,source,work,attempts=None):raise SourceFetchFailure(code)
            with self.subTest(code=code), tempfile.TemporaryDirectory() as directory:
                with self.assertRaises(SourceFetchFailure) as raised:
                    await run_service_youtube_source(session,package,Path(directory),token="apify_api_"+"T"*36,
                        sink_class=lambda *args,**options:None,resolve=resolve,runtime=Runtime())
                self.assertEqual((raised.exception.code,raised.exception.retryable),(expected,retryable))

    async def test_a_service_file_whose_tracks_disagree_is_downloaded_again(self):
        session,package,_trace,_runtime,_sink,_verify,_fetch = self.fixture()
        async def resolve(token,media_id,timeout,request):
            return SimpleNamespace(url="https://api.fastsaver.io/v1/tunnel?id=x",duration_seconds=60)
        class Runtime:
            async def download(self,source,work,attempts=None):return work/"original.mp4","video/mp4"
            async def remux_faststart(self,path,work):return path
        for code,expected,retryable in [("source_audio_video_mismatch","source_download_failed",True),("ingest_max_duration_exceeded","ingest_max_duration_exceeded",False)]:
            with self.subTest(code=code), tempfile.TemporaryDirectory() as directory, \
                    patch("narriflow_media.source_runtime.publish_original",side_effect=SourceFetchFailure(code)):
                with self.assertRaises(SourceFetchFailure) as raised:
                    await run_service_youtube_source(session,package,Path(directory),token="apify_api_"+"T"*36,
                        sink_class=lambda *args,**options:None,resolve=resolve,runtime=Runtime())
                self.assertEqual((raised.exception.code,raised.exception.retryable),(expected,retryable))

    async def test_the_service_route_extracts_its_audio_without_padding(self):
        session,package,_trace,_runtime,_sink,_verify,_fetch = self.fixture()
        package=WorkPackage("fetch_source",package.input_hash,_wire(package.command),_wire([]),_wire([{"role":"source_video","contentTypes":["video/mp4"]}]),_wire(session.fence))
        pads,events=[],[]
        async def resolve(token,media_id,timeout,request):
            return SimpleNamespace(url="https://api.fastsaver.io/v1/tunnel?id=x",duration_seconds=60)
        class Runtime:
            async def download(self,source,work,attempts=None):
                path=work/"original.mp4";path.write_bytes(b"v");return path,"video/mp4"
            async def remux_faststart(self,path,work):return path
            async def probe(self,path):return {"durationSec":60.0,"hasAudio":True,"hasVideo":path.name=="original.mp4","probeVersion":"normalized-probe-v1",
                "facts":{"audios":[{"index":1,"codec":"aac","sampleRate":48000,"channels":2,"startTimeSec":0}],"videos":[]}}
            async def hash(self,path):return FileSnapshot.read(path),hashlib.sha256(path.read_bytes()).hexdigest()
            async def extract_audio(self,path,probe,work,*,pad_to_seconds=None):
                pads.append(pad_to_seconds);audio=work/"audio.m4a";audio.write_bytes(b"a");return audio
        class Sink:
            def __init__(self,*args,**options):pass
            async def audio_ready(self,artifact):events.append("audio")
            async def video_ready(self,*args,**options):events.append("video")
        with tempfile.TemporaryDirectory() as directory:
            await run_service_youtube_source(session,package,Path(directory),token="apify_api_"+"T"*36,sink_class=Sink,resolve=resolve,runtime=Runtime())
        self.assertEqual((pads,events),([None],["audio","video"]))

    async def test_the_measured_duration_enforces_the_plan_cap_before_any_hash_or_extraction(self):
        calls=[]
        class Runtime:
            async def probe(self,path):calls.append("probe");return {"durationSec":3601.5}
            async def hash(self,path):calls.append("hash")
        with tempfile.TemporaryDirectory() as directory:
            path=Path(directory)/"original.bin";path.write_bytes(b"media")
            with self.assertRaisesRegex(SourceFetchFailure,"ingest_max_duration_exceeded"):
                await publish_original(None,SimpleNamespace(command={}),Path(directory),path,"video/mp4",runtime=Runtime(),sink=None,max_source_seconds=3600)
        self.assertEqual(calls,["probe"])

    async def test_a_malformed_proxy_secret_is_refused_before_native_preflight(self):
        session,package,trace,runtime,sink,verify,fetch = self.fixture()
        with self.assertRaisesRegex(SourceFetchFailure,"youtube_proxy_invalid"):
            await run_fetch_source(session,package,Path("/unused"),mode="proxy",development=False,
                static_proxy_urls="http://isp.example:3128,",
                token_server_home=Path("/trusted/token-helper"),runtime_class=runtime,sink_class=sink,verify_runtime=verify,fetch=fetch)
        self.assertEqual(trace,[])

    async def test_fixed_addresses_alone_admit_proxy_mode_and_reach_the_shared_fetch(self):
        session,package,trace,runtime,sink,verify,_fetch = self.fixture()
        seen = {}
        async def fetch(source, **options): seen.update(options)
        with tempfile.TemporaryDirectory() as directory:
            await run_fetch_source(session,package,Path(directory),mode="proxy",development=False,
                static_proxy_urls="http://isp.example:3128",
                token_server_home=Path("/trusted/token-helper"),runtime_class=runtime,sink_class=sink,verify_runtime=verify,fetch=fetch)
        self.assertEqual((seen["mode"],seen["proxy_template"],seen["static_proxy_urls"]),("proxy",None,"http://isp.example:3128"))
