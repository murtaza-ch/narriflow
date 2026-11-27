import { expect, test } from "bun:test";

// Isolate DOM globals and module mocks from the rest of the web suite.
test("a card whose recorded clip is missing draws its sample live", async () => {
  const child = Bun.spawn(["bun", "test", "./caption-preset-card-media.browser.fixture.tsx"], {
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
