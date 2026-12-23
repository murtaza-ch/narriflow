import type { FrameRate } from "@narriflow/validators";
import { type BoundCompositionAudioRenderRequest, buildAudioMixFilter, type CompositionEncoder, httpSourceInputArgs } from "../composition-ffmpeg-adapter";
import { hdrColorOf, hdrToSdrChain } from "../hdr-to-sdr";
import { sourceFrameGridFilter, sourceFrameGridInputArgs } from "../source-frame-grid";
import type { WorkerMediaInspection } from "../worker-process";
import type { SourceWindow } from "./manifest";

const rateText = (rate: FrameRate) => `${rate.numerator}/${rate.denominator}`;
/** Floating point: a stem can be louder than full scale where the whole mix is not, and must not clip on its own. */
export const SOUND_CODEC = "pcm_f32le";
const WAV = ["-ar", "48000", "-c:a", SOUND_CODEC];

/** Files the stems read: 1 for a mono mix, else 2. FFmpeg gives a mix the channels of its first input. */
export type MixChannels = 1 | 2;

/**
 * The mix's own channel layout, delivered as stereo. A mono mix plays at full level from both sides; FFmpeg's own
 * mono-to-stereo step would make it 3 dB quieter than the video.
 */
function stereoOf(channels: MixChannels): string {
  return channels === 1 ? "aformat=sample_fmts=fltp:channel_layouts=mono,pan=stereo|c0=c0|c1=c0" : "aformat=sample_fmts=fltp:channel_layouts=stereo";
}

/** The dialogue path of the bound mix: everything but its music and sound effects. */
export function dialogueAudio(audio: BoundCompositionAudioRenderRequest): BoundCompositionAudioRenderRequest {
  return { ...audio, music: [], soundEffects: [] };
}

/** Only the music, or only the sound effects. The clip's fades and the ducking stay: the stems add up to the mix. */
export function stemAudio(audio: BoundCompositionAudioRenderRequest, stem: "music" | "soundEffects"): BoundCompositionAudioRenderRequest {
  return {
    ...audio,
    source: { ...audio.source, available: false },
    censors: [],
    music: stem === "music" ? audio.music : [],
    soundEffects: stem === "soundEffects" ? audio.soundEffects : [],
  };
}

/** The picture without its sound: the same encoded frames. */
export function picturePartArgs(stagePath: string, outputPath: string): string[] {
  return ["-y", "-i", stagePath, "-map", "0:v:0", "-c:v", "copy", "-an", "-movflags", "+faststart", outputPath];
}

/** Every sound file lasts as long as the picture, in whole frames. */
export function dialoguePartArgs(input: { stagePath: string; channels: MixChannels; durationSec: number; outputPath: string }): string[] {
  return ["-y", "-i", input.stagePath, "-map", "0:a:0", "-vn", "-af", `${stereoOf(input.channels)},apad`, "-t", input.durationSec.toFixed(6), ...WAV, input.outputPath];
}

export function stemArgs(input: {
  audio: BoundCompositionAudioRenderRequest;
  stem: "music" | "soundEffects";
  channels: MixChannels;
  clipDurationSec: number;
  durationSec: number;
  outputPath: string;
}): string[] {
  const audio = stemAudio(input.audio, input.stem);
  const layout = `aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=${input.channels === 1 ? "mono" : "stereo"}`;
  // One graph for each entry. In a graph with several inputs `adelay` can be asked for sound before its own input has
  // any, and then it drops the delay: the entry plays at the start of the clip.
  const entries = audio[input.stem].map((entry, index) => buildAudioMixFilter({
    audio: { ...audio, [input.stem]: [entry] },
    clipDurationSec: input.clipDurationSec,
    musicInputIndexes: input.stem === "music" ? [index] : [],
    sfxInputIndexes: input.stem === "soundEffects" ? [index] : [],
    // A looped MP3 leaves a small time gap at each join. The video's mix plays the samples back to back, so this does
    // too, and the silence after them is added here: FFmpeg ends the next graph early otherwise.
  }) + `;[outa]${layout},asetpts=N/SR/TB,apad[entry${index}]`);
  const labels = entries.map((_, index) => `[entry${index}]`).join("");
  const mix = entries.length > 1 ? `amix=inputs=${entries.length}:duration=first:dropout_transition=0:normalize=0,` : "";
  return [
    "-y",
    // Music loops past its end, as in the video.
    ...audio[input.stem].flatMap((entry) => [...(input.stem === "music" ? ["-stream_loop", "-1"] : []), "-i", entry.path]),
    ...entries.flatMap((graph) => ["-filter_complex", graph]),
    "-filter_complex", `${labels}${mix}${stereoOf(input.channels)}[stem]`,
    "-map", "[stem]", "-t", input.durationSec.toFixed(6), ...WAV, input.outputPath,
  ];
}

/**
 * The original footage around the clip at the timeline's rate, upright, in standard colour. Footage with an uneven
 * rate goes through the render's own frame grid, so each frame here is the one the video shows at that moment.
 */
export function sourceArgs(input: {
  sourcePath: string;
  source: WorkerMediaInspection;
  window: SourceWindow;
  /** Where the grid of an uneven source starts decoding (`resolveSourceFrameGridSeek`). */
  gridSeekSec?: number;
  frameRate: FrameRate;
  encoder: Pick<CompositionEncoder, "preset">;
  outputPath: string;
}): string[] {
  const { window, frameRate } = input;
  const hdr = hdrColorOf(input.source);
  const fps = frameRate.numerator / frameRate.denominator;
  const grid = input.source.videoClock?.constantRate;
  const opened = httpSourceInputArgs(input.sourcePath);
  const clock = grid ? sourceFrameGridFilter(grid, window.startSec) : `fps=${rateText(frameRate)}:start_time=0`;
  return [
    "-y", ...opened, "-ss", window.startSec.toFixed(6), "-t", (window.frames / fps).toFixed(6), "-i", input.sourcePath,
    // The grid reads the picture from its own input; the sound keeps the exact seek.
    ...(grid ? [...opened, ...sourceFrameGridInputArgs(input.gridSeekSec ?? 0), "-i", input.sourcePath] : []),
    "-map", grid ? "1:v:0" : "0:v:0", ...(input.source.hasAudio ? ["-map", "0:a:0"] : []),
    "-vf", `${hdr ? `${hdrToSdrChain(hdr)},` : ""}${clock},scale=${window.width}:${window.height},setsar=1`,
    "-frames:v", String(window.frames),
    // A keyframe every second keeps scrubbing smooth in an editor.
    "-c:v", "libx264", "-preset", input.encoder.preset, "-crf", "18", "-g", String(Math.max(1, Math.round(fps))), "-pix_fmt", "yuv420p", "-r", rateText(frameRate),
    ...(input.source.hasAudio ? ["-af", "aresample=async=1:first_pts=0", "-ar", "48000", "-ac", "2", "-c:a", "aac", "-b:a", "192k"] : []),
    "-movflags", "+faststart", input.outputPath,
  ];
}
