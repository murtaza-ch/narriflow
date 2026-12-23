
import { type WorkerProcessModule } from "../worker-process";

export const DUBBING_FFMPEG_TIMEOUT_MS = 10 * 60 * 1000;
export const DUBBING_PROBE_TIMEOUT_MS = 30_000;

export async function probeDubbedMediaDuration(
  workerProcess: WorkerProcessModule,
  signal: AbortSignal,
  filePath: string,
  localOnly = false,
): Promise<number | null> {
  return (
    await workerProcess.inspectMedia({
      sourcePath: filePath,
      signal,
      deadlineMs: DUBBING_PROBE_TIMEOUT_MS,
      ...(localOnly ? { localOnly: true } : {}),
    })
  ).durationSec;
}

/** Sample rate of trimmed dub clips and the mixed dub audio. */
export const DUB_AUDIO_SAMPLE_RATE = 24_000;
/** Mono 16-bit samples at that rate, as a WAV file. */
export function dubWav(pcm: Uint8Array): Buffer {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);header.writeUInt32LE(36 + pcm.byteLength, 4);header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);header.writeUInt16LE(1, 20);header.writeUInt16LE(1, 22);
  header.writeUInt32LE(DUB_AUDIO_SAMPLE_RATE, 24);header.writeUInt32LE(DUB_AUDIO_SAMPLE_RATE * 2, 28);
  header.writeUInt16LE(2, 32);header.writeUInt16LE(16, 34);header.write("data", 36);header.writeUInt32LE(pcm.byteLength, 40);
  return Buffer.concat([header, pcm]);
}
const DUB_TRIM_EDGE_SEC = 0.05;
/** The level every line is brought to: about -16 LUFS once mixed, what social platforms expect. The voices themselves
 * come 5 to 15 dB below it, Coral the quietest, and drift by a few dB from line to line. */
const DUB_SPEAKING_LEVEL_DB = -17, DUB_GAIN_MAX_DB = 20;
/** Taken after that gain, so a quiet voice keeps its first consonant and a raised one loses its room tone. */
const DUB_TRIM_THRESHOLD = "-42dB";
const LEVEL_WINDOW_BYTES = DUB_AUDIO_SAMPLE_RATE / 50 * 2;

/** The gain that brings one take's speech, without its pauses, to the speaking level. */
export function dubGainDb(pcm: Uint8Array): number {
  const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength), powers: number[] = [];
  for (let start = 0; start + LEVEL_WINDOW_BYTES <= pcm.byteLength; start += LEVEL_WINDOW_BYTES) {
    let sum = 0;
    for (let at = start; at < start + LEVEL_WINDOW_BYTES; at += 2) sum += (view.getInt16(at, true) / 32_768) ** 2;
    powers.push(sum / (LEVEL_WINDOW_BYTES / 2));
  }
  const loudest = powers.reduce((most, power) => Math.max(most, power), 0);
  if (loudest === 0) return 0;
  // Within 26 dB of the loudest moment is speech.
  const speech = powers.filter((power) => power > loudest * 0.0025);
  const level = 10 * Math.log10(speech.reduce((sum, power) => sum + power, 0) / speech.length);
  return Math.min(DUB_GAIN_MAX_DB, DUB_SPEAKING_LEVEL_DB - level);
}

const localOnlyArgs = (localOnly: boolean | undefined) =>
  localOnly ? ["-protocol_whitelist", "file,pipe"] : [];

/** Removes leading and trailing silence but keeps ~50 ms at each edge; interior pauses stay. */
export const DUB_TRIM_FILTER = (() => {
  const strip = `silenceremove=start_periods=1:start_threshold=${DUB_TRIM_THRESHOLD}:start_silence=${DUB_TRIM_EDGE_SEC}`;
  return `${strip},areverse,${strip},areverse`;
})();

export function buildTrimDubClipArgs(params: {
  inputPath: string;
  outputPath: string;
  gainDb: number;
  localOnly?: boolean;
}): string[] {
  return [
    "-y",
    ...localOnlyArgs(params.localOnly),
    "-i",
    params.inputPath,
    "-vn",
    "-af",
    // The limiter only catches the few peaks the gain would clip.
    `volume=${params.gainDb.toFixed(2)}dB,alimiter=limit=0.84:level=false,${DUB_TRIM_FILTER}`,
    "-ac",
    "1",
    "-ar",
    String(DUB_AUDIO_SAMPLE_RATE),
    "-c:a",
    "pcm_s16le",
    params.outputPath,
  ];
}

export async function trimDubClip(params: {
  workerProcess: WorkerProcessModule;
  signal: AbortSignal;
  inputPath: string;
  outputPath: string;
  gainDb: number;
  localOnly?: boolean;
}) {
  await params.workerProcess.execute({
    command: "ffmpeg",
    args: buildTrimDubClipArgs(params),
    signal: params.signal,
    deadlineMs: DUBBING_FFMPEG_TIMEOUT_MS,
  });
}

export type DubMixClip = { path: string; startSec: number; tempo: number };

const seconds = (value: number) => value.toFixed(6).replace(/\.?0+$/u, "");

/** One clip: atempo (only when sped up) then adelay to its start on every channel. */
export function dubClipFilter(clip: DubMixClip, index: number): string {
  const steps = [
    `aresample=${DUB_AUDIO_SAMPLE_RATE}`,
    "aformat=sample_fmts=fltp:channel_layouts=mono",
  ];
  if (clip.tempo > 1) steps.push(`atempo=${seconds(clip.tempo)}`);
  steps.push(`adelay=${Math.max(0, Math.round(clip.startSec * 1000))}:all=1`);
  return `[${index}:a]${steps.join(",")}[c${index}]`;
}

export function buildMixDubAudioArgs(params: {
  clips: DubMixClip[];
  editedDurationSec: number;
  outputPath: string;
  localOnly?: boolean;
}): string[] {
  const { clips, editedDurationSec } = params;
  if (clips.length === 0) throw new Error("dub_mix_no_clips");
  const labels = clips.map((_, index) => `[c${index}]`).join("");
  const duration = seconds(editedDurationSec);
  // A silent bed as long as the clip keeps the mix open to the edited duration.
  // Padding after amix instead is unreliable: ffmpeg ends the output at the last
  // narration in about one run in seven, shortening the dub.
  const graph = [
    ...clips.map(dubClipFilter),
    `anullsrc=r=${DUB_AUDIO_SAMPLE_RATE}:cl=mono,atrim=duration=${duration}[bed]`,
    `${labels}[bed]amix=inputs=${clips.length + 1}:normalize=0:dropout_transition=0:duration=longest,atrim=end=${duration}[mix]`,
  ].join(";");
  return [
    "-y",
    ...clips.flatMap((clip) => [...localOnlyArgs(params.localOnly), "-i", clip.path]),
    "-filter_complex",
    graph,
    "-map",
    "[mix]",
    "-c:a",
    "libmp3lame",
    "-ac",
    "1",
    "-ar",
    String(DUB_AUDIO_SAMPLE_RATE),
    "-b:a",
    "96k",
    params.outputPath,
  ];
}

export async function mixDubAudio(params: {
  workerProcess: WorkerProcessModule;
  signal: AbortSignal;
  clips: DubMixClip[];
  editedDurationSec: number;
  outputPath: string;
  localOnly?: boolean;
}) {
  await params.workerProcess.execute({
    command: "ffmpeg",
    args: buildMixDubAudioArgs(params),
    signal: params.signal,
    deadlineMs: DUBBING_FFMPEG_TIMEOUT_MS,
  });
}
