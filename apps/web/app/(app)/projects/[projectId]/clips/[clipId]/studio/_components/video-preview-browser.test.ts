import { expect, test } from "bun:test";

// Isolate happy-dom globals and Emotion's default stylesheet cache from the rest of the web suite.
test("VideoPreview mounts anonymous decks and footage canvas without per-tick re-renders", async () => {
  const child = Bun.spawn(["bun", "test", "--timeout", "60000", "./video-preview.browser.fixture.tsx"], {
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
