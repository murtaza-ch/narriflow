import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type BoundCompositionAudioRenderRequest, buildAudioMixFilter, MIXED_AUDIO } from "./composition-ffmpeg-adapter";
import { productionWorkerProcessModule as worker } from "./worker-process";

/** The mix on real files: its format never depends on which files are in it, and every effect plays at its own time. */

const CLIP_SEC = 5;
const TONES = { voice: 300, music: 110, sfx: 900, beep: 1500 } as const;
const GAIN = { voice: 0.25, music: 0.15, sfx: 0.3, beep: 0.2 } as const;
type Sound = keyof typeof TONES;
let root = "";

const ffmpeg = async (args: string[]) =>
  (await worker.execute({ command: "ffmpeg", args: ["-hide_banner", "-loglevel", "error", "-y", ...args], signal: new AbortController().signal, deadlineMs: 60_000, captureStdout: true })).stdout;
const file = (sound: Sound, channels: 1 | 2) => join(root, `${sound}-${channels}.wav`);

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "narriflow-mix-format-"));
  for (const [sound, rate, seconds] of [["voice", 48_000, 5], ["music", 44_100, 2], ["sfx", 44_100, 0.3]] as const) {
    const wave = `${GAIN[sound]}*sin(2*PI*${TONES[sound]}*t)`;
    await ffmpeg(["-f", "lavfi", "-i", `aevalsrc='${wave}':s=${rate}:d=${seconds}`, file(sound, 1)]);
    // The stereo file holds its sound on the left only, so a mix folded to mono shows.
    await ffmpeg(["-f", "lavfi", "-i", `aevalsrc='${wave}|0':s=${rate}:d=${seconds}`, file(sound, 2)]);
  }
});
afterAll(() => rm(root, { recursive: true, force: true }));

async function mix(input: { voice?: 1 | 2; music?: 1 | 2; sfx?: 1 | 2; sfxAt?: number[]; beep?: boolean }) {
  const audio = {
    source: { available: input.voice !== undefined, gain: 1, muted: false },
    censors: input.beep ? [{ treatment: "beep", startSec: 4, endSec: 4.5, frequencyHz: TONES.beep, gain: GAIN.beep, fadeInSec: 0.01, fadeOutSec: 0.01 }] : [],
    outputFades: { fadeIn: { startSec: 0, endSec: 0.04 }, fadeOut: { startSec: CLIP_SEC - 0.12, endSec: CLIP_SEC } },
    music: input.music ? [{ activeRange: { startSec: 0, endSec: CLIP_SEC }, gain: 1, sourceStartSec: 0, fades: { fadeIn: { startSec: 0, endSec: 0 }, fadeOut: { startSec: CLIP_SEC, endSec: CLIP_SEC } }, ducking: { enabled: false, windows: [] } }] : [],
    soundEffects: input.sfx ? (input.sfxAt ?? [2]).map((startSec) => ({ activeRange: { startSec, endSec: startSec + 0.3 }, gain: 1 })) : [],
  } as unknown as BoundCompositionAudioRenderRequest;
  const inputs: string[][] = input.voice ? [["-i", file("voice", input.voice)]] : [];
  const add = (args: string[]) => inputs.push(args) - 1;
  const musicInputIndexes = audio.music.map(() => add(["-stream_loop", "-1", "-i", file("music", input.music!)]));
  const sfxInputIndexes = audio.soundEffects.map(() => add(["-i", file("sfx", input.sfx!)]));
  const graph = buildAudioMixFilter({ audio, clipDurationSec: CLIP_SEC, musicInputIndexes, sfxInputIndexes });
  const wav = await ffmpeg([...inputs.flat(), "-filter_complex", graph, "-map", "[outa]", "-c:a", "pcm_f32le", "-f", "wav", "-"]);
  const channels = wav.readUInt16LE(22), rate = wav.readUInt32LE(24), data = wav.indexOf("data") + 8;
  const samples = new Float32Array(wav.buffer.slice(wav.byteOffset + data, wav.byteOffset + data + 4 * Math.floor((wav.length - data) / 4)));
  /** How loud one sound is on one side between two times. */
  const level = (sound: Sound, side: 0 | 1, from: number, to: number) => {
    let cos = 0, sin = 0, count = 0;
    for (let index = Math.round(from * rate); index < to * rate; index++, count++) {
      const value = samples[index * channels + side] ?? 0, phase = (2 * Math.PI * TONES[sound] * index) / rate;
      cos += value * Math.cos(phase);
      sin += value * Math.sin(phase);
    }
    return (2 * Math.hypot(cos, sin)) / count;
  };
  return { format: { sampleRate: rate, channels }, seconds: samples.length / channels / rate, level };
}

describe("the format of a mix", () => {
  const cases = [1, 2].flatMap((voice) => [undefined, 1, 2].flatMap((music) => [undefined, 1, 2].flatMap((sfx) => [false, true].map((beep) => ({ voice, music, sfx, beep })))))
    .filter(({ music, sfx, beep }) => music || sfx || beep) as { voice: 1 | 2; music?: 1 | 2; sfx?: 1 | 2; beep: boolean }[];

  test.each([...cases, { music: 1 as const }, { sfx: 1 as const }].map((input) => [JSON.stringify(input), input] as const))("%s is stereo, and every sound keeps its level", async (_name, input) => {
    const made = await mix(input);
    expect(made.format).toEqual({ ...MIXED_AUDIO });
    expect(made.seconds).toBeCloseTo(CLIP_SEC, 1);
    const spans = { voice: [2.02, 2.27], music: [2.02, 2.27], sfx: [2.02, 2.27], beep: [4.05, 4.45] } as const;
    for (const sound of ["voice", "music", "sfx", "beep"] as const) {
      const channels = sound === "beep" ? (input as { beep?: boolean }).beep && 1 : (input as Partial<Record<Sound, 1 | 2>>)[sound];
      const [from, to] = spans[sound];
      // A mono sound plays at full level on both sides; a stereo one keeps its sides apart.
      expect(made.level(sound, 0, from, to)).toBeCloseTo(channels ? GAIN[sound] : 0, 1.5);
      expect(made.level(sound, 1, from, to)).toBeCloseTo(channels === 1 ? GAIN[sound] : 0, 1.5);
    }
  });
});

test("several sound effects each play at their own time, on every run", async () => {
  const at = [1, 2, 3, 4];
  for (let run = 0; run < 12; run++) {
    const made = await mix({ ...(run % 2 ? { voice: 2 as const } : {}), sfx: 2, sfxAt: at });
    const heard = Array.from({ length: CLIP_SEC }, (_, second) => made.level("sfx", 0, second + 0.05, second + 0.25) > 0.2);
    expect(heard).toEqual([false, true, true, true, true]);
    expect(made.seconds).toBeCloseTo(CLIP_SEC, 1);
  }
});
