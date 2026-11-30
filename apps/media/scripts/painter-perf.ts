/**
 * Studio painter playback profile (motion graphics ticket 11): headless Chrome over CDP plays
 * `/prototype/painter-perf` cases for 30 s each and records animation-frame intervals, CDP Performance metrics
 * (script, style recalculation, layout, task time) and JS heap, unthrottled and at 4x CPU throttling.
 *
 *   bun apps/media/scripts/painter-perf.ts --label before|after [--studio http://localhost:3290] [--out file] [--seconds 30]
 *     [--cases captions-lyrics,graphics-overlap,...] [--throttles 1,4]
 *
 * Needs `bunx next dev -p 3290` in apps/web. Appends `{ label, cases }` into the JSON file (default
 * `/private/tmp/claude-501/mg-sheets/11/perf.json`), replacing an earlier run of the same label.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const args = process.argv.slice(2);
const option = (name: string, fallback: string) => {
  const at = args.indexOf(name);
  return at === -1 ? fallback : args[at + 1]!;
};
const label = option("--label", "after");
const studio = option("--studio", "http://localhost:3290");
const out = option("--out", "/private/tmp/claude-501/mg-sheets/11/perf.json");
const seconds = Number(option("--seconds", "30"));
const CASES = [
  { name: "captions-lyrics", query: "captions=lyrics" },
  { name: "captions-orbit", query: "captions=orbit" },
  { name: "captions-wonky", query: "captions=wonky" },
  { name: "captions-wordform", query: "captions=wordform" },
  { name: "graphics-sequential", query: "graphics=sequential" },
  { name: "graphics-overlap", query: "graphics=overlap" },
] as const;
const only = option("--cases", "");
const throttles = option("--throttles", "1,4").split(",").map(Number);
const FRAME = 1000 / 60;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const port = 9400 + Math.floor(Math.random() * 400);
const profile = mkdtempSync(join(tmpdir(), "painter-perf-"));
const chrome = spawn(CHROME, [
  "--headless=new", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "--enable-precise-memory-info", "--force-device-scale-factor=1",
  "--window-size=600,1000", "--autoplay-policy=no-user-gesture-required", "--disable-background-timer-throttling", "--disable-renderer-backgrounding", "about:blank",
], { stdio: "ignore" });

async function wsUrl(): Promise<string> {
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      const targets = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as { type: string; webSocketDebuggerUrl: string }[];
      const page = targets.find((target) => target.type === "page");
      if (page) return page.webSocketDebuggerUrl;
    } catch {}
    await sleep(100);
  }
  throw new Error("chrome did not start");
}

const socket = new WebSocket(await wsUrl());
await new Promise((resolve) => socket.addEventListener("open", resolve, { once: true }));
let nextId = 0;
const pending = new Map<number, (value: { result?: unknown; error?: unknown }) => void>();
socket.addEventListener("message", (message) => {
  const data = JSON.parse(String(message.data)) as { id?: number; result?: unknown; error?: unknown };
  if (data.id !== undefined) pending.get(data.id)?.(data);
});
async function send<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
  const id = ++nextId;
  const reply = await new Promise<{ result?: unknown; error?: unknown }>((resolve) => {
    pending.set(id, resolve);
    socket.send(JSON.stringify({ id, method, params }));
  });
  if (reply.error) throw new Error(`${method}: ${JSON.stringify(reply.error)}`);
  return reply.result as T;
}
const evaluate = async <T,>(expression: string): Promise<T> => (await send<{ result: { value: T } }>("Runtime.evaluate", { expression, returnByValue: true })).result.value;
const metrics = async () => Object.fromEntries((await send<{ metrics: { name: string; value: number }[] }>("Performance.getMetrics")).metrics.map((metric) => [metric.name, metric.value]));

async function run(query: string, throttle: number, recordSeconds: number) {
  await send("Emulation.setCPUThrottlingRate", { rate: throttle });
  await send("Page.navigate", { url: `${studio}/prototype/painter-perf?${query}&seconds=${recordSeconds}` });
  const deadline = Date.now() + 600_000;
  while (!(await evaluate<boolean>("Boolean(window.__perf && window.__perf.started)"))) {
    if (Date.now() > deadline) throw new Error(`${query}: never started`);
    await sleep(100);
  }
  const before = await metrics();
  while (!(await evaluate<boolean>("Boolean(window.__perf && window.__perf.done)"))) {
    if (Date.now() > deadline + recordSeconds * 4000) throw new Error(`${query}: never finished`);
    await sleep(250);
  }
  const after = await metrics();
  const perf = await evaluate<{ deltas: number[]; memory: { before: number | null; after: number | null }; elements: number }>("window.__perf");
  const sorted = [...perf.deltas].sort((a, b) => a - b);
  const pick = (q: number) => Math.round(sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]! * 100) / 100;
  const missed = perf.deltas.reduce((sum, delta) => sum + Math.max(0, Math.round(delta / FRAME) - 1), 0);
  const per = (name: string) => Math.round(((after[name] ?? 0) - (before[name] ?? 0)) * 1000);
  return {
    frames: perf.deltas.length,
    p50: pick(0.5),
    p95: pick(0.95),
    p99: pick(0.99),
    max: Math.round(sorted[sorted.length - 1]! * 100) / 100,
    over16_7: perf.deltas.filter((delta) => delta > FRAME * 1.25).length,
    missedFrames: missed,
    scriptMs: per("ScriptDuration"),
    recalcStyleMs: per("RecalcStyleDuration"),
    layoutMs: per("LayoutDuration"),
    taskMs: per("TaskDuration"),
    heapMB: perf.memory.after === null ? null : Math.round((perf.memory.after / 1048576) * 10) / 10,
    elements: perf.elements,
  };
}

await send("Page.enable");
await send("Runtime.enable");
await send("Performance.enable");
const cases: Record<string, unknown> = {};
for (const item of CASES.filter((candidate) => !only || only.split(",").includes(candidate.name))) {
  // Warm-up: compiles the route and builds the scene once, so dev compilation stays out of the measurement.
  await run(item.query, 1, 2);
  for (const throttle of throttles) {
    // A loaded machine can stall a page start: one retry before giving up.
    const result = await run(item.query, throttle, seconds).catch(() => run(item.query, throttle, seconds));
    cases[`${item.name}@${throttle}x`] = result;
    console.log(JSON.stringify({ label, case: `${item.name}@${throttle}x`, ...result }));
  }
}
socket.close();
chrome.kill("SIGKILL");
rmSync(profile, { recursive: true, force: true });

const all = existsSync(out) ? (JSON.parse(readFileSync(out, "utf8")) as Record<string, unknown>) : {};
all[label] = { at: new Date().toISOString(), seconds, viewport: "540x960 stage, DPR 1, headless Chrome, next dev", cases };
writeFileSync(out, `${JSON.stringify(all, null, 2)}\n`);
console.log(out);
