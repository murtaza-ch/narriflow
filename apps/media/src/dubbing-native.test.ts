import { describe, expect, test } from "bun:test";
import { randomUUID, createHash } from "node:crypto";
import { mkdtemp, rm, readFile, copyFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dubSpeechIntentHash, frozenDubbingRequestHash, untranslatedDubLines } from "@narriflow/services/dubbing-policy";
import { dubbingInputBinding } from "@narriflow/services/dubbing-input";
import { OPENAI_DUB_LISTENER_MODEL } from "@narriflow/services/openai-models";
import { executeDubbing, type DubbingNativeRequest } from "./dubbing-native";
import type { DubProviderRequest } from "./dubbing-provider";
import type { DubVoiceReading, OpenDubVoice } from "./dubbing-voice";

type Segment = { startSec: number; endSec: number; text: string };
const ffmpeg = promisify(execFile);
const DEFAULT_SEGMENTS: Segment[] = [
  { startSec: 0, endSec: 2.5, text: "First sentence" },
  { startSec: 3, endSec: 5.5, text: "Second sentence" },
  { startSec: 6, endSec: 8, text: "Third sentence" },
];
const STAGES = ["translation_intent", "translation_result", "speech_intent", "timing", "audio", "final_result"] as const;

async function input(options: { segments?: Segment[]; editedDurationSec?: number; targetLanguageCode?: "en" | "es" } = {}) {
  const request = { version: 1 as const, kind: "dubbing_request" as const, dubId: randomUUID(), workflowRunId: randomUUID(), projectId: randomUUID(), workspaceId: randomUUID(), actorUserId: randomUUID(), clipId: randomUUID(), editorRevision: 1, sourceRevision: 1,
    segments: options.segments ?? DEFAULT_SEGMENTS, editedDurationSec: options.editedDurationSec ?? 9, sourceLanguageCode: "en" as const, targetLanguageCode: options.targetLanguageCode ?? "en", voice: "marin" as const, aspectRatio: "9:16" as const,
    provider: "openai" as const, model: "gpt-live-1.2", translationModel: "gpt-6-luna" };
  const value = { version: 1 as const, kind: "dub_mix" as const, request, requestHash: await frozenDubbingRequestHash(request), toolchainFingerprint: "a".repeat(64) };
  return { ...value, bindingHash: await dubbingInputBinding(value) };
}

/** Raw samples at the voice's rate, as the session streams them. */
async function samples(path: string, seconds: number, silent = false) {
  await ffmpeg("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", silent ? `anullsrc=r=24000:cl=mono:d=${seconds}` : `sine=frequency=440:sample_rate=24000:duration=${seconds}`, "-f", "s16le", "-ac", "1", path]);
  return readFile(path);
}
const says = (pcm: Buffer, transcript: string) => ({ outcome: "read" as const, pcm, transcript });

/** A voice session that answers each line from a script and records what it was asked, in order. */
function booth(reply: (line: string, call: number, brisk: boolean) => DubVoiceReading | Promise<DubVoiceReading>) {
  const lines: string[] = [], sessions: { closed: boolean }[] = [];
  const openVoice: OpenDubVoice = async () => {
    const session = { closed: false };sessions.push(session);
    return { close: async () => { session.closed = true; },
      read: async (prompt, line) => {
        if (session.closed) throw Error("a closed session cannot read");
        const brisk = prompt.includes("speak quickly");expect(prompt).toContain(line);lines.push(`${line}${brisk ? " (brisk)" : ""}`);
        return reply(line, lines.length, brisk);
      } };
  };
  return { lines, sessions, openVoice };
}
type Heard = { url: string; model: unknown; language: unknown; name: string; riff: string; seconds: number };
/** The outside transcriber hears the line it was given unless a script says otherwise. It records what it was sent and
 * asserts nothing itself: its failures never fail a dub, so an assertion here would be swallowed. */
const listener = (hears: (line: string, call: number) => string | Response = line => line, record: Heard[] = []): DubProviderRequest => {
  let calls = 0;
  return async (url, options) => {
    const form = await new Response(options.body as Blob, { headers: { "Content-Type": (options.body as Blob).type } }).formData();
    const file = form.get("file") as File, take = Buffer.from(await file.arrayBuffer());
    record.push({ url, model: form.get("model"), language: form.get("language"), name: file.name, riff: take.toString("latin1", 0, 4), seconds: take.length / 48_000 });
    const heard = hears(String(form.get("prompt")), ++calls);
    return heard instanceof Response ? heard : Response.json({ text: heard });
  };
};

