import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { buildClipCutPlan, clipLayoutEvidenceSchema } from "@narriflow/validators";
import * as current from "./composition-ffmpeg-adapter";
import { buildClipPreviewArgs } from "./tasks/clip-preview";
import { dubScenarios, planScenario, scenarioProbe } from "./composition-dub-fixture";

const root = resolve(import.meta.dir, "../../..");

async function priorModule(path: string, directory: string) {
  const result = Bun.spawnSync(["git", "show", `742c2c1b0^:${path}`], { cwd: root });
  expect(result.exitCode).toBe(0);
  // Only the entry module is historical. Its dependencies are unchanged by this commit on CFR paths.
  const source = result.stdout.toString().replace(/from\s+"([^"]+)"/g, (_match, specifier: string) => {
    const target = specifier.startsWith(".") ? resolve(root, dirname(path), specifier) : Bun.resolveSync(specifier, resolve(root, dirname(path)));
    return `from ${JSON.stringify(target)}`;
  });
  const output = join(directory, path.replaceAll("/", "-"));
  await writeFile(output, source);
  return import(output);
}

test("CFR render and preview argument arrays remain byte-identical to the commit before the frame grid's seek (742c2c1b0^)", async () => {
  const directory = await mkdtemp(join(tmpdir(), "narriflow-argument-parity-"));
  try {
    const previous = await priorModule("apps/media/src/composition-ffmpeg-adapter.ts", directory);
    const preview = await priorModule("apps/media/src/tasks/clip-preview.ts", directory);
    // A cut clip's picture has since been laid on the edited clock
    // (`layScenesOnEditedClock`) and placed on the output frame grid
    // (`cutFrameGridChain`); the recorded arguments pin it instead.
    for (const scenario of dubScenarios.filter((candidate) => !(candidate.cut && candidate.builder !== "audiogram"))) {
      const plan = planScenario(scenario);
      const schedule = current.compileCompositionPlanAudioSchedule(plan);
      for (const dub of [false, true]) {
        const audio = current.bindCompositionPlanAudioInputs(schedule, {
          ...(scenario.music ? { music: [{ id: "bed", sourceRef: "music:bed", path: "/tmp/music.wav" }] } : {}),
          ...(dub ? { dub: { path: "/tmp/dub.mp3" } } : {}),
        });
        const input = {
          sourcePath: "/tmp/source.mp4", outputPath: "/tmp/output.mp4", startSec: 0, endSec: 6,
          source: scenarioProbe(scenario), plan, targetId: "variant-1", audio,
          ...(scenario.cut ? { cutPlan: buildClipCutPlan([{ startSec: 2, endSec: 3 }], { startSec: 0, endSec: 6 }) } : {}),
          encoder: { preset: "veryfast", crf: "21" },
          assets: { subtitlePath: null, ...(scenario.builder === "broll" ? { broll: { "broll:clip": "/tmp/broll.mp4" } } : {}) },
        };
        // Footage has since moved from the default scaler to lanczos, and the
        // inputs of a mix or a join are first put in one sound format.
        expect(JSON.stringify(current.compileClipCompositionCommand(input)).replaceAll(":flags=lanczos", "").replaceAll(`${current.MIXED_AUDIO_FILTER},`, "")).toBe(JSON.stringify(previous.compileClipCompositionCommand(input)).replaceAll("aresample=48000,aformat=channel_layouts=stereo,", ""));
      }
    }
    for (const hasAudio of [false, true]) {
      const params = { sourcePath: "https://example.com/source.mp4", outputPath: "/tmp/proxy.mp4", hasAudio, windowStartSec: 4.02, windowDurationSec: 3.98, frameRate: { numerator: 30, denominator: 1 }, variableClock: false };
      expect(JSON.stringify(buildClipPreviewArgs(params))).toBe(JSON.stringify(preview.buildClipPreviewArgs(params)));
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("VFR source video stays after music, SFX and dub for both builders with and without cuts", () => {
  for (const builder of ["single", "broll"] as const) for (const cut of [false, true]) {
    const scenario = { builder, cut, scenes: true, music: true };
    const plan = planScenario(scenario);
    const schedule = current.compileCompositionPlanAudioSchedule(plan);
    // Add one SFX placement to the same shared schedule, so its fingerprint remains authoritative.
    const withSfx = { ...schedule, soundEffects: [{ id: "sting", sourceRef: "sfx:sting", activeRange: { startSec: 0, endSec: 1 }, gain: 1 }] };
    const audio = current.bindCompositionPlanAudioInputs(withSfx, {
      music: [{ id: "bed", sourceRef: "music:bed", path: "/tmp/music.wav" }],
      soundEffects: [{ id: "sting", sourceRef: "sfx:sting", path: "/tmp/sfx.wav" }],
      dub: { path: "/tmp/dub.mp3" },
    });
    const args = current.compileClipCompositionCommand({
      sourcePath: "/tmp/source.mp4", outputPath: "/tmp/output.mp4", startSec: 0, endSec: 6,
      gridSeekSec: 3.5,
      source: { ...scenarioProbe(scenario), videoClock: { baseRate: { numerator: 30, denominator: 1 }, averageRate: { numerator: 15, denominator: 1 }, variable: true, packetsSampled: 100, constantRate: { numerator: 15, denominator: 1 }, reason: "variable-timestamps" } },
      plan, targetId: "variant-1", audio,
      ...(cut ? { cutPlan: buildClipCutPlan([{ startSec: 2, endSec: 3 }], { startSec: 0, endSec: 6 }) } : {}),
      encoder: { preset: "veryfast", crf: "21" }, assets: { subtitlePath: null, ...(builder === "broll" ? { broll: { "broll:clip": "/tmp/broll.mp4" } } : {}) },
    });
    const inputs = args.flatMap((arg, i) => arg === "-i" ? [args[i + 1]!] : []);
    expect(inputs.slice(-4)).toEqual(["/tmp/music.wav", "/tmp/sfx.wav", "/tmp/dub.mp3", "/tmp/source.mp4"]);
    // The grid input is read from its resolved seek with true timestamps; input 0 keeps the exact audio seek.
    expect(args.slice(args.lastIndexOf("-i") - 5, args.lastIndexOf("-i"))).toEqual(["-noaccurate_seek", "-ss", "3.500000", "-itsoffset", "3.500000"]);
    const graph = args[args.indexOf("-filter_complex") + 1]!;
    expect(graph).toContain(`[${inputs.length - 1}:v]settb=1/15,fps=15`);
    expect(graph).toContain(`[${inputs.length - 2}:a]${current.MIXED_AUDIO_FILTER},apad`);
    expect(graph).not.toContain("[0:a");
  }
});

/** Layout Evidence of the fixture source: one scene of two faces, or three scenes of one, two and one face that switch halfway between frames. */
function layoutEvidence(sceneSubjects: readonly number[]) {
  const boundaries = sceneSubjects.length === 1 ? [0, 12] : [0, 44.5 / 30, 120.5 / 30, 12];
  const face = (id: string, cx: number) => ({ id, cx, cy: 0.4, h: 0.3, presence: 1, speechShare: null, track: [] });
  return clipLayoutEvidenceSchema.parse({
    version: 2, engine: "scene-evidence-v3", sourceIdentity: "source:key", analyzedAtISO: "2026-12-21T00:00:00.000Z",
    rangeStartSec: 0, rangeEndSec: 12, sourceWidth: 1920, sourceHeight: 1080, facecam: null, contentMotion: "static",
    scenes: sceneSubjects.map((subjects, index) => ({
      startSec: boundaries[index], endSec: boundaries[index + 1], group: false, facecam: false, dividers: [],
      subjects: subjects === 1 ? [face("solo", 0.5)] : [face("left", 0.25), face("right", 0.75)],
    })),
  });
}

test("a cut render places its whole picture on the output frame grid at every exit of the video graph; an uncut one does not", () => {
  const layouts = { "no evidence": null, "one split scene": [2], "three camera scenes": [1, 2, 1] } as const;
  const exits = new Set<string>();
  for (const builder of ["single", "broll"] as const) for (const scenes of [false, true]) for (const [layoutName, subjects] of Object.entries(layouts)) for (const cut of [false, true]) {
    const scenario = { builder, scenes, cut };
    const plan = planScenario(scenario, subjects ? layoutEvidence(subjects) : null);
    const args = current.compileClipCompositionCommand({
      sourcePath: "/tmp/source.mp4", outputPath: "/tmp/output.mp4", startSec: 0, endSec: 6,
      source: scenarioProbe(scenario), plan, targetId: "variant-1",
      audio: current.bindCompositionPlanAudioInputs(current.compileCompositionPlanAudioSchedule(plan), {}),
      ...(cut ? { cutPlan: buildClipCutPlan([{ startSec: 2, endSec: 3 }], { startSec: 0, endSec: 6 }) } : {}),
      encoder: { preset: "veryfast", crf: "21" },
      assets: { subtitlePath: null, ...(builder === "broll" ? { broll: { "broll:clip": "/tmp/broll.mp4" } } : {}) },
    });
    const graph = args[args.indexOf("-filter_complex") + 1]!;
    const label = `${builder} ${scenes ? "with" : "without"} a Scene Block, ${layoutName}, ${cut ? "cut" : "uncut"}`;
    if (!cut) {
      expect({ label, grid: graph.includes("start_time=0:round=near") }).toEqual({ label, grid: false });
      continue;
    }
    // The chain is the last filter before the composed picture's label, and appears nowhere else.
    const chain = current.cutFrameGridChain({ numerator: 30, denominator: 1 }, plan.editedDurationSec);
    expect(chain).toBe(`fps=30/1:start_time=0:round=near,tpad=stop_mode=clone:stop=1,trim=end_frame=${scenes ? 180 : 150}`);
    const exit = `${chain}${builder === "broll" ? "[stage0]" : "[composition_base]"}`;
    expect({ label, exits: graph.split(exit).length - 1, chains: graph.split("start_time=0:round=near").length - 1 }).toEqual({ label, exits: 1, chains: 1 });
    exits.add(
      builder === "broll" ? "b-roll overlay"
      : scenes ? "Scene Block sequence"
      : graph.includes("[composition_scene_lengths]") ? "camera scenes on the edited clock"
      : graph.includes("[composition_source_clock]") ? "one scene" : "static crop",
    );
  }
  expect([...exits].sort()).toEqual(["Scene Block sequence", "b-roll overlay", "camera scenes on the edited clock", "one scene", "static crop"]);
});
