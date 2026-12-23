import { createReadStream } from "node:fs";
import { createHash } from "node:crypto";
import { lstat, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { dubbingCheckpointSchema, dubbingExecutionInputSchema, type DubbingCheckpoint, type DubLine } from "@narriflow/validators/dubbing-execution";
import { encodeDubbingInput } from "@narriflow/services/dubbing-input";
import { DUBBING_STAGE_OUTPUTS, dubLineSlots, dubSpeechIntent, dubTranslationRequestBody, shouldTranslateDub, untranslatedDubLines, type DubbingArtifactStage, type DubPace } from "@narriflow/services/dubbing-policy";
import { productionWorkerProcessModule } from "./worker-process";
import { dubGainDb, dubWav, mixDubAudio, probeDubbedMediaDuration, trimDubClip } from "./tasks/dub-mix";
import { dubCaptionWords, placeDubSegments } from "./tasks/dub-placement";
import { dubHearingFaults, dubReadingMatches } from "./tasks/dub-reading";
import { submitDubTranslation, transcribeDubTake, type DubProviderFailure, type DubProviderRequest } from "./dubbing-provider";
import { openDubVoice, type DubVoice, type OpenDubVoice } from "./dubbing-voice";

type Request = { operation: "authority" } | { operation: "download"; sourceName: string; path: string; maxBytes: number }
  | { operation: "checkpoint"; stage: "translation_intent" | "translation_result" | "speech_intent" | "timing" | "final_result"; path: string }
  | { operation: "publish"; stage: "audio"; path: string };
export type DubbingNativeRequest = Request;
export interface DubbingNativeOptions {
  work: string; apiKey?: string; signal: AbortSignal; sourceNames: readonly string[]; stages: readonly DubbingArtifactStage[];
  request(command: Request): Promise<unknown>;
  /** Trusted transport injection for provider HTTP gates. A command cannot set an endpoint. */
  providerRequest?: DubProviderRequest;
  /** The same for the voice session. */
  openVoice?: OpenDubVoice;
}
/** One reading of one line. `faults` settles when the outside transcriber has listened to it; 0 is a good take. */
type Take = { outcome: "spoken"; path: string; naturalSec: number; faults: Promise<number> };
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const SOURCE_NAMES = ["translation_result", "dub_timing", "dub_audio"];
function errorCode(error: unknown) {
  return error && typeof error === "object" && "code" in error && typeof error.code === "string" && /^[a-z][a-z0-9_]{0,99}$/.test(error.code) ? error.code : "dub_audio_invalid";
}

/** A paid stage requires its sealed intent, and a fresh authority response before the translation POST and before
 * every line the voice reads. Historical sealed results are read once and never cause new provider work.
 * The translation is never asked for twice. A line may be, within the attempts its intent sealed: the voice is
 * billed by the second, so a silent, misread or dropped reading is over and paid, never pending. */
export async function executeDubbing(raw: unknown, options: DubbingNativeOptions): Promise<{ outcome: "completed" | "rejected" | "unknown" | "unfit" | "unread" }> {
  const input = dubbingExecutionInputSchema.parse(raw);await encodeDubbingInput(input);
  const work = await realpath(options.work), request = input.request;
  if ((await lstat(options.work)).isSymbolicLink() || new Set(options.stages).size !== options.stages.length || !options.stages.includes("final_result") ||
    options.stages.some(stage => !(stage in DUBBING_STAGE_OUTPUTS)) || new Set(options.sourceNames).size !== options.sourceNames.length ||
    options.sourceNames.some(name => !SOURCE_NAMES.includes(name)) || options.sourceNames.includes("dub_audio") && !options.sourceNames.includes("dub_timing")) throw Error("dubbing_command_invalid");
  const identity = { version: 1 as const, kind: "dubbing_checkpoint" as const, dubId: request.dubId, requestHash: input.requestHash };
  const checkpoint = async (value: DubbingCheckpoint) => {
    options.signal.throwIfAborted();const evidence = dubbingCheckpointSchema.parse(value);
    if (!options.stages.includes(evidence.stage)) throw Error("dubbing_stage_unavailable");
    const path = join(work, `${evidence.stage}.json`);await writeFile(path, JSON.stringify(evidence), { flag: "wx", mode: 0o600, signal: options.signal });
    await options.request({ operation: "checkpoint", stage: evidence.stage as Extract<Request, { operation: "checkpoint" }>["stage"], path });
  };
  const download = async (sourceName: string, path: string, maxBytes: number) => {
    if (!options.sourceNames.includes(sourceName)) throw Error("dubbing_source_unavailable");
    await options.request({ operation: "download", sourceName, path, maxBytes });
  };
  /** The sealed intent precedes every POST it covers. */
  const intent = async (stage: "translation_intent" | "speech_intent", body: object) => {
    if (!options.apiKey || options.apiKey.length > 8192 || /[\r\n\0]/.test(options.apiKey)) throw Error("dub_provider_configuration_invalid");
    await checkpoint({ ...identity, stage, bodySha256: hash(JSON.stringify(body)) });
  };
  const authority = async () => { await options.request({ operation: "authority" });options.signal.throwIfAborted(); };
  const failed = async (providerStage: "translation" | "speech", failure: { outcome: "unknown" } | { outcome: "rejected"; httpStatus: number }) => {
    await checkpoint(dubbingCheckpointSchema.parse({ ...identity, stage: "final_result", providerStage, ...failure }));return { outcome: failure.outcome };
  };
  const measured = async (path: string, maximum: number) => {
    const size = (await stat(path)).size;if (size < 1 || size > maximum) throw Error("dubbing_result_invalid");
    const digest = createHash("sha256");for await (const part of createReadStream(path)) digest.update(part);return { byteLength: size, sha256: digest.digest("hex") };
  };
  const completed = async (audioPath: string) => {
    const duration = await probeDubbedMediaDuration(productionWorkerProcessModule, options.signal, audioPath, true).catch(() => null);options.signal.throwIfAborted();
    await checkpoint({ ...identity, stage: "final_result", outcome: "completed", audio: await measured(audioPath, 64 * 1024 ** 2),
      probe: duration !== null && Number.isFinite(duration) && duration > 0 ? { state: "ready", durationSec: duration } : { state: "unavailable", reason: "dub_duration_unavailable" } });
    return { outcome: "completed" as const };
  };
  const recovered = async <Stage extends "translation_result" | "timing">(sourceName: string, stage: Stage) => {
    const path = join(work, `recovered-${stage}.json`);await download(sourceName, path, 1024 ** 2);
    const result = dubbingCheckpointSchema.parse(JSON.parse(await readFile(path, "utf8")));
    if (result.stage !== stage || result.dubId !== request.dubId || result.requestHash !== input.requestHash || result.segments.length !== request.segments.length) throw Error("dubbing_source_changed");
    return result as Extract<DubbingCheckpoint, { stage: Stage }>;
  };

  // A sealed timing and audio only need their final result sealed again.
  if (options.sourceNames.includes("dub_audio")) {
    await recovered("dub_timing", "timing");
    const audioPath = join(work, "dub.mp3");await download("dub_audio", audioPath, 64 * 1024 ** 2);
    return completed(audioPath);
  }

  let lines: DubLine[];
  if (options.sourceNames.includes("translation_result")) lines = (await recovered("translation_result", "translation_result")).segments;
  else if (shouldTranslateDub(request.sourceLanguageCode, request.targetLanguageCode)) {
    const body = dubTranslationRequestBody(request);await intent("translation_intent", body);await authority();
    const result = await submitDubTranslation(body, request.segments, { apiKey: options.apiKey!, signal: options.signal, request: options.providerRequest });
    if (result.outcome !== "completed") return failed("translation", result);
    lines = result.segments;await checkpoint({ ...identity, stage: "translation_result", segments: lines, providerRequestId: result.providerRequestId });
  } else { lines = untranslatedDubLines(request);await checkpoint({ ...identity, stage: "translation_result", segments: lines, providerRequestId: null }); }

  // One intent covers every line at both paces. Lines are read strictly in order in one voice session.
  const speech = dubSpeechIntent(request, lines);
  await intent("speech_intent", speech);
  const provider = { apiKey: options.apiKey!, signal: options.signal, request: options.providerRequest };
  let voice: DubVoice | null = null, takes = 0;
  const endVoice = async () => { const open = voice;voice = null;await open?.close(); };
  const warn = (message: string, fields: object) => console.warn(JSON.stringify({ level: "warn", message, ...fields }));

  const read = async (index: number, pace: DubPace, attempts = speech.attempts): Promise<DubProviderFailure | { outcome: "unread" } | Take> => {
    let failure: DubProviderFailure | { outcome: "unread" } = { outcome: "unread" };
    for (let attempt = 0; attempt < attempts; attempt++) {
      await authority();
      if (!voice) {
        const opened = await (options.openVoice ?? openDubVoice)(speech.session, provider);
        options.signal.throwIfAborted();
        if ("outcome" in opened) { if (opened.outcome === "rejected") return opened;failure = opened;continue; }
        voice = opened;
      }
      const reading = await voice.read(speech.lines[index]![pace], lines[index]!.speech);
      options.signal.throwIfAborted();
      if (reading.outcome !== "read" || !dubReadingMatches(lines[index]!.speech, reading.transcript)) {
        failure = reading.outcome === "lost" ? { outcome: "unknown" } : { outcome: "unread" };
        warn("dubbing_line_misread", { segmentIndex: index, pace, attempt, reason: reading.outcome === "read" ? "words" : reading.outcome });
        await endVoice();continue;
      }
      try {
        const name = `${takes++}`, spoken = join(work, `speech-${name}.wav`), path = join(work, `trim-${name}.wav`);
        await writeFile(spoken, dubWav(reading.pcm), { flag: "wx", mode: 0o600, signal: options.signal });
        await trimDubClip({ workerProcess: productionWorkerProcessModule, signal: options.signal, inputPath: spoken, outputPath: path, gainDb: dubGainDb(reading.pcm), localOnly: true });
        const naturalSec = await probeDubbedMediaDuration(productionWorkerProcessModule, options.signal, path, true);
        if (naturalSec === null || !Number.isFinite(naturalSec) || naturalSec <= 0) throw Object.assign(Error("dub_clip_empty"), { code: "dub_clip_empty" });
        // Under the same authority as the reading it checks, while the voice goes on to the next line.
        const faults = transcribeDubTake(await readFile(path), lines[index]!.speech, speech.listener, provider)
          .then(heard => heard === null ? 0 : dubHearingFaults(lines[index]!.speech, heard));
        return { outcome: "spoken", path, naturalSec, faults };
      } catch (error) {
        options.signal.throwIfAborted();warn("dubbing_audio_inspection_unconfirmed", { errorCode: errorCode(error) });
        return { outcome: "unknown" };
      }
    }
    return failure;
  };
  /** Reads a line again while the transcriber hears something else, and keeps the take it faults least. Every take here
   * passed the voice's own transcript, so a retake that cannot be made never costs the dub. */
  const settled = async (index: number, pace: DubPace, first: Take): Promise<Take> => {
    let best = first;
    for (let retake = 0; retake < speech.retakes && await best.faults > 0; retake++) {
      warn("dubbing_line_misheard", { segmentIndex: index, pace, retake });
      const next = await read(index, pace, 1);
      if (next.outcome !== "spoken") continue;
      const before = await best.faults, after = await next.faults;
      // The same score twice is how the transcriber spells a name, not a slip of the voice.
      if (after === before) break;
      if (after < before) best = next;
    }
    return best;
  };

  const clips: Take[] = [];
  const place = () => placeDubSegments({ editedDurationSec: request.editedDurationSec, segments: request.segments.map((segment, index) => ({ startSec: segment.startSec, naturalSec: clips[index]!.naturalSec })) });
  let placement: ReturnType<typeof place>;
  try {
    for (const index of lines.keys()) {
      const take = await read(index, "normal");
      if (take.outcome === "unread") { await checkpoint({ ...identity, stage: "final_result", outcome: "unread", segmentIndex: index });return { outcome: "unread" }; }
      if (take.outcome !== "spoken") return failed("speech", take);
      clips.push(take);
    }
    for (const index of lines.keys()) clips[index] = await settled(index, "normal", clips[index]!);
    placement = place();
    if (placement.kind === "unfit") {
      // Lines longer than their own time are read again at a brisk pace; the wording never changes.
      for (const [index, slotSec] of dubLineSlots(request).entries()) {
        if (clips[index]!.naturalSec <= slotSec) continue;
        const first = await read(index, "brisk");
        if (first.outcome === "unread") continue;
        if (first.outcome !== "spoken") return failed("speech", first);
        const take = await settled(index, "brisk", first);
        if (take.naturalSec < clips[index]!.naturalSec) clips[index] = take;
      }
      placement = place();
    }
  } finally { await endVoice(); }
  if (placement.kind === "unfit") {
    await checkpoint({ ...identity, stage: "final_result", outcome: "unfit", segmentIndex: placement.segmentIndex });return { outcome: "unfit" };
  }
  const placed = placement.segments;
  await checkpoint({ ...identity, stage: "timing", segments: placed.map((segment, index) => ({ startSec: segment.startSec, endSec: segment.endSec, tempo: segment.tempo,
    words: dubCaptionWords(lines[index]!.text, request.targetLanguageCode, segment.startSec, segment.endSec) })) });
  const audioPath = join(work, "dub.mp3");
  await mixDubAudio({ workerProcess: productionWorkerProcessModule, signal: options.signal, editedDurationSec: request.editedDurationSec, outputPath: audioPath, localOnly: true,
    clips: clips.map(({ path }, index) => ({ path, startSec: placed[index]!.startSec, tempo: placed[index]!.tempo })) });
  await options.request({ operation: "publish", stage: "audio", path: audioPath });
  return completed(audioPath);
}
