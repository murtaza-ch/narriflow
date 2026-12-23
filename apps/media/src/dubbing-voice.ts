import WebSocket from "ws";
import type { DubProviderFailure } from "./dubbing-provider";
import { DUB_AUDIO_SAMPLE_RATE } from "./tasks/dub-mix";
import { readingLength } from "./tasks/dub-reading";

const VOICE_URL = "wss://api.openai.com/v1/live/sessions";
const CONNECT_TIMEOUT_MS = 15_000, CLOSE_TIMEOUT_MS = 3_000;
const BYTES_PER_MS = DUB_AUDIO_SAMPLE_RATE * 2 / 1000;
/** The session's clock runs on the audio it is sent: with none it never speaks, and faster than real time is refused. */
const TICK_MS = 100;
const SILENCE = Buffer.alloc(TICK_MS * BYTES_PER_MS).toString("base64");
/** On a slow line, skip silence instead of queueing it: a backlog delays every line after it. */
const BACKLOG_MAX_BYTES = 64 * 1024;
/** Quieter than this (about -41 dB) is room tone between lines, which the session keeps streaming. */
const SOUND_PEAK = 300;
/** Over 312 lines the first sound came after 1.5 s, at most 2.8 s. */
const SILENT_MS = 6_000;
/** There is no end-of-line event. A line is over after this much quiet audio once its transcript is as long as the
 * line, or after a longer quiet when it is not: the voice may only be pausing. */
const QUIET_MS = 1_000, UNFINISHED_QUIET_MS = 2_500;
/** Nothing arrives at all for this long: the connection is gone. */
const STALLED_MS = 15_000;
/** Longer than any line of a 180 s clip. */
const LINE_MAX_MS = 200_000;

export type DubVoiceReading = { outcome: "read"; pcm: Buffer; transcript: string } | { outcome: "silent" } | { outcome: "lost" };
export interface DubVoice {
  /** Speaks one line of the script. Close the session after any reading that is not used: the voice may still be talking. */
  read(prompt: string, line: string): Promise<DubVoiceReading>;
  close(): Promise<void>;
}
export type OpenDubVoice = (session: object, options: { apiKey: string; signal: AbortSignal }) => Promise<DubVoice | DubProviderFailure>;

const REFUSALS = [400, 401, 403, 404, 413, 415, 422, 429] as const;
const refusal = (status: number | undefined): DubProviderFailure => {
  const httpStatus = REFUSALS.find((value) => value === status);
  return httpStatus ? { outcome: "rejected", httpStatus } : { outcome: "unknown" };
};
/** An error event has no HTTP status. Only one that blames the request refuses it; the rest are the server's fault. */
const eventStatus = (error: Event["error"]) =>
  typeof error?.code === "string" && error.code.includes("rate_limit") ? 429 : error?.type === "invalid_request_error" ? 400 : undefined;

type Event = { type?: unknown; delta?: unknown; error?: { type?: unknown; code?: unknown } | null };
type Reading = { line: number; startedAt: number; pcm: Buffer[]; transcript: string; spoke: boolean; quietMs: number; settle(value: DubVoiceReading): void };

