import { expect, test } from "bun:test";
import { join } from "node:path";

/** Runs a child that sends one progress report to a bridge that never answers,
 *  and returns how long its event loop stayed alive after the report went out. */
async function lingerMs(bridgeUrl: string, close: boolean) {
  const cli = join(import.meta.dir, "render-group-cli.ts");
  const script = `
    import { writeSync } from "node:fs";
    const { renderControlPorts } = await import(${JSON.stringify(cli)});
    const control = renderControlPorts(new URL(process.argv[1]), new AbortController().signal);
    const sent = performance.now();
    void control.progress(40).catch(() => {});
    await Bun.sleep(100);
    if (${close}) control.close();
    process.on("beforeExit", () => writeSync(1, String(Math.round(performance.now() - sent))));`;
  const child = Bun.spawn([process.execPath, "-e", script, bridgeUrl], { stdout: "pipe", stderr: "inherit" });
  const [output] = await Promise.all([new Response(child.stdout).text(), child.exited]);
  return Number(output);
}

test("a progress report still waiting on the bridge never holds up the CLI's exit", async () => {
  let received = 0;
  const bridge = Bun.serve({ hostname: "127.0.0.1", port: 0, idleTimeout: 0,
    fetch: async () => { received++; await Bun.sleep(8_000); return Response.json({}); } });
  try {
    const url = `http://127.0.0.1:${bridge.port}/bridge`;
    // Finishing aborts it at once; without that, its own short timeout ends it.
    const [closed, timedOut] = await Promise.all([lingerMs(url, true), lingerMs(url, false)]);
    expect(received).toBe(2);
    expect(closed).toBeLessThan(1_000);
    expect(timedOut).toBeGreaterThanOrEqual(1_900);
    expect(timedOut).toBeLessThan(4_000);
  } finally { bridge.stop(true); }
}, 20_000);
