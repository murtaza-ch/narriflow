import type { FrameRate } from "@narriflow/validators";
import { type BoundCompositionAudioRenderRequest, buildAudioMixFilter, type CompositionEncoder, httpSourceInputArgs, MIXED_AUDIO, MIXED_AUDIO_FILTER } from "../composition-ffmpeg-adapter";
import { hdrColorOf, hdrToSdrChain } from "../hdr-to-sdr";
import { sourceFrameGridFilter, sourceFrameGridInputArgs } from "../source-frame-grid";
import type { WorkerMediaInspection } from "../worker-process";
import type { SourceWindow } from "./manifest";

const rateText = (rate: FrameRate) => `${rate.numerator}/${rate.denominator}`;
/** Floating point: a stem can be louder than full scale where the whole mix is not, and must not clip on its own. */
export const SOUND_CODEC = "pcm_f32le";
const WAV = ["-ar", String(MIXED_AUDIO.sampleRate), "-c:a", SOUND_CODEC];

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

/** The stage's dialogue as the mix plays it. Every sound file lasts as long as the picture, in whole frames. */
export function dialoguePartArgs(input: { stagePath: string; durationSec: number; outputPath: string }): string[] {
  return ["-y", "-i", input.stagePath, "-map", "0:a:0", "-vn", "-af", `${MIXED_AUDIO_FILTER},apad`, "-t", input.durationSec.toFixed(6), ...WAV, input.outputPath];
}

/** The video's own mix with only one kind of sound in it. */
export function stemArgs(input: {
  audio: BoundCompositionAudioRenderRequest;
  stem: "music" | "soundEffects";
  clipDurationSec: number;
  durationSec: number;
  outputPath: string;
}): string[] {
  const audio = stemAudio(input.audio, input.stem);
  const music = input.stem === "music";
  const indexes = audio[input.stem].map((_, index) => index);
  const mix = buildAudioMixFilter({ audio, clipDurationSec: input.clipDurationSec, musicInputIndexes: music ? indexes : [], sfxInputIndexes: music ? [] : indexes });
  return [
    "-y",
    // Music loops past its end, as in the video.
    ...audio[input.stem].flatMap((sound) => [...(music ? ["-stream_loop", "-1"] : []), "-i", sound.path]),
    // A looped MP3 leaves a small time gap at each join. The video plays its samples back to back, so this does too.
    "-filter_complex", `${mix};[outa]asetpts=N/SR/TB,apad[stem]`,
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
