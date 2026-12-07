import { expect, test } from "bun:test";

// The mounted tests need a DOM: run them in their own process so happy-dom's globals and the Studio
// context mock reach no other suite.
test("Media Overlay canvas: select, drag, scale, rotate and the Crop dialog, mounted (media-overlay-canvas.browser.fixture.tsx)", async () => {
  const child = Bun.spawn(["bun", "test", "./media-overlay-canvas.browser.fixture.tsx"], { cwd: import.meta.dir, stdout: "pipe", stderr: "pipe" });
  const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  if (code !== 0) throw new Error(`${stdout}\n${stderr}`);
  expect(code).toBe(0);
}, 60_000);
