import { afterEach, describe, expect, test } from "bun:test";
import type { ServerWebSocket } from "bun";
import { openDubVoice, type DubVoice } from "./dubbing-voice";

const RATE = 24_000, session = { model: "gpt-live-1.2" };
const samples = (seconds: number, level: number) => { const pcm = Buffer.alloc(Math.round(seconds * RATE) * 2);for (let at = 0; at < pcm.length; at += 2) pcm.writeInt16LE(level, at);return pcm; };
const sound = (seconds: number) => samples(seconds, 4000), roomTone = (seconds: number) => samples(seconds, 40);

type Socket = ServerWebSocket<unknown>;
type Studio = { heard: Array<{ type: string; [key: string]: unknown }>; url: string; authorization: string | null; stop(): void };
const studios: Studio[] = [];
afterEach(() => { for (const studio of studios.splice(0)) studio.stop(); });
const speak = (socket: Socket, pcm: Buffer) => socket.send(JSON.stringify({ type: "session.output_audio.delta", delta: pcm.toString("base64") }));
const transcript = (socket: Socket, delta: string) => socket.send(JSON.stringify({ type: "session.output_transcript.delta", delta }));

/** A controlled GPT-Live endpoint: starts the session, then answers each script line as a test says. */
function studio(answer: (socket: Socket, prompt: string) => void, start?: (socket: Socket) => void): Studio {
  const heard: Studio["heard"] = [];
  const state: Studio = { heard, url: "", authorization: null, stop: () => {} };
  const server = Bun.serve({ port: 0,
    fetch: (request, server) => { state.authorization = request.headers.get("authorization");return server.upgrade(request) ? undefined : new Response(null, { status: 400 }); },
    websocket: { message: (socket, raw) => {
      const event = JSON.parse(String(raw));heard.push(event);
      if (event.type === "session.start") return start ? start(socket) : void socket.send(JSON.stringify({ type: "session.started" }));
      if (event.type === "session.instructions.append") return answer(socket, event.content);
      if (event.type === "session.close") socket.send(JSON.stringify({ type: "session.closed" }));
    } } });
  state.url = `ws://127.0.0.1:${server.port}`;state.stop = () => server.stop(true);studios.push(state);
  return state;
}
const open = async (at: Studio, signal = new AbortController().signal) => await openDubVoice(session, { apiKey: "test-key", signal }, at.url) as DubVoice;

