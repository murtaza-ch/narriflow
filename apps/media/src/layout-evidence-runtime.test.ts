import { fileURLToPath } from "node:url";
import { describe, expect, test } from "bun:test";
import { WorkflowFailure } from "@narriflow/services";
import { createLayoutEvidenceDetectors } from "./layout-evidence-runtime";
import { parseRenderConfig } from "./render-config";
import { WorkerProcessFailure, productionWorkerProcessModule, type WorkerProcessModule } from "./worker-process";

const detection = { sourcePath: "clip.mp4", startSec: 0, durationSec: 10 };
function detectors(execute: WorkerProcessModule["execute"], signal = new AbortController().signal) {
  return createLayoutEvidenceDetectors({ config: parseRenderConfig({}), signal, workerProcess: {
    execute, inspectMedia: async () => { throw new Error("unused"); }, withScratchDirectory: async (_prefix, work) => work("unused"),
  } });
}

describe("layout detector process boundary", () => {
  test.each(["detectMultiFacePath", "detectPipPath", "detectSceneCuts"] as const)("%s preserves typed process and source failures", async (method) => {
    for (const failure of [
      new WorkerProcessFailure("worker_command_spawn_failed", "retryable", "spawn", "", null, { failureScope: "executor", errno: "EMFILE" }),
      new WorkerProcessFailure("worker_command_unavailable", "retryable", "missing", "", null, { failureScope: "configuration" }),
      new WorkflowFailure("source_media_invalid", "permanent", "invalid"),
      new WorkflowFailure("worker_command_timeout", "retryable", "timeout"),
    ]) await expect(detectors(async () => { throw failure; })[method](detection)).rejects.toBe(failure);
  });

  test.each([2, 3, 5])("detector startup exit %s is configuration recovery, not content", async (exitCode) => {
    const d = detectors(async (request) => {
      expect(request.acceptableExitCodes).toEqual([0, 2, 3, 4, 5]);
      return { exitCode, stdout: Buffer.from('{"error":"helper startup failed"}') };
    });
    await expect(d.detectMultiFacePath(detection)).rejects.toMatchObject({ code: "worker_command_unavailable", failureScope: "configuration" });
  });

  test("unreadable detector input retries and malformed JSON cannot become empty evidence", async () => {
    await expect(detectors(async () => ({ exitCode: 4, stdout: Buffer.from('{"error":"cannot open video"}') })).detectMultiFacePath(detection)).rejects.toMatchObject({ code: "analysis_input_unavailable", disposition: "retryable" });
    for (const out of ["not json", '{}', '{"samples":[{"t":"bad","faces":[]}]}']) {
      await expect(detectors(async () => ({ exitCode: 0, stdout: Buffer.from(out) })).detectMultiFacePath(detection)).rejects.toMatchObject({ code: "analysis_output_invalid", disposition: "retryable" });
    }
  });

  test("faces and seams reach the layout engine: other per-sample fields are not read", async () => {
    const d = detectors(async () => ({ exitCode: 0, stdout: Buffer.from('{"samples":[{"t":0,"faces":[],"seams":[{"x":0.495,"h":0.98},{"x":0.505,"h":0.97}],"extra":{"edge":0.41}},{"t":0.25,"faces":[],"seams":[]}]}') }));
    expect(await d.detectMultiFacePath(detection)).toEqual({ samples: [
      { t: 0, faces: [], seams: [{ x: 0.495, h: 0.98 }, { x: 0.505, h: 0.97 }] },
      { t: 0.25, faces: [], seams: [] },
    ] });
  });

  test("missing or malformed seams fail like any malformed sample", async () => {
    for (const seams of ['', ',"seams":{}', ',"seams":[{"x":0.5}]', ',"seams":[{"x":1.2,"h":0.9}]', ',"seams":[{"x":0.5,"h":-0.1}]', ',"seams":[null]']) {
      const out = `{"samples":[{"t":0,"faces":[]${seams}}]}`;
      await expect(detectors(async () => ({ exitCode: 0, stdout: Buffer.from(out) })).detectMultiFacePath(detection)).rejects.toMatchObject({ code: "analysis_output_invalid", disposition: "retryable" });
    }
  });

  test("successful empty content remains available, with no camera cuts", async () => {
    const d = detectors(async (request) => ({ exitCode: 0, stdout: Buffer.from(request.command === "ffmpeg" ? "" : request.args[0]?.endsWith("pip_detect.py") ? '{"movingPxFrac":null,"insufficientSamples":true,"candidates":[]}' : '{"samples":[]}') }));
    expect(await d.detectMultiFacePath(detection)).toEqual({ samples: [] });
    expect(await d.detectPipPath(detection)).toEqual({ movingPxFrac: null, insufficientSamples: true, candidates: [] });
    expect(await d.detectSceneCuts(detection)).toEqual([]);
  });

  test("camera cuts seek by the requested start and read exact microsecond boundaries between frames", async () => {
    const seen: string[][] = [];
    const d = detectors(async (request) => {
      seen.push(request.args);
      // Midpoints of 312/313 and 388/389 at 60000/1001 fps, seek 0.047, as ffmpeg prints them.
      return { exitCode: 0, stdout: Buffer.from("frame:0    pts:5166541 pts_time:5.16654\nlavfi.scene_score=0.25\n\nframe:1    pts:6439432 pts_time:6.43943\nlavfi.scene_score=0.25\n") };
    });
    expect(await d.detectSceneCuts({ sourcePath: "original.mp4", startSec: 0.047, durationSec: 7.3 })).toEqual([5.166541, 6.439432]);
    const args = seen[0]!;
    // The seek stays an input option (every frame shifts by exactly it) and timestamps are never rebased to the first frame.
    expect(args.slice(args.indexOf("-ss"), args.indexOf("-ss") + 2)).toEqual(["-ss", "0.047"]);
    const filter = args[args.indexOf("-vf") + 1]!;
    expect(filter).not.toContain("STARTPTS");
    expect(filter).toContain("(PTS+PREV_INPTS)/2");
    // Every frame's score is printed; the peak rule, not ffmpeg, picks the cuts.
    expect(filter.endsWith(",select='gte(scene,0)',metadata=print:key=lavfi.scene_score:file=-")).toBe(true);
    // "Seek + pts" is the one clock the render and the plan share: `-copyts` or
    // `-seek_timestamp` would hand back container timestamps, so adding the seek
    // again would move every camera boundary.
    expect(args).not.toContain("-copyts");
    expect(args).not.toContain("-start_at_zero");
    expect(args).not.toContain("-seek_timestamp");
    expect(args).not.toContain("-output_ts_offset");
    // An ordinary source's analysis clock is seek + pts: no grid input option is present.
    expect(args).not.toContain("-itsoffset");
    expect(args).not.toContain("-noaccurate_seek");
  });

  test("camera cuts are score peaks among every printed frame, read under the worker's largest stdout cap", async () => {
    let limit: number | undefined;
    // 30 fps: 0.005 noise, a soft hard cut of 0.12 at frame 40, motion of 0.06 beside a 0.09 at frame 70 (not 3x its neighbours).
    const scores = Array.from({ length: 90 }, (_, index) => index === 40 ? 0.12 : index === 70 ? 0.09 : index > 60 && index < 80 ? 0.06 : 0.005);
    const d = detectors(async (request) => {
      limit = request.maxStdoutBytes;
      return { exitCode: 0, stdout: Buffer.from(scores.map((score, index) => `frame:${index} pts:${Math.round(index * 1_000_000 / 30)} pts_time:${(index / 30).toFixed(6)}\nlavfi.scene_score=${score.toFixed(6)}\n`).join("")) };
    });
    expect(await d.detectSceneCuts(detection)).toEqual([1.333333]);
    expect(limit).toBe(64 * 1024 * 1024);
  });

  test("a variable-rate source is read on the same frame grid the render and the proxy use", async () => {
    const seen: string[][] = [];
    // The seek resolution decodes one picture (framemd5); the detector reads the rest.
    const d = detectors(async (request) => {
      seen.push(request.args);
      return { exitCode: 0, stdout: Buffer.from(request.args.includes("framemd5") ? "#tb 0: 1/1000\n0, 3000, 3000, 1, 86400, abc\n" : "") };
    });
    await d.detectSceneCuts({ sourcePath: "original.mp4", startSec: 4.02, durationSec: 3, frameRate: { numerator: 24000, denominator: 1001 } });
    const probe = seen[0]!;
    // The candidate seek, one second before the range, opened the way the grid will open it, decoding one picture.
    expect(probe.slice(probe.indexOf("-noaccurate_seek"), probe.indexOf("-noaccurate_seek") + 5)).toEqual(["-noaccurate_seek", "-ss", "3.020000", "-itsoffset", "3.020000"]);
    const args = seen[1]!;
    const filter = args[args.indexOf("-vf") + 1]!;
    // Slots at the source's own timestamps, filled from the first slot, seek-relative again, the range ended, then the boundary between adjacent grid frames.
    expect(filter.startsWith("settb=1001/24000,fps=24000/1001:start_time=4.045708:eof_action=pass,settb=AVTB,setpts=PTS-4020000,trim=end=3,settb=AVTB,setpts='if(isnan(PREV_INPTS),PTS,(PTS+PREV_INPTS)/2)'")).toBe(true);
    // The frame before a range that opens inside a gap survives the seek and every frame keeps its true timestamp; the input `-t` would count from the keyframe, so it is absent.
    expect(args.slice(args.indexOf("-noaccurate_seek"), args.indexOf("-noaccurate_seek") + 5)).toEqual(["-noaccurate_seek", "-ss", "3.020000", "-itsoffset", "3.020000"]);
    expect(args).not.toContain("-t");
    // The grid's input is the one place the analysis clock differs from seek + pts, and it restores the same clock by cancelling the seek
    // (`-itsoffset` = `-ss`), never by keeping container timestamps.
    for (const banned of ["-copyts", "-start_at_zero", "-seek_timestamp", "-output_ts_offset"]) {
      expect(args).not.toContain(banned);
      expect(probe).not.toContain(banned);
    }
    // A constant-rate source's arguments carry no grid and no resolution call.
    await d.detectSceneCuts({ sourcePath: "original.mp4", startSec: 4.02, durationSec: 3 });
    expect(seen).toHaveLength(3);
    expect(seen[2]![seen[2]!.indexOf("-vf") + 1]!.startsWith("settb=AVTB,setpts='if(isnan(PREV_INPTS)")).toBe(true);
    expect(seen[2]).not.toContain("-noaccurate_seek");
    expect(seen[2]!.slice(seen[2]!.indexOf("-ss"), seen[2]!.indexOf("-ss") + 4)).toEqual(["-ss", "4.02", "-t", "3"]);
  });

  test("cancellation after an adapter ignores abort cannot publish detector output", async () => {
    const controller = new AbortController(); const reason = new Error("claim lost");
    const d = detectors(async () => { controller.abort(reason); return { exitCode: 0, stdout: Buffer.from('{"samples":[]}') }; }, controller.signal);
    await expect(d.detectMultiFacePath(detection)).rejects.toBe(reason);
  });
});

