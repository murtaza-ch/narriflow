import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

// The mounted tests need a DOM: run them in their own process so happy-dom's globals reach no other suite.
test("Media Overlay painter, mounted (media-overlay-layer.browser.fixture.tsx)", async () => {
  const child = Bun.spawn(["bun", "test", "./media-overlay-layer.browser.fixture.tsx"], { cwd: import.meta.dir, stdout: "pipe", stderr: "pipe" });
  const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  if (code !== 0) throw new Error(`${stdout}\n${stderr}`);
  expect(code).toBe(0);
}, 30_000);

test("the painter has one GIF path: no ImageDecoder, no GIF in an <img>, no modulo on media time", async () => {
  const source = await readFile(join(import.meta.dir, "media-overlay-layer.tsx"), "utf8");
  expect(source).not.toContain("ImageDecoder");
  expect(source).not.toMatch(/\.gif|image\/gif/);
  // No `%` anywhere: the player reduces media time modulo the loop with the export's function.
  expect(source).not.toContain("%");
  expect(source).toContain("AnimatedImageCanvas");
});
