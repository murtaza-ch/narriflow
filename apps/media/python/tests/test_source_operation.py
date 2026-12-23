from __future__ import annotations

import hashlib
from pathlib import Path
import tempfile
from threading import Event
from types import SimpleNamespace
import unittest
from unittest.mock import patch
from uuid import uuid4

from narriflow_media.control import ExecutionControlError
from narriflow_media.fetch import SHARPER_REMUX_SECONDS,SHARPER_TRANSFER_SECONDS,FileSnapshot,SourceFetchFailure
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
            "maxSourceSeconds":3600,"maxShortSidePx":1080,"sourceAudioId": audio_id, "toolchainFingerprint":"a"*64,"probeVersion":"normalized-probe-v1",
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
            async def download(self,source,work,attempts=None,timeout=None):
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
                async def download(self,source,work,attempts=None,timeout=None):raise SourceFetchFailure(code)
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
            async def download(self,source,work,attempts=None,timeout=None):return work/"original.mp4","video/mp4"
            async def remux_faststart(self,path,work,*,timeout):return path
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
            async def download(self,source,work,attempts=None,timeout=None):
                path=work/"original.mp4";path.write_bytes(b"v");return path,"video/mp4"
            async def remux_faststart(self,path,work,*,timeout):return path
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

    async def service_import(self,*,limit=2160,failure=None,cut_sound=0.0,ends=(120.0,120.0),usual_ends=(120.0,120.0),policy="required",usual_failure=None,links=(),wait=0,assert_live=None,second_tries=None):
        """One service import over fakes. `failure` breaks a step of the 2160p file; `ends` are where its picture and its sound stop (no sound: one value), `usual_ends` those of the 1080p file; `links` are the failures of the first link requests. Returns the trace and the qualities asked for."""
        session,package,_trace,_runtime,_sink,_verify,_fetch = self.fixture()
        package=WorkPackage("fetch_source",package.input_hash,_wire({**package.command,"maxShortSidePx":limit,"audioPolicy":policy}),_wire([]),_wire([{"role":"source_video","contentTypes":["video/mp4"]}]),_wire(session.fence))
        trace,asked,failure,links=[],[],failure or {},list(links)
        if assert_live is not None:session.assert_live=assert_live
        def step(name,work):
            sharper=work.name=="sharper"
            trace.append(f"2160p {name}" if sharper else name)
            if sharper and name in failure:raise failure[name]
            if not sharper and usual_failure is not None:raise usual_failure
        def request(*,max_short_side,**options):return max_short_side
        async def resolve(token,media_id,timeout,request):
            asked.append(request)
            if links:raise links.pop(0)
            return SimpleNamespace(url="https://api.fastsaver.io/v1/tunnel?id=x",duration_seconds=None)
        class Runtime:
            async def download(self,source,work,attempts=None,timeout=None):
                step("download",work);assert timeout==(SHARPER_TRANSFER_SECONDS if work.name=="sharper" else 2700)
                path=work/"original.bin";path.write_bytes(b"raw");return path,"video/mp4"
            async def remux_faststart(self,path,work,*,timeout):
                step("remux",work);assert timeout==(SHARPER_REMUX_SECONDS if work.name=="sharper" else 1800)
                output=work/"original.mp4";path.rename(output);return output
            async def probe(self,path):
                seconds=120.0-(cut_sound if path.name=="audio.m4a" and path.parent.name=="sharper" else 0)
                original=path.name=="original.mp4"
                picture,*sound=(ends if path.parent.name=="sharper" else usual_ends) if original else (None,seconds)
                return {"durationSec":seconds,"hasAudio":bool(sound),"hasVideo":original,"probeVersion":"normalized-probe-v1",
                    "facts":{"audios":[{"index":1,"codec":"aac","sampleRate":48000,"channels":2,"startTimeSec":0,"endTimeSec":end} for end in sound],
                        "videos":[{"endTimeSec":picture}] if original else []}}
            async def hash(self,path):return FileSnapshot.read(path),hashlib.sha256(path.read_bytes()).hexdigest()
            async def extract_audio(self,path,probe,work,*,pad_to_seconds=None):
                audio=work/"audio.m4a";audio.write_bytes(b"a");return audio
        class Sink:
            def __init__(self,*args,**options):pass
            async def audio_ready(self,artifact):trace.append("audio published")
            async def video_ready(self,video,audio):
                trace.append("video published");assert video.path.is_file()
                if "publish" in failure:raise failure["publish"]
        with tempfile.TemporaryDirectory() as directory,patch("narriflow_media.source_runtime.log_sharper_failure") as log, \
                patch("narriflow_media.source_runtime.curl_request",request),patch("narriflow_media.source_runtime.SECOND_TRY_WAIT_SECONDS",wait), \
                patch("narriflow_media.source_runtime.log_sharper_second_try") as second:
            try:await run_service_youtube_source(session,package,Path(directory),token="apify_api_"+"T"*36,sink_class=Sink,resolve=resolve,runtime=Runtime())
            except Exception as error:trace.append(error.code)
            if second_tries is not None:second_tries.extend(entry.args[0] for entry in second.call_args_list)
            else:self.assertFalse(second.called)
            if log.called:self.assertFalse((Path(directory)/"sharper").exists())
            return trace,asked,[entry.args[0].code for entry in log.call_args_list]

    usual_trace=["download","remux","audio published","video published"]

    async def test_a_1080p_command_makes_one_1080p_import_as_before(self):
        self.assertEqual(await self.service_import(limit=1080),(self.usual_trace,[1080],[]))

    async def test_a_4k_plan_publishes_the_best_picture_up_to_2160p_from_one_download(self):
        self.assertEqual(await self.service_import(),(["2160p download","2160p remux","audio published","video published"],[2160],[]))

    async def test_a_2160p_file_that_cannot_be_used_ends_in_1080p_in_the_same_operation(self):
        for name,options,code in [
            ("web page",{"failure":{"download":SourceFetchFailure("remote_media_invalid_content_type")}},"source_download_failed"),
            ("over 10 GiB",{"failure":{"download":SourceFetchFailure("remote_media_too_large")}},"remote_media_too_large"),
            ("over the transfer time",{"failure":{"download":SourceFetchFailure("worker_invalid_payload")}},"worker_invalid_payload"),
            ("no remux",{"failure":{"remux":SourceFetchFailure("source_download_failed",True)}},"source_download_failed"),
            ("sound cut short",{"cut_sound":3.6},"source_download_failed")]:
            with self.subTest(name):
                trace,asked,log=await self.service_import(**options)
                self.assertEqual((trace[-4:],asked,log),(self.usual_trace,[2160,1080],[code]))
                self.assertEqual(trace.count("audio published"),1)

    async def test_a_2160p_file_whose_picture_and_sound_end_apart_ends_in_1080p_before_anything_is_published(self):
        published=["audio published","video published"]
        for name,ends,policy in [("picture cut short",(72.0,120.0),"required"),("sound cut short, sound not needed",(120.0,72.0),"none"),
                ("picture cut short, sound not needed",(72.0,120.0),"none"),
                # The container is as long as its longest stream, so the stream that states no end is the longer one.
                ("picture cut short, sound states no end",(72.0,None),"none"),("sound cut short, picture states no end",(None,72.0),"none")]:
            with self.subTest(name):
                trace,asked,log=await self.service_import(ends=ends,policy=policy)
                self.assertEqual((trace,asked,log),(["2160p download","2160p remux","download","remux",*published[policy=="none":]],[2160,1080],["source_download_failed"]))

    async def test_a_2160p_file_that_is_whole_or_silent_is_published(self):
        for name,ends in [("under a second apart",(119.1,120.0)),("no sound",(120.0,)),("no stated ends",(None,None))]:
            with self.subTest(name):
                trace,asked,log=await self.service_import(ends=ends,policy="none")
                self.assertEqual((trace,asked,log),(["2160p download","2160p remux","video published"],[2160],[]))

    async def test_a_1080p_file_cut_short_is_fetched_again_by_the_retry(self):
        self.assertEqual(await self.service_import(limit=1080,usual_ends=(120.0,72.0),policy="none"),(["download","remux","source_download_failed"],[1080],[]))

    async def test_a_video_whose_own_picture_ends_early_is_imported_in_1080p(self):
        self.assertEqual(await self.service_import(limit=1080,usual_ends=(72.0,120.0)),(self.usual_trace,[1080],[]))
        self.assertEqual(await self.service_import(ends=(72.0,120.0),usual_ends=(72.0,120.0)),(["2160p download","2160p remux",*self.usual_trace],[2160,1080],["source_download_failed"]))

    async def test_a_failure_that_1080p_shares_is_not_asked_twice(self):
        for code in ["source_link_unavailable","ingest_max_duration_exceeded"]:
            self.assertEqual(await self.service_import(failure={"download":SourceFetchFailure(code)}),(["2160p download",code],[2160],[]))

    async def test_a_refused_2160p_link_is_asked_for_once_more_and_then_1080p(self):
        refused=lambda:SourceFetchFailure("source_provider_access_denied")
        tries=[]
        self.assertEqual(await self.service_import(links=[refused()],second_tries=tries),(["2160p download","2160p remux","audio published","video published"],[2160,2160],[]))
        self.assertEqual(tries,["served"])
        tries=[]
        self.assertEqual(await self.service_import(links=[refused(),refused()],second_tries=tries),(self.usual_trace,[2160,2160,1080],["source_provider_access_denied"]))
        self.assertEqual(tries,["source_provider_access_denied"])
        # The 1080p request keeps its one try.
        self.assertEqual(await self.service_import(limit=1080,links=[refused()]),(["source_provider_access_denied"],[1080],[]))

    async def test_only_a_refusal_is_asked_for_again(self):
        for code in ["source_link_unavailable","youtube_download_service_invalid"]:
            self.assertEqual(await self.service_import(links=[SourceFetchFailure(code)]),([code],[2160],[]))
        self.assertEqual(await self.service_import(links=[SourceFetchFailure("source_download_failed",True)]),(self.usual_trace,[2160,1080],["source_download_failed"]))

    async def test_lost_authority_ends_the_wait_before_a_second_link(self):
        calls=[]
        def assert_live():
            calls.append(None)
            if len(calls)>1:raise ExecutionControlError("execution_authority_lost")
        self.assertEqual(await self.service_import(links=[SourceFetchFailure("source_provider_access_denied")],wait=5,assert_live=assert_live),(["execution_authority_lost"],[2160],[]))

    async def test_when_1080p_fails_too_its_own_failure_ends_the_attempt(self):
        trace,asked,_log=await self.service_import(failure={"download":SourceFetchFailure("remote_media_too_large")},usual_failure=SourceFetchFailure("source_link_unavailable"))
        self.assertEqual((trace,asked),(["2160p download","download","source_link_unavailable"],[2160,1080]))

    async def test_lost_authority_or_a_failed_upload_never_starts_the_1080p_import(self):
        lost=ExecutionControlError("execution_authority_lost")
        self.assertEqual((await self.service_import(failure={"download":lost}))[:2],(["2160p download","execution_authority_lost"],[2160]))
        self.assertEqual((await self.service_import(failure={"publish":lost}))[:2],
            (["2160p download","2160p remux","audio published","video published","execution_authority_lost"],[2160]))

    async def test_a_command_without_a_known_quality_limit_is_refused(self):
        for limit in [None,1440]:
            session,package,trace,runtime,sink,verify,fetch = self.fixture()
            package=WorkPackage("fetch_source",package.input_hash,_wire({**package.command,"maxShortSidePx":limit}),_wire([]),_wire([]),_wire(session.fence))
            with self.assertRaisesRegex(SourceFetchFailure,"source_runtime_invalid"):
                await run_fetch_source(session,package,Path("/unused"),mode="local",development=True,
                    token_server_home=Path("/trusted/token-helper"),runtime_class=runtime,sink_class=sink,verify_runtime=verify,fetch=fetch)
            self.assertEqual(trace,[])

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
