import { expect, test } from "bun:test";
import { compileClipCompositionCommand } from "../composition-ffmpeg-adapter";
import { sourceFrameGridFilter } from "../source-frame-grid";
import { cutClipVideo } from "./editor-package.fixtures";
import { dialogueAudio, dialoguePartArgs, picturePartArgs, sourceArgs, stemArgs, stemAudio } from "./media-files";

const clip = cutClipVideo({ source: "/w/source.mp4", subtitles: "/w/captions.ass", text: "/w/text.ass" });
const { audio } = clip.video;
const graphs = (args: string[]) => args.filter((_, index) => args[index - 1] === "-filter_complex");

test("uncompressed sound changes only the audio encoder", () => {
  const silent = { ...audio, music: [], soundEffects: [] };
  const variants = [clip.video, { ...clip.video, audio: silent }, { ...clip.video, cutPlan: null }, { ...clip.video, cutPlan: null, audio: silent }];
  for (const video of variants) {
    const aac = compileClipCompositionCommand({ ...video, outputPath: "/w/out.mov" });
    const pcm = compileClipCompositionCommand({ ...video, outputPath: "/w/out.mov", audioEncoder: "pcm" });
    const at = aac.indexOf("aac");
    expect(aac.slice(at - 1, at + 3)).toEqual(["-c:a", "aac", "-b:a", "128k"]);
    expect(pcm).toEqual([...aac.slice(0, at - 1), "-c:a", "pcm_f32le", ...aac.slice(at + 3)]);
    expect(compileClipCompositionCommand({ ...video, outputPath: "/w/out.mov", audioEncoder: "aac" })).toEqual(aac);
  }
});

test("each stem keeps its own sounds, and together they are the whole mix", () => {
  expect(dialogueAudio(audio)).toEqual({ ...audio, music: [], soundEffects: [] });
  const music = stemAudio(audio, "music"), effects = stemAudio(audio, "soundEffects");
  expect(music).toEqual({ ...audio, source: { ...audio.source, available: false }, censors: [], soundEffects: [] });
  expect(effects).toEqual({ ...audio, source: { ...audio.source, available: false }, censors: [], music: [] });
  // The ducking under speech and the clip's own fades stay.
  expect(music.music[0]!.ducking).toEqual(audio.music[0]!.ducking);
  expect(effects.outputFades).toEqual(audio.outputFades);
});

const DUCKING = "volume='if(between(t,0.9000,1.0000),(1.0000+(t-0.9000)/0.1000*(-0.7000)),if(between(t,1.0000,2.0000),0.3000,if(between(t,2.0000,2.2000),(0.3000+(t-2.0000)/0.2000*(0.7000)),1)))':eval=frame";
const CLIP_FADES = "afade=t=in:st=0:d=0.040,afade=t=out:st=5.880:d=0.120[outa]";
const entry = (index: number, layout = "stereo") => `;[outa]aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=${layout},asetpts=N/SR/TB,apad[entry${index}]`;

test("the music stem places each block in its own graph, as the mix does", () => {
  expect(stemArgs({ audio, stem: "music", channels: 2, clipDurationSec: 6, durationSec: 6.006, outputPath: "/w/music.wav" })).toEqual([
    "-y", "-stream_loop", "-1", "-i", "/assets/music-0.mp3", "-stream_loop", "-1", "-i", "/assets/music-1.mp3",
    "-filter_complex", `[0:a]atrim=start=0.000:duration=3.000,asetpts=PTS-STARTPTS,volume=0.500,afade=t=in:st=0:d=0.500,apad,atrim=duration=6.000,${DUCKING}[music0a];[music0a]${CLIP_FADES}${entry(0)}`,
    "-filter_complex", `[1:a]atrim=start=0.000:duration=3.000,asetpts=PTS-STARTPTS,volume=0.500,afade=t=in:st=0:d=0.500,adelay=3000:all=1,asetpts=N/SR/TB,apad,atrim=duration=6.000,${DUCKING}[music0a];[music0a]${CLIP_FADES}${entry(1)}`,
    "-filter_complex", "[entry0][entry1]amix=inputs=2:duration=first:dropout_transition=0:normalize=0,aformat=sample_fmts=fltp:channel_layouts=stereo[stem]",
    "-map", "[stem]", "-t", "6.006000", "-ar", "48000", "-c:a", "pcm_f32le", "/w/music.wav",
  ]);
});

