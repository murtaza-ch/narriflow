import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** The recorders' Chrome (`cards:render`, `graphics:render`). Override with CHROME=/path/to/chrome. */
const CHROME = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

/** Runs a command to completion; rejects with the end of its stderr when it fails. */
export function run(command: string, commandArgs: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, commandArgs, { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`${command} exited ${code}: ${stderr.slice(-2000)}`))));
  });
}

/**
 * One headless Chrome with one page, over the DevTools protocol. Each job gets its own: a page is only "visible" (lazy
 * images load, animation frames run, paints land) while it is the front tab of the front window, so pages sharing one
 * browser record blank.
 */
export interface Browser {
  evaluate<T>(expression: string): Promise<T>;
  send<T>(method: string, params?: Record<string, unknown>): Promise<T>;
  close(): void;
}

/** A Chrome whose page is `width` × `height` CSS px at `deviceScaleFactor` (default 2). */
export async function launchBrowser(viewport: { width: number; height: number; deviceScaleFactor?: number }): Promise<Browser> {
  const profile = mkdtempSync(join(tmpdir(), "recorder-chrome-"));
  const port = 9300 + Math.floor(Math.random() * 600);
  const chrome = spawn(CHROME, [
    "--headless=new",
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    "--hide-scrollbars",
    "--mute-audio",
    "--no-first-run",
    "--no-default-browser-check",
    "about:blank",
  ], { stdio: "ignore" });
  let url: string | null = null;
  for (let attempt = 0; attempt < 100 && !url; attempt++) {
    try {
      url = ((await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()) as { webSocketDebuggerUrl: string }).webSocketDebuggerUrl;
    } catch {
      await Bun.sleep(100);
    }
  }
  if (!url) throw new Error("Chrome did not start");
  const socket = new WebSocket(url);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = reject;
  });
  let nextId = 0;
  const pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  socket.onmessage = (event) => {
    const message = JSON.parse(String(event.data)) as { id?: number; result?: unknown; error?: { message: string } };
    if (message.id === undefined) return;
    const waiter = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) waiter?.reject(new Error(message.error.message));
    else waiter?.resolve(message.result);
  };
  const raw = <T>(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<T> => {
    const id = ++nextId;
    socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    return new Promise<T>((resolve, reject) => pending.set(id, { resolve: resolve as (value: unknown) => void, reject }));
  };
  const { targetInfos } = await raw<{ targetInfos: { targetId: string; type: string }[] }>("Target.getTargets");
  const page = targetInfos.find((target) => target.type === "page");
  if (!page) throw new Error("Chrome has no page");
  const { sessionId } = await raw<{ sessionId: string }>("Target.attachToTarget", { targetId: page.targetId, flatten: true });
  const send = <T>(method: string, params: Record<string, unknown> = {}) => raw<T>(method, params, sessionId);
  await send("Page.enable");
  await send("Emulation.setFocusEmulationEnabled", { enabled: true });
  await send("Emulation.setDeviceMetricsOverride", { width: viewport.width, height: viewport.height, deviceScaleFactor: viewport.deviceScaleFactor ?? 2, mobile: false });
  return {
    send,
    async evaluate<T>(expression: string): Promise<T> {
      const result = await send<{ result: { value: T }; exceptionDetails?: { text: string } }>("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      if (result.exceptionDetails) throw new Error(`${expression.slice(0, 120)}: ${result.exceptionDetails.text}`);
      return result.result.value;
    },
    close() {
      socket.close();
      chrome.kill();
      rmSync(profile, { recursive: true, force: true });
    },
  };
}
