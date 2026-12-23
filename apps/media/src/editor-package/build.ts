import { mkdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type ClipCompositionPlan, formatSubtitles } from "@narriflow/composition-plan";
import type { CaptionCue } from "@narriflow/composition-plan";
import { EDITOR_PACKAGE_MAX_BYTES } from "@narriflow/validators";
import { WorkflowFailure } from "@narriflow/services/workflow-attempt-contract";
import { type ClipCompositionCommandInput, compileClipCompositionCommand, httpSourceInputArgs, type MotionGraphicStage, renderOutputFrameRate } from "../composition-ffmpeg-adapter";
import { compositionOutputExpectation, type RenderOutputExpectation, type ValidatedRenderResult } from "../render-output-validation";
import { resolveSourceFrameGridSeek } from "../source-frame-grid";
import type { WorkerProcessModule } from "../worker-process";
import { writePackageArchive } from "./archive";
import { HOW_TO_FILE_NAME, howToOpenText, TIMELINE_FILE_NAME } from "./how-to-open";
import { MAX_FILE_BYTES, tooLarge } from "./limits";
import {
  buildEditorPackageManifest, DIALOGUE_PATH, type EditorPackageManifest, type EditorPackagePiece, manifestMediaPaths, MUSIC_PATH, packageTarget,
  PICTURE_PATH, pictureLayers, planWithLayers, SFX_PATH, SOURCE_PATH, sourceWindow, SUBTITLES_PATH,
} from "./manifest";
import { dialogueAudio, dialoguePartArgs, type MixChannels, picturePartArgs, SOUND_CODEC, sourceArgs, stemArgs } from "./media-files";
import { type PieceColor, pieceColor, pieceCommand, type PieceStage } from "./pieces";
import { editorPackageXml } from "./xmeml";

/** The percent done when each stage ends; the upload is the rest. */
const PROGRESS = { picture: 35, pictureCheck: 40, source: 50, sound: 53, pieces: 88, archive: 95 } as const;
const PIECES_AT_ONCE = 4;
const PROBE_DEADLINE_MS = 60_000;

type GlyphRecovery = (codePoints: ReadonlySet<number>) => Promise<void>;

/** What the render attempt lends the package: its plan and assets, its script compilers and its FFmpeg runner. */
export interface EditorPackageInput {
  readonly title: string;
  readonly outputPath: string;
  readonly directory: string;
  /** The exported video's own command input: the plan, the bound sound, the assets and the encoder. */
  readonly video: Omit<ClipCompositionCommandInput, "outputPath" | "audioEncoder">;
  readonly hasHdrAssets: boolean;
  readonly captionCues: readonly CaptionCue[];
  /** Each writes the script of one target; `omit` leaves out code points no font draws. */
  compileCaptions(omit: ReadonlySet<number>): string;
  /** One title alone, in the font the whole clip gives it. */
  compileText(layerId: string, omit: ReadonlySet<number>): string;
  /** Writes the graphic's scripts under `name` and binds its images. */
  prepareGraphics(plan: ClipCompositionPlan, omit: ReadonlySet<number>, name: string): Promise<MotionGraphicStage>;
  run(args: string[], options: { durationSec: number; hdr?: boolean; onShare?(share: number): void; recoverGlyphs?: GlyphRecovery }): Promise<void>;
  validatePicture(path: string, expected: RenderOutputExpectation, onShare: (share: number) => void): Promise<ValidatedRenderResult>;
  readonly workerProcess: WorkerProcessModule;
  readonly signal: AbortSignal;
  readonly madeAt: Date;
  reportProgress(percent: number): void;
}

interface FileFacts { codec: string | null; pixelFormat: string | null; frames: number; width: number; height: number; channels: number; sampleRate: number; durationSec: number }