/** Opens one GPT-Live session. A refusal before it starts is known and unpaid; a dropped connection is not a refusal. */
export function openDubVoice(session: object, options: { apiKey: string; signal: AbortSignal }, url = VOICE_URL): Promise<DubVoice | DubProviderFailure> {
  options.signal.throwIfAborted();
  return new Promise((resolve) => {
    const socket = new WebSocket(url, { headers: { Authorization: `Bearer ${options.apiKey}` }, handshakeTimeout: CONNECT_TIMEOUT_MS, followRedirects: false, maxPayload: 16 * 1024 ** 2 });
    let reading: Reading | null = null, clock: ReturnType<typeof setInterval> | undefined, heardFromAt = Date.now();
    let ended = () => {};
    const closed = new Promise<void>((done) => { ended = done; });
    const send = (event: object) => { if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(event)); };
    const settle = (value: DubVoiceReading) => { const current = reading;reading = null;current?.settle(value); };
    const end = (failure: DubProviderFailure = { outcome: "unknown" }) => {
      clearTimeout(starting);clearInterval(clock);socket.removeAllListeners("message");options.signal.removeEventListener("abort", abort);
      resolve(failure);settle({ outcome: "lost" });ended();socket.terminate();
    };
    const abort = () => end();
    const starting = setTimeout(end, CONNECT_TIMEOUT_MS);
    options.signal.addEventListener("abort", abort, { once: true });

    const tick = () => {
      if (socket.bufferedAmount < BACKLOG_MAX_BYTES) send({ type: "session.input_audio.append", audio: SILENCE });
      if (Date.now() - heardFromAt > STALLED_MS) return end();
      if (!reading) return;
      const spokenLength = readingLength(reading.transcript), elapsed = Date.now() - reading.startedAt;
      if (!reading.spoke || !spokenLength) { if (elapsed > SILENT_MS) settle({ outcome: "silent" });return; }
      // It has read past the line and is now making things up; the transcript shows the caller that.
      const talkingOn = spokenLength > reading.line * 1.5 + 20;
      if (talkingOn || elapsed > LINE_MAX_MS || reading.quietMs >= (spokenLength >= reading.line ? QUIET_MS : UNFINISHED_QUIET_MS)) {
        settle({ outcome: "read", pcm: Buffer.concat(reading.pcm), transcript: reading.transcript });
      }
    };
    const hear = (pcm: Buffer) => {
      if (!reading) return;
      reading.pcm.push(pcm);
      for (let at = 0; at < pcm.length; at += TICK_MS / 5 * BYTES_PER_MS) {
        const part = pcm.subarray(at, at + TICK_MS / 5 * BYTES_PER_MS);let peak = 0;
        for (let sample = 0; sample + 1 < part.length; sample += 2) peak = Math.max(peak, Math.abs(part.readInt16LE(sample)));
        if (peak > SOUND_PEAK) { reading.spoke = true;reading.quietMs = 0; } else reading.quietMs += part.length / BYTES_PER_MS;
      }
    };
    const voice: DubVoice = {
      read: (prompt, line) => new Promise((done) => {
        if (socket.readyState !== WebSocket.OPEN) return done({ outcome: "lost" });
        // Nobody knows how long digits are once spoken, so such a line ends only on the longer quiet.
        reading = { line: /\p{N}/u.test(line) ? Infinity : readingLength(line), startedAt: Date.now(), pcm: [], transcript: "", spoke: false, quietMs: 0, settle: done };
        send({ type: "session.instructions.append", delegation_id: null, content: prompt });
      }),
      close: async () => {
        if (socket.readyState !== WebSocket.OPEN) return end();
        send({ type: "session.close" });
        const late = setTimeout(end, CLOSE_TIMEOUT_MS);
        await closed;clearTimeout(late);
      },
    };

    socket.on("unexpected-response", (_request, response) => end(refusal(response.statusCode)));
    socket.on("error", () => end());socket.on("close", () => end());
    socket.on("open", () => send({ type: "session.start", session }));
    socket.on("message", (raw) => {
      heardFromAt = Date.now();
      let event: Event;
      try { event = JSON.parse(raw.toString()) as Event; } catch { return end(); }
      if (event.type === "session.output_audio.delta" && typeof event.delta === "string") hear(Buffer.from(event.delta, "base64"));
      else if (event.type === "session.output_transcript.delta" && typeof event.delta === "string") { if (reading) reading.transcript += event.delta; }
      else if (event.type === "session.started") { clearTimeout(starting);clock ??= setInterval(tick, TICK_MS);resolve(voice); }
      else if (event.type === "session.closed") end();
      // Only that packet of silence was dropped.
      else if (event.type === "error" && event.error?.code !== "input_audio_rate_limit_exceeded") {
        end(clock ? undefined : refusal(eventStatus(event.error)));
      }
    });
  });
}