/** Records every control operation in order and keeps checkpoint payloads. */
function recorder(overrides: { onRequest?: (value: DubbingNativeRequest) => Promise<void>; download?: (name: string, path: string) => Promise<void> } = {}) {
  const events: string[] = [], evidence = new Map<string, any>(), files = new Map<string, string>();
  let inFlight = 0, maxInFlight = 0;
  return { events, evidence, files, get maxInFlight() { return maxInFlight; },
    request: async (value: DubbingNativeRequest) => {
      inFlight++;maxInFlight = Math.max(maxInFlight, inFlight);
      try {
        events.push(value.operation === "checkpoint" || value.operation === "publish" ? value.stage : value.operation);
        await overrides.onRequest?.(value);
        if (value.operation === "download") await overrides.download?.(value.sourceName, value.path);
        if (value.operation === "checkpoint") { evidence.set(value.stage, JSON.parse(await readFile(value.path, "utf8")));files.set(value.stage, value.path); }
        if (value.operation === "publish") files.set(value.stage, value.path);
        return {};
      } finally { inFlight--; }
    } };
}

describe("dubbing execution protocol", () => {
  test("every line is read after a fresh authority in one session, and a refused session seals one rejected result", async () => {
    const directory = await mkdtemp(join(tmpdir(), "dub-native-"));
    try {
      const pcm = await samples(join(directory, "fixture.pcm"), 1), stages = STAGES.slice(1);
      const command = await input(), control = recorder();
      const voice = booth(line => { expect(control.events.at(-1)).toBe("authority");control.events.push("READ");return says(pcm, line); });
      expect(await executeDubbing(command, { work: await mkdtemp(join(directory, "work-")), signal: new AbortController().signal, apiKey: "test-key", sourceNames: [], stages, request: control.request, openVoice: voice.openVoice, providerRequest: listener() })).toEqual({ outcome: "completed" });
      expect(voice.lines).toEqual(["First sentence", "Second sentence", "Third sentence"]);expect(voice.sessions).toEqual([{ closed: true }]);
      expect(control.events).toEqual(["translation_result", "speech_intent", "authority", "READ", "authority", "READ", "authority", "READ", "timing", "audio", "final_result"]);
      const lines = untranslatedDubLines(command.request);
      expect(control.evidence.get("speech_intent").bodySha256).toBe(await dubSpeechIntentHash(command.request, lines));
      expect(control.evidence.get("translation_result")).toMatchObject({ segments: lines, providerRequestId: null });

      const refused = recorder();let opened = 0;
      expect(await executeDubbing(command, { work: await mkdtemp(join(directory, "work-")), signal: new AbortController().signal, apiKey: "test-key", sourceNames: [], stages, request: refused.request,
        openVoice: async () => { opened++;return { outcome: "rejected", httpStatus: 429 }; } })).toEqual({ outcome: "rejected" });
      expect(opened).toBe(1);expect(refused.events).toEqual(["translation_result", "speech_intent", "authority", "final_result"]);
      expect(refused.evidence.get("final_result")).toMatchObject({ outcome: "rejected", providerStage: "speech", httpStatus: 429 });
    } finally { await rm(directory, { recursive: true, force: true }); }
  }, 20_000);

  test("a voice that cannot be reached settles unknown; a lost intent or revoked authority never opens or reads", async () => {
    const directory = await mkdtemp(join(tmpdir(), "dub-unknown-"));
    try {
      const pcm = await samples(join(directory, "fixture.pcm"), 1);
      for (const mode of ["unreachable", "lost_intent", "revoked_first", "revoked_second"] as const) {
        let authorities = 0;
        const control = recorder({ onRequest: async value => {
          if (mode === "lost_intent" && value.operation === "checkpoint" && value.stage === "speech_intent") throw Error("lost_intent_ack");
          if (value.operation === "authority" && (mode === "revoked_first" || mode === "revoked_second" && authorities === 1)) throw Error("authority_lost");
          if (value.operation === "authority") authorities++;
        } });
        const voice = booth(line => says(pcm, line));let opened = 0;
        const operation = async () => executeDubbing(await input(), { work: await mkdtemp(join(directory, "work-")), signal: new AbortController().signal, apiKey: "test-key", sourceNames: [], stages: STAGES.slice(1), request: control.request, providerRequest: listener(),
          openVoice: async (session, options) => { opened++;return mode === "unreachable" ? { outcome: "unknown" } : voice.openVoice(session, options); } });
        if (mode === "unreachable") { expect(await operation()).toEqual({ outcome: "unknown" });expect(opened).toBe(3);expect(control.evidence.get("final_result")).toMatchObject({ outcome: "unknown", providerStage: "speech" }); }
        else {
          await expect(operation()).rejects.toThrow(mode === "lost_intent" ? "lost_intent_ack" : "authority_lost");
          expect(voice.lines).toHaveLength(mode === "revoked_second" ? 1 : 0);expect(voice.sessions.every(session => session.closed)).toBe(true);
        }
        expect(control.evidence.has("timing")).toBe(false);
      }
    } finally { await rm(directory, { recursive: true, force: true }); }
  }, 20_000);

  test("a translation that changes ids, order, count or leaves a line empty settles unknown before any speech", async () => {
    const bad = [
      [{ id: 2, text: "Uno", speech: "Uno" }, { id: 1, text: "Dos", speech: "Dos" }],
      [{ id: 1, text: "Uno", speech: "Uno" }],
      [{ id: 1, text: "Uno", speech: "Uno" }, { id: 2, text: "Dos", speech: "   " }],
      [{ id: 1, text: "Uno", speech: "Uno" }, { id: 2, text: "Dos" }],
      [{ id: 1, text: "Uno", speech: "Uno" }, { id: 3, text: "Dos", speech: "Dos" }],
    ];
    for (const segments of bad) {
      const work = await mkdtemp(join(tmpdir(), "dub-bad-translation-")), command = await input({ segments: DEFAULT_SEGMENTS.slice(0, 2), targetLanguageCode: "es" }), control = recorder();let posts = 0;
      try {
        expect(await executeDubbing(command, { work, signal: new AbortController().signal, apiKey: "test-key", sourceNames: [], stages: STAGES, request: control.request,
          providerRequest: async () => { posts++;return Response.json({ id: "resp_bad", output_text: JSON.stringify({ segments }) }); } })).toEqual({ outcome: "unknown" });
        expect(posts).toBe(1);expect(control.events).toEqual(["translation_intent", "authority", "final_result"]);
        expect(control.evidence.get("final_result")).toMatchObject({ outcome: "unknown", providerStage: "translation" });
      } finally { await rm(work, { recursive: true, force: true }); }
    }
  });

  test("narration that cannot fit even at the brisk pace seals unfit with the segment index and publishes nothing", async () => {
    const directory = await mkdtemp(join(tmpdir(), "dub-unfit-"));
    try {
      const pcm = await samples(join(directory, "long.pcm"), 3), voice = booth(line => says(pcm, line));
      const command = await input({ segments: [{ startSec: 0, endSec: 1, text: "A very long translated line" }], editedDurationSec: 1 }), control = recorder();
      expect(await executeDubbing(command, { work: await mkdtemp(join(directory, "work-")), signal: new AbortController().signal, apiKey: "test-key", sourceNames: [], stages: STAGES, request: control.request, openVoice: voice.openVoice, providerRequest: listener() })).toEqual({ outcome: "unfit" });
      expect(voice.lines).toEqual(["A very long translated line", "A very long translated line (brisk)"]);
      expect(control.events).toEqual(["translation_result", "speech_intent", "authority", "authority", "final_result"]);
      expect(control.evidence.get("final_result")).toMatchObject({ outcome: "unfit", segmentIndex: 0 });
    } finally { await rm(directory, { recursive: true, force: true }); }
  }, 20_000);

  test("only the lines that run past their time are read again briskly, and the dub then fits", async () => {
    const directory = await mkdtemp(join(tmpdir(), "dub-brisk-"));
    try {
      const long = await samples(join(directory, "long.pcm"), 3.4), short = await samples(join(directory, "short.pcm"), 2.4), quick = await samples(join(directory, "quick.pcm"), 1);
      const command = await input({ segments: [{ startSec: 0, endSec: 2, text: "A long line" }, { startSec: 2, endSec: 4, text: "A short one" }], editedDurationSec: 6 }), control = recorder();
      const voice = booth((line, _call, brisk) => says(line === "A short one" ? quick : brisk ? short : long, line));
      expect(await executeDubbing(command, { work: await mkdtemp(join(directory, "work-")), signal: new AbortController().signal, apiKey: "test-key", sourceNames: [], stages: STAGES, request: control.request, openVoice: voice.openVoice, providerRequest: listener() })).toEqual({ outcome: "completed" });
      expect(voice.lines).toEqual(["A long line", "A short one", "A long line (brisk)"]);expect(voice.sessions).toHaveLength(1);
      const [first] = control.evidence.get("timing").segments;
      expect(first.endSec - first.startSec).toBeLessThanOrEqual(2.52);expect(first.words.map((word: { text: string }) => word.text)).toEqual(["A", "long", "line"]);
    } finally { await rm(directory, { recursive: true, force: true }); }
  }, 20_000);

  test("a silent, dropped or misread line is asked for again in a fresh session, and three failures end the dub", async () => {
    const directory = await mkdtemp(join(tmpdir(), "dub-unread-"));
    try {
      const pcm = await samples(join(directory, "fixture.pcm"), 1);
      const run = async (reply: Parameters<typeof booth>[0]) => {
        const command = await input(), control = recorder(), voice = booth(reply);
        const result = await executeDubbing(command, { work: await mkdtemp(join(directory, "work-")), signal: new AbortController().signal, apiKey: "test-key", sourceNames: [], stages: STAGES, request: control.request, openVoice: voice.openVoice, providerRequest: listener() });
        expect(control.events.filter(event => event === "authority")).toHaveLength(voice.lines.length);expect(voice.sessions.every(session => session.closed)).toBe(true);
        return { result, control, ...voice };
      };
      const recovered = await run((line, call) => call === 1 ? says(pcm, `Sure, here it is: ${line}`) : call === 2 ? { outcome: "silent" } : call === 4 ? { outcome: "lost" } : says(pcm, line));
      expect(recovered.result).toEqual({ outcome: "completed" });
      expect(recovered.lines).toEqual(["First sentence", "First sentence", "First sentence", "Second sentence", "Second sentence", "Third sentence"]);expect(recovered.sessions).toHaveLength(4);
      for (const [failure, outcome] of [["silent", "unread"], ["lost", "unknown"]] as const) {
        const ended = await run((line, call) => call === 1 ? says(pcm, line) : { outcome: failure });
        expect(ended.result).toEqual({ outcome });expect(ended.lines).toEqual(["First sentence", "Second sentence", "Second sentence", "Second sentence"]);
        expect(ended.control.evidence.get("final_result")).toMatchObject(outcome === "unread" ? { outcome, segmentIndex: 1 } : { outcome, providerStage: "speech" });expect(ended.control.evidence.has("timing")).toBe(false);
      }
    } finally { await rm(directory, { recursive: true, force: true }); }
  }, 30_000);

  test("a line the outside transcriber hears differently is read again, and its best take is kept", async () => {
    const directory = await mkdtemp(join(tmpdir(), "dub-misheard-"));
    try {
      const takes = await Promise.all([1, 1.4, 1.8].map((seconds, index) => samples(join(directory, `take-${index}.pcm`), seconds)));
      const segments = [{ startSec: 0, endSec: 3, text: "Only one sentence here" }];
      const run = async (hears: Parameters<typeof listener>[0], retake?: DubVoiceReading) => {
        const command = await input({ segments, editedDurationSec: 4 }), control = recorder(), voice = booth((line, call) => call > 1 && retake ? retake : says(takes[call - 1]!, line)), heard: Heard[] = [];
        expect(await executeDubbing(command, { work: await mkdtemp(join(directory, "work-")), signal: new AbortController().signal, apiKey: "test-key", sourceNames: [], stages: STAGES, request: control.request, openVoice: voice.openVoice, providerRequest: listener(hears, heard) })).toEqual({ outcome: "completed" });
        const [placed] = control.evidence.get("timing").segments;
        return { reads: voice.lines.length, seconds: placed.endSec - placed.startSec, heard };
      };
      const fixed = await run((line, call) => call === 1 ? `${line} wow, amazing` : line);
      expect(fixed.reads).toBe(2);expect(fixed.seconds).toBeCloseTo(1.4, 1);
      // Never clean: two more takes, and the one with the fewest faults wins.
      const best = await run((line, call) => [`${line} and so much more`, `${line} wow`, `${line} and more`][call - 1]!);
      expect(best.reads).toBe(3);expect(best.seconds).toBeCloseTo(1.4, 1);
      // It was sent each take in turn.
      expect(best.heard).toHaveLength(3);
      for (const [index, seconds] of [1, 1.4, 1.8].entries()) {
        const { seconds: sent, ...rest } = best.heard[index]!;expect(sent).toBeCloseTo(seconds, 1);
        expect(rest).toEqual({ url: "https://api.openai.com/v1/audio/transcriptions", model: OPENAI_DUB_LISTENER_MODEL, language: "en", name: "take.wav", riff: "RIFF" });
      }
      // The same words heard twice are a spelling, so there is no third take.
      const spelled = await run(line => line.replace("Only one", "Olnee wun"));
      expect(spelled.reads).toBe(2);expect(spelled.seconds).toBeCloseTo(1, 1);
      // A retake gets one attempt, and one that cannot be made keeps the take there is.
      for (const outcome of ["silent", "lost"] as const) {
        const kept = await run(line => `${line} wow`, { outcome });
        expect(kept.reads).toBe(3);expect(kept.seconds).toBeCloseTo(1, 1);
      }
      // A transcriber that is down never holds back a dub.
      expect((await run(() => new Response(null, { status: 503 }))).reads).toBe(1);
    } finally { await rm(directory, { recursive: true, force: true }); }
  }, 30_000);

  test("a clip that trims to nothing settles unknown", async () => {
    const directory = await mkdtemp(join(tmpdir(), "dub-silent-"));
    try {
      const pcm = await samples(join(directory, "silent.pcm"), 1, true), voice = booth(line => says(pcm, line));
      const command = await input({ segments: [{ startSec: 0, endSec: 3, text: "Silence" }], editedDurationSec: 4 }), control = recorder();
      expect(await executeDubbing(command, { work: await mkdtemp(join(directory, "work-")), signal: new AbortController().signal, apiKey: "test-key", sourceNames: [], stages: STAGES, request: control.request, openVoice: voice.openVoice, providerRequest: listener() })).toEqual({ outcome: "unknown" });
      expect(control.evidence.get("final_result")).toMatchObject({ outcome: "unknown", providerStage: "speech" });
      expect(control.evidence.has("timing")).toBe(false);
    } finally { await rm(directory, { recursive: true, force: true }); }
  }, 20_000);

  test("real translated speech is placed, timed and mixed once, and sealed recovery never POSTs again", async () => {
    const directory = await mkdtemp(join(tmpdir(), "dub-real-")), pcm = await samples(join(directory, "fixture.pcm"), 1.2);
    const segments = DEFAULT_SEGMENTS.slice(0, 2), command = await input({ segments, editedDurationSec: 6, targetLanguageCode: "es" }), posts: string[] = [];
    const translated = [{ text: "Hola 20", speech: "Hola veinte" }, { text: "Adios, amigo.", speech: "Adios, amigo." }];
    const hear = listener();
    const provider: DubProviderRequest = async (url, options) => {
      if (url.endsWith("/audio/transcriptions")) return hear(url, options);
      posts.push(url);const body = JSON.parse(String(options.body));
      expect(body.model).toBe("gpt-6-luna");
      expect(body.text.format).toMatchObject({ type: "json_schema", name: "dub_translation", strict: true });
      expect(body.text.format.schema.properties.segments.items.required).toEqual(["id", "speech", "text"]);
      const lines = JSON.parse(String(body.input[1].content).split("LINES:\n")[1]!);
      expect(lines).toEqual([{ id: 1, text: "First sentence", maxChars: 53 }, { id: 2, text: "Second sentence", maxChars: 48 }]);
      return Response.json({ id: "resp_controlled", output_text: JSON.stringify({ segments: translated.map((value, index) => ({ id: index + 1, ...value })) }) });
    };
    try {
      const control = recorder({ onRequest: async value => { if (value.operation === "download") throw Error("a first attempt downloads nothing"); } });
      const voice = booth(line => { expect(control.events.at(-1)).toBe("authority");return says(pcm, line); });
      const result = await executeDubbing(command, { work: await mkdtemp(join(directory, "first-")), signal: new AbortController().signal, apiKey: "test-key", sourceNames: [], stages: STAGES, request: control.request, openVoice: voice.openVoice,
        providerRequest: (url, options) => { if (url.endsWith("/responses")) expect(control.events.at(-1)).toBe("authority");return provider(url, options); } });
      expect(result).toEqual({ outcome: "completed" });
      expect(posts).toEqual(["https://api.openai.com/v1/responses"]);expect(voice.lines).toEqual(["Hola veinte", "Adios, amigo."]);expect(control.maxInFlight).toBe(1);
      expect(control.events).toEqual(["translation_intent", "authority", "translation_result", "speech_intent", "authority", "authority", "timing", "audio", "final_result"]);
      expect(control.evidence.get("translation_result")).toMatchObject({ segments: translated, providerRequestId: "resp_controlled" });
      const timing = control.evidence.get("timing") as { segments: Array<{ startSec: number; endSec: number; tempo: number; words: Array<{ text: string; spaceBefore: boolean; startSec: number; endSec: number }> }> };
      expect(timing.segments).toHaveLength(2);
      for (const [index, placed] of timing.segments.entries()) {
        expect(placed.startSec).toBeGreaterThanOrEqual(segments[index]!.startSec);expect(placed.startSec).toBeLessThanOrEqual(segments[index]!.startSec + 0.6);
        expect(placed.tempo).toBe(1);expect(placed.endSec).toBeGreaterThan(placed.startSec);expect(placed.endSec).toBeLessThanOrEqual(6);
        expect(placed.words[0]!.startSec).toBe(placed.startSec);expect(placed.words.at(-1)!.endSec).toBe(placed.endSec);
      }
      expect(timing.segments[0]!.words.map(word => word.text)).toEqual(["Hola", "20"]);expect(timing.segments[1]!.words.map(word => word.text)).toEqual(["Adios,", "amigo."]);
      const final = control.evidence.get("final_result") as { audio: object; video?: unknown; probe: { state: string; durationSec: number } };
      const bytes = await readFile(control.files.get("audio")!);
      expect(final.audio).toEqual({ byteLength: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") });expect(final.video).toBeUndefined();
      expect(final.probe.state).toBe("ready");expect(final.probe.durationSec).toBeGreaterThan(5.9);expect(final.probe.durationSec).toBeLessThan(6.2);

      // Sealed timing and audio: only the final result is sealed again.
      const sealed: Record<string, string> = { dub_timing: control.files.get("timing")!, dub_audio: control.files.get("audio")! };
      const recovery = recorder({ download: async (name, path) => { await copyFile(sealed[name]!, path); } });
      expect(await executeDubbing(command, { work: await mkdtemp(join(directory, "recovered-")), signal: new AbortController().signal, sourceNames: ["dub_timing", "dub_audio"], stages: ["final_result"], request: recovery.request,
        openVoice: async () => { throw Error("sealed recovery must not open a voice"); }, providerRequest: async () => { throw Error("sealed recovery must not call a provider"); } })).toEqual({ outcome: "completed" });
      expect(recovery.events).toEqual(["download", "download", "final_result"]);
      expect(recovery.evidence.get("final_result")).toMatchObject({ outcome: "completed", audio: final.audio });

      // A sealed translation only: speech is voiced from it, and no translation call is made.
      const translation = recorder({ download: async (_name, path) => { await copyFile(control.files.get("translation_result")!, path); } });
      const again = booth(line => says(pcm, line));
      expect(await executeDubbing(command, { work: await mkdtemp(join(directory, "translated-")), signal: new AbortController().signal, apiKey: "test-key", sourceNames: ["translation_result"], stages: ["speech_intent", "timing", "audio", "final_result"],
        request: translation.request, openVoice: again.openVoice, providerRequest: provider })).toEqual({ outcome: "completed" });
      expect(translation.events).toEqual(["download", "speech_intent", "authority", "authority", "timing", "audio", "final_result"]);
      expect(again.lines).toEqual(["Hola veinte", "Adios, amigo."]);expect(posts).toHaveLength(1);
    } finally { await rm(directory, { recursive: true, force: true }); }
  }, 30_000);

  test("a recovered audio without its sealed timing is refused before any work", async () => {
    const work = await mkdtemp(join(tmpdir(), "dub-no-timing-")), command = await input();
    try {
      await expect(executeDubbing(command, { work, signal: new AbortController().signal, sourceNames: ["dub_audio"], stages: ["final_result"], request: async () => ({}) })).rejects.toThrow("dubbing_command_invalid");
    } finally { await rm(work, { recursive: true, force: true }); }
  });
});