export async function buildEditorPackage(input: EditorPackageInput): Promise<{ manifest: EditorPackageManifest; picture: ValidatedRenderResult; sizeBytes: number }> {
  const { video, signal } = input;
  const { plan, targetId, source } = video;
  const target = packageTarget(plan, targetId);
  const frameRate = renderOutputFrameRate(source);
  const fps = frameRate.numerator / frameRate.denominator;
  const root = join(input.directory, "editor-package");
  const file = (path: string) => join(root, path);
  const work = (name: string) => join(input.directory, `package-${name}`);
  const between = (from: number, to: number) => (share: number) => input.reportProgress(from + (to - from) * Math.min(1, share));

  const probe = async (path: string, stream: "v:0" | "a:0"): Promise<FileFacts> => {
    const result = await input.workerProcess.execute({
      command: "ffprobe", args: ["-v", "error", "-select_streams", stream, "-show_entries", "stream=codec_name,pix_fmt,nb_frames,width,height,channels,sample_rate,duration", "-of", "json", path],
      signal, deadlineMs: PROBE_DEADLINE_MS, captureStdout: true,
    });
    const facts = JSON.parse(result.stdout.toString("utf8")).streams?.[0] ?? {};
    return { codec: facts.codec_name ?? null, pixelFormat: facts.pix_fmt ?? null, frames: Number(facts.nb_frames ?? 0), width: facts.width ?? 0, height: facts.height ?? 0,
      channels: facts.channels ?? 0, sampleRate: Number(facts.sample_rate ?? 0), durationSec: Number(facts.duration ?? 0) };
  };
  let bytes = 0;
  /** Counts a finished file, so a package that is too large stops at once. */
  const keep = async (path: string) => {
    const { size } = await stat(file(path));
    bytes += size;
    if (size === 0) throw incomplete(path);
    if (size > MAX_FILE_BYTES || bytes > EDITOR_PACKAGE_MAX_BYTES) throw tooLarge();
  };

  // The captions keep the script of the whole clip: a cue can depend on its neighbours.
  const captionAss = video.assets.subtitlePath ? input.compileCaptions(new Set()) : "";
  const window = sourceWindow({ clipStartSec: video.startSec, clipEndSec: video.endSec, sourceDurationSec: source.durationSec, source: plan.source, frameRate });
  if (!video.cutPlan) throw new Error("editor_package_cut_plan_missing");
  const facts = { plan, targetId, title: input.title, cutPlan: video.cutPlan, frameRate, captionAss };
  const presence = { source: source.hasAudio, dialogue: false, music: video.audio.music.length > 0, soundEffects: video.audio.soundEffects.length > 0 };
  // A clip with too many layers stops here, before any encoding.
  buildEditorPackageManifest({ ...facts, frames: Math.round(plan.editedDurationSec * fps), source: window, audio: presence });
  await Promise.all(["media/text", "media/graphics", "media/captions", "media/fades"].map((path) => mkdir(file(path), { recursive: true })));

  // Picture and dialogue: the video's own command without the layers that become pieces and without music or effects.
  const pictureStage = work("picture-stage.mov");
  const pictureAudio = dialogueAudio(video.audio);
  const pictureAssets = { ...video.assets, subtitlePath: null, textAssPath: null, motionStage: null, logo: null };
  const picturePlan = planWithLayers(plan, targetId, pictureLayers(target));
  await input.run(compileClipCompositionCommand({
    ...video, plan: picturePlan, audio: pictureAudio, audioEncoder: "pcm", outputPath: pictureStage, assets: pictureAssets,
  }), { durationSec: plan.editedDurationSec, hdr: input.hasHdrAssets, onShare: between(0, PROGRESS.picture) });
  const stageSound = await probe(pictureStage, "a:0");
  await input.run(picturePartArgs(pictureStage, file(PICTURE_PATH)), { durationSec: plan.editedDurationSec });
  const picture = await input.validatePicture(file(PICTURE_PATH),
    { ...compositionOutputExpectation({ plan: picturePlan, targetId, source, audio: pictureAudio, hdrAssets: input.hasHdrAssets }), audio: null },
    between(PROGRESS.picture, PROGRESS.pictureCheck));
  await keep(PICTURE_PATH);
  // Its length, not its frame count: an inserted scene can keep its own frame spacing.
  const frames = Math.round(picture.decoded.video.durationSec * fps);
  const durationSec = frames / fps;

  // Sound. A mono voice under stereo music can make a mono or a stereo video: FFmpeg settles that inside the graph. The
  // first frame of the real mix shows which, and every sound file then follows it.
  let mixChannels = stageSound.channels;
  if (presence.music || presence.soundEffects) {
    const sample = work("mix-sample.mov");
    const mix = compileClipCompositionCommand({ ...video, plan: picturePlan, outputPath: sample, assets: pictureAssets });
    await input.run([...mix.slice(0, -1), "-frames:v", "1", "-frames:a", "1", sample], { durationSec: plan.editedDurationSec, hdr: input.hasHdrAssets });
    mixChannels = (await probe(sample, "a:0")).channels;
    await rm(sample);
  }
  const channels: MixChannels = mixChannels === 1 ? 1 : 2;
  if (stageSound.channels > 0) {
    await input.run(dialoguePartArgs({ stagePath: pictureStage, channels, durationSec, outputPath: file(DIALOGUE_PATH) }), { durationSec });
    await keep(DIALOGUE_PATH);
  }
  await rm(pictureStage);
  for (const [stem, path] of [["music", MUSIC_PATH], ["soundEffects", SFX_PATH]] as const) {
    if (!presence[stem]) continue;
    await input.run(stemArgs({ audio: video.audio, stem, channels, clipDurationSec: plan.editedDurationSec, durationSec, outputPath: file(path) }), { durationSec });
    await keep(path);
  }
  between(PROGRESS.pictureCheck, PROGRESS.sound)(0.25);

  const gridRate = source.videoClock?.constantRate;
  const gridSeekSec = gridRate ? await resolveSourceFrameGridSeek({
    workerProcess: input.workerProcess, sourcePath: video.sourcePath, seekSec: window.startSec, rate: gridRate, signal, deadlineMs: PROBE_DEADLINE_MS, openArgs: httpSourceInputArgs(video.sourcePath),
  }) : 0;
  await input.run(sourceArgs({ sourcePath: video.sourcePath, source, window, gridSeekSec, frameRate, encoder: video.encoder, outputPath: file(SOURCE_PATH) }),
    { durationSec: window.frames / fps, hdr: input.hasHdrAssets, onShare: between(PROGRESS.pictureCheck, PROGRESS.source) });
  await keep(SOURCE_PATH);
  const sourceFacts = await probe(file(SOURCE_PATH), "v:0");
  between(PROGRESS.source, PROGRESS.sound)(1);

  // The files made so far decide the lengths; the plan decides everything else.
  const manifest = buildEditorPackageManifest({ ...facts, frames, source: { ...window, frames: Math.min(window.frames, sourceFacts.frames) }, audio: { ...presence, dialogue: stageSound.channels > 0 } });
  await makePieces(manifest);

  const subtitles = formatSubtitles(input.captionCues, "srt");
  const notes = [
    { path: TIMELINE_FILE_NAME, text: editorPackageXml(manifest) },
    { path: HOW_TO_FILE_NAME, text: howToOpenText(manifest, { subtitles: subtitles.length > 0, madeAt: input.madeAt }) },
    ...(subtitles ? [{ path: SUBTITLES_PATH, text: subtitles }] : []),
  ];
  for (const note of notes) await writeFile(file(note.path), note.text, "utf8");
  await checkFiles(manifest, notes[0]!.text);

  const files = [...notes.map((note) => note.path), ...manifestMediaPaths(manifest)];
  await writePackageArchive({ directory: root, folder: manifest.folder, files, outputPath: input.outputPath, maxBytes: EDITOR_PACKAGE_MAX_BYTES, signal,
    onFile: (packed) => between(PROGRESS.pieces, PROGRESS.archive)(packed / files.length) });
  await rm(root, { recursive: true });
  return { manifest, picture, sizeBytes: (await stat(input.outputPath)).size };

  async function makePieces(manifest: EditorPackageManifest): Promise<void> {
    const tags = picture.media.videos[0];
    const color: PieceColor = pieceColor(tags);
    const omitted = new Set<number>();
    // A rewrite is a rename, so a piece that is starting reads the old script or the new one, never half of one.
    let rewriting = Promise.resolve();
    const rewriteCaptions: GlyphRecovery = (codePoints) => {
      for (const codePoint of codePoints) omitted.add(codePoint);
      rewriting = rewriting.then(async () => {
        const next = `${video.assets.subtitlePath!}.next`;
        await writeFile(next, input.compileCaptions(omitted), "utf8");
        await rename(next, video.assets.subtitlePath!);
      });
      return rewriting;
    };
    const stageOf = async (piece: EditorPackagePiece, index: number): Promise<{ stage: PieceStage; recoverGlyphs?: GlyphRecovery; scripts: string[] }> => {
      const { layer } = piece;
      switch (layer.kind) {
        case "text": {
          const path = work(`text-${index}.ass`);
          const write = (omit: ReadonlySet<number>) => writeFile(path, input.compileText(layer.value.id, omit), "utf8");
          await write(new Set());
          return { stage: { textAssPath: path, textFontsDirectory: video.assets.textFontsDirectory }, recoverGlyphs: write, scripts: [path] };
        }
        case "motion_graphic": {
          const own = planWithLayers(plan, targetId, [layer]);
          const write = (omit: ReadonlySet<number>) => input.prepareGraphics(own, omit, work(`graphic-${index}`));
          const motionStage = await write(new Set());
          return { stage: { motionStage }, recoverGlyphs: async (omit) => { await write(omit); }, scripts: motionStage.runs.map((run) => run.assPath) };
        }
        case "caption":
          return { stage: { subtitlePath: video.assets.subtitlePath!, captionFontsDirectory: video.assets.captionFontsDirectory }, recoverGlyphs: rewriteCaptions, scripts: [] };
        case "logo":
          if (!video.assets.logo) throw new Error("clip_composition_logo_input_missing");
          return { stage: { logoPath: video.assets.logo.filePath }, scripts: [] };
        case "picture_covers":
          return { stage: {}, scripts: [] };
      }
    };
    const report = between(PROGRESS.sound, PROGRESS.pieces);
    const totalFrames = manifest.pieces.reduce((sum, piece) => sum + piece.frames, 0);
    let doneFrames = 0;
    const queue = [...manifest.pieces.entries()];
    // The first failure is the reason: the pieces that stop after it can fail in other ways.
    const failures: unknown[] = [];
    const worker = async () => {
      for (let next = queue.shift(); next && failures.length === 0; next = queue.shift()) {
        const [index, piece] = next;
        try {
          signal.throwIfAborted();
          const { stage, recoverGlyphs, scripts } = await stageOf(piece, index);
          if (failures.length > 0) return;
          await input.run(pieceCommand({ plan, targetId, piece, stage, canvas: manifest.canvas, frameRate, color, outputPath: file(piece.path) }), { durationSec: piece.frames / fps, recoverGlyphs });
          const made = await probe(file(piece.path), "v:0");
          if (made.codec !== "qtrle" || made.pixelFormat !== "argb" || made.frames !== piece.frames || made.width !== manifest.canvas.width || made.height !== manifest.canvas.height) throw incomplete(piece.path, made);
          await keep(piece.path);
          await Promise.all(scripts.map((path) => rm(path)));
          doneFrames += piece.frames;
          report(doneFrames / totalFrames);
        } catch (error) {
          failures.push(error);
        }
      }
    };
    // Every worker settles before a failure leaves here, so no FFmpeg still writes into the folder.
    await Promise.all(Array.from({ length: PIECES_AT_ONCE }, worker));
    if (failures.length > 0) throw failures[0];
  }

  /** The timeline and the folder name the same files, and the sound files are whole. Pieces were checked as they were made. */
  async function checkFiles(manifest: EditorPackageManifest, xml: string): Promise<void> {
    const named = new Set([...xml.matchAll(/<pathurl>([^<]+)<\/pathurl>/g)].map((match) => match[1]!));
    const expected = manifestMediaPaths(manifest);
    for (const path of new Set([...named, ...expected])) {
      const size = await stat(file(path)).then((facts) => facts.size, () => 0);
      const unused = path === SOURCE_PATH && manifest.originals.length === 0;
      if (size === 0 || (!named.has(path) && !unused) || !expected.includes(path)) throw incomplete(path);
    }
    for (const path of expected.filter((name) => name.endsWith(".wav"))) {
      const sound = await probe(file(path), "a:0");
      if (sound.codec !== SOUND_CODEC || sound.channels !== 2 || sound.sampleRate !== 48_000 || Math.abs(sound.durationSec - durationSec) > 1 / fps) throw incomplete(path, sound);
    }
    if (sourceFacts.width !== manifest.source.width || sourceFacts.height !== manifest.source.height || sourceFacts.frames < manifest.source.frames) throw incomplete(SOURCE_PATH, sourceFacts);
  }
}

function incomplete(path: string, facts?: FileFacts): WorkflowFailure {
  return new WorkflowFailure("editor_package_incomplete", "retryable", `The package file ${path} is missing or incomplete${facts ? `: ${JSON.stringify(facts)}` : ""}`);
}