test("the sound effects stem follows a mono mix, at full level on both sides", () => {
  const args = stemArgs({ audio, stem: "soundEffects", channels: 1, clipDurationSec: 6, durationSec: 6, outputPath: "/w/sfx.wav" });
  expect(args.slice(0, 5)).toEqual(["-y", "-i", "/assets/effect-0.wav", "-i", "/assets/effect-1.wav"]);
  expect(graphs(args)).toEqual([
    `[0:a]adelay=2000:all=1,volume=0.600,atrim=duration=3.000,apad,atrim=duration=6.000,asetpts=PTS-STARTPTS[sfx0a];[sfx0a]${CLIP_FADES}${entry(0, "mono")}`,
    `[1:a]adelay=4500:all=1,volume=0.600,atrim=duration=5.500,apad,atrim=duration=6.000,asetpts=PTS-STARTPTS[sfx0a];[sfx0a]${CLIP_FADES}${entry(1, "mono")}`,
    "[entry0][entry1]amix=inputs=2:duration=first:dropout_transition=0:normalize=0,aformat=sample_fmts=fltp:channel_layouts=mono,pan=stereo|c0=c0|c1=c0[stem]",
  ]);
});

test("a stem with one sound needs no mixing step", () => {
  const one = { ...audio, soundEffects: audio.soundEffects.slice(0, 1) };
  expect(graphs(stemArgs({ audio: one, stem: "soundEffects", channels: 2, clipDurationSec: 6, durationSec: 6, outputPath: "/w/sfx.wav" })).at(-1)).toBe("[entry0]aformat=sample_fmts=fltp:channel_layouts=stereo[stem]");
});

test("the picture keeps its encoded frames, and the dialogue lasts as long as the picture", () => {
  expect(picturePartArgs("/w/stage.mov", "/w/picture.mp4")).toEqual(["-y", "-i", "/w/stage.mov", "-map", "0:v:0", "-c:v", "copy", "-an", "-movflags", "+faststart", "/w/picture.mp4"]);
  expect(dialoguePartArgs({ stagePath: "/w/stage.mov", channels: 2, durationSec: 6.006, outputPath: "/w/dialogue.wav" }))
    .toEqual(["-y", "-i", "/w/stage.mov", "-map", "0:a:0", "-vn", "-af", "aformat=sample_fmts=fltp:channel_layouts=stereo,apad", "-t", "6.006000", "-ar", "48000", "-c:a", "pcm_f32le", "/w/dialogue.wav"]);
});

test("the original footage is cut from its window at the timeline's rate, with sound only when it has some", () => {
  const input = { sourcePath: "/w/source.mp4", window: clip.source, frameRate: clip.frameRate, encoder: clip.video.encoder, outputPath: "/w/out.mp4" };
  const args = sourceArgs({ ...input, source: clip.video.source });
  expect(args.slice(0, 7)).toEqual(["-y", "-ss", "10.003367", "-t", "49.983267", "-i", "/w/source.mp4"]);
  expect(args[args.indexOf("-vf") + 1]).toBe("fps=30000/1001:start_time=0,scale=1920:1080,setsar=1");
  expect(args[args.indexOf("-frames:v") + 1]).toBe("1498");
  expect(args).toContain("0:a:0");
  expect(sourceArgs({ ...input, source: { ...clip.video.source, hasAudio: false } }).join(" ")).not.toMatch(/0:a:0|-c:a/);
});

test("footage with an uneven rate goes through the render's frame grid, on its own input", () => {
  const rate = { numerator: 30, denominator: 1 };
  const args = sourceArgs({ sourcePath: "/w/source.mp4", window: { ...clip.source, startSec: 10.02 }, gridSeekSec: 9.02, frameRate: rate, encoder: clip.video.encoder, outputPath: "/w/out.mp4",
    source: { ...clip.video.source, videoClock: { ...clip.video.source.videoClock!, constantRate: rate } } });
  expect(args.slice(0, 18)).toEqual(["-y", "-ss", "10.020000", "-t", "49.933333", "-i", "/w/source.mp4", "-noaccurate_seek", "-ss", "9.020000", "-itsoffset", "9.020000", "-i", "/w/source.mp4", "-map", "1:v:0", "-map", "0:a:0"]);
  expect(args[args.indexOf("-vf") + 1]).toBe(`${sourceFrameGridFilter(rate, 10.02)},scale=1920:1080,setsar=1`);
});
