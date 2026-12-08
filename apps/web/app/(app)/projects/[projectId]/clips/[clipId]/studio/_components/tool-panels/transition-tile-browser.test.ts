import { expect, test } from "bun:test";

// Isolate happy-dom globals and Emotion's default stylesheet cache from the rest of the web suite.
test("hover tiles share one WebGL2 context, play at display cadence, and release contexts cleanly", async () => {
  const child = Bun.spawn(["bun", "test", "--timeout", "60000", "./transition-tile.browser.fixture.tsx"], {
    cwd: import.meta.dir,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [code, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  if (code !== 0) throw new Error(`${stdout}\n${stderr}`);
  expect(code).toBe(0);
}, 120_000);
