import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { buildClipCutPlan } from "@narriflow/validators";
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
    // A cut clip's Scene Block sequence has since been laid on the edited clock
    // (`layScenesOnEditedClock`); the recorded arguments pin it instead.
    for (const scenario of dubScenarios.filter((candidate) => !(candidate.scenes && candidate.cut && candidate.builder !== "audiogram"))) {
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
        expect(JSON.stringify(current.compileClipCompositionCommand(input))).toBe(JSON.stringify(previous.compileClipCompositionCommand(input)));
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
    expect(graph).toContain(`[${inputs.length - 2}:a]aresample=`);
    expect(graph).not.toContain("[0:a");
  }
});
