import { expect, test } from "bun:test";

// Isolate DOM globals and Studio context mocks from the rest of the web suite.
test("media lane shows, selects, moves, trims, stops, deletes and stays read-only", async () => {
  const child = Bun.spawn(["bun", "test", "--timeout", "60000", "./media-lane.browser.fixture.tsx"], {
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