test("real Python helpers fail on inference exceptions or zero decoded frames", async () => {
  for (const [script, inference] of [["reframe_detect.py", true], ["reframe_detect.py", false], ["pip_detect.py", false]] as const) {
    const scriptPath = fileURLToPath(new URL(`../python/detectors/${script}`, import.meta.url));
    const fakeDetector = `
import runpy, sys, types
class Capture:
    def isOpened(self): return True
    def get(self, prop): return 30 if prop == 3 else 2
    def set(self, *_): pass
    def read(self): return (${inference ? "True, types.SimpleNamespace(shape=(2, 2, 3))" : "False, None"})
    def release(self): pass
class Detector:
    def detect(self, _): raise RuntimeError("transient inference fault")
cv = types.SimpleNamespace(VideoCapture=lambda _: Capture(), CAP_PROP_FRAME_WIDTH=1, CAP_PROP_FRAME_HEIGHT=2, CAP_PROP_FPS=3, CAP_PROP_POS_MSEC=4, FaceDetectorYN=types.SimpleNamespace(create=lambda *a, **kw: Detector()))
sys.modules["cv2"] = cv
sys.modules["numpy"] = types.SimpleNamespace()
sys.argv = [${JSON.stringify(scriptPath)}, "input.mp4", "0", "1", "4", "model.onnx"]
runpy.run_path(sys.argv[0], run_name="__main__")
`;
    const result = await productionWorkerProcessModule.execute({ command: "python3", args: ["-c", fakeDetector], captureStdout: true, acceptableExitCodes: [4, 6], signal: new AbortController().signal, deadlineMs: 10000 });
    expect(result.exitCode).toBe(inference ? 6 : 4);
    expect(JSON.parse(result.stdout.toString())).toEqual({ error: inference ? "face inference failed" : "no decoded frames" });
  }
});