describe("the dub's voice session", () => {
  test("starts with the sealed session, keeps its clock running on silence, and closes once", async () => {
    const at = studio((socket, prompt) => { transcript(socket, prompt);speak(socket, sound(0.5));speak(socket, roomTone(1.2)); }), voice = await open(at);
    expect(at.authorization).toBe("Bearer test-key");expect(at.heard[0]).toEqual({ type: "session.start", session });
    const reading = await voice.read("Hello there", "Hello there");
    expect(reading).toMatchObject({ outcome: "read", transcript: "Hello there" });
    expect(reading.outcome === "read" && reading.pcm.length / 2 / RATE).toBeCloseTo(1.7, 3);
    expect(at.heard.find(event => event.type === "session.instructions.append")).toEqual({ type: "session.instructions.append", delegation_id: null, content: "Hello there" });
    await voice.close();await voice.close();
    const silence = at.heard.filter(event => event.type === "session.input_audio.append");
    expect(silence.length).toBeGreaterThan(0);expect(silence[0]).toEqual({ type: "session.input_audio.append", audio: Buffer.alloc(RATE * 2 / 10).toString("base64") });
    expect(at.heard.filter(event => event.type === "session.close")).toHaveLength(1);
    expect(await voice.read("Again", "Again")).toEqual({ outcome: "lost" });
  });

  test("a pause inside a line does not end it, and room tone before the first word is not the line", async () => {
    const at = studio((socket) => {
      speak(socket, roomTone(3));transcript(socket, "First half,");speak(socket, sound(0.3));speak(socket, roomTone(1.5));
      setTimeout(() => { transcript(socket, " second half.");speak(socket, sound(0.3));speak(socket, roomTone(1.1)); }, 400);
    });
    const voice = await open(at);
    expect(await voice.read("x", "First half, second half.")).toMatchObject({ outcome: "read", transcript: "First half, second half." });
    await voice.close();
  });

  test("a line cut short ends after a longer quiet, and one that talks on is stopped", async () => {
    const at = studio((socket, prompt) => { transcript(socket, prompt);speak(socket, sound(0.3));if (prompt === "Only the") speak(socket, roomTone(2.6)); });
    const voice = await open(at);
    expect(await voice.read("Only the", "Only the first words came")).toMatchObject({ outcome: "read", transcript: "Only the" });
    const ramble = "Short line, and then a great many words that nobody ever wrote";
    expect(await voice.read(ramble, "Short line")).toMatchObject({ outcome: "read", transcript: ramble });
    await voice.close();
  });

  test("a line with digits is heard to its end, however long they are once spoken", async () => {
    const spelled = "five five five five five five five five five ";
    const at = studio((socket) => {
      transcript(socket, spelled);speak(socket, sound(0.3));speak(socket, roomTone(1.5));
      setTimeout(() => { transcript(socket, "five");speak(socket, sound(0.3));speak(socket, roomTone(2.6)); }, 400);
    });
    const voice = await open(at);
    expect(await voice.read("x", "5555555555")).toMatchObject({ outcome: "read", transcript: `${spelled}five` });
    await voice.close();
  });

  test("a voice that never speaks is silent, and a refused packet of silence is not an error", async () => {
    const at = studio((socket) => { socket.send(JSON.stringify({ type: "error", error: { code: "input_audio_rate_limit_exceeded" } }));speak(socket, roomTone(5)); });
    const voice = await open(at);
    expect(await voice.read("Hello", "Hello")).toEqual({ outcome: "silent" });
    await voice.close();
  }, 10_000);

  test("a dropped connection, a provider error and an abort lose the line", async () => {
    const dropped = await open(studio(socket => socket.close()));
    expect(await dropped.read("Hello", "Hello")).toEqual({ outcome: "lost" });
    const failed = await open(studio(socket => void socket.send(JSON.stringify({ type: "error", error: { code: "server_error" } }))));
    expect(await failed.read("Hello", "Hello")).toEqual({ outcome: "lost" });
    const controller = new AbortController(), aborted = await open(studio(() => controller.abort()), controller.signal);
    expect(await aborted.read("Hello", "Hello")).toEqual({ outcome: "lost" });
    expect(() => openDubVoice(session, { apiKey: "test-key", signal: controller.signal }, "ws://127.0.0.1:1")).toThrow();
  });

  test("a refusal before the session starts keeps its status; a server fault is unconfirmed", async () => {
    const signal = new AbortController().signal, options = { apiKey: "test-key", signal };
    for (const [status, expected] of [[401, { outcome: "rejected", httpStatus: 401 }], [429, { outcome: "rejected", httpStatus: 429 }], [503, { outcome: "unknown" }]] as const) {
      const server = Bun.serve({ port: 0, fetch: () => new Response(null, { status }) });
      try { expect(await openDubVoice(session, options, `ws://127.0.0.1:${server.port}`)).toEqual(expected); } finally { server.stop(true); }
    }
    for (const [error, expected] of [
      [{ type: "invalid_request_error", code: "unknown_parameter" }, { outcome: "rejected", httpStatus: 400 }],
      [{ type: "rate_limit_error", code: "rate_limit_exceeded" }, { outcome: "rejected", httpStatus: 429 }],
      [{ type: "server_error", code: "server_error" }, { outcome: "unknown" }],
    ] as const) {
      const at = studio(() => {}, socket => void socket.send(JSON.stringify({ type: "error", error })));
      expect(await openDubVoice(session, options, at.url)).toEqual(expected);
    }
    expect(await openDubVoice(session, options, "ws://127.0.0.1:1")).toEqual({ outcome: "unknown" });
  });
});
