import { expect, test } from "bun:test";

// Isolate DOM globals and Studio context mocks from the rest of the web suite; the child gets the same timeout.
test("a pending graphic placement is dropped when the preview changes under it (motion-graphic-placement.browser.fixture.tsx)", async () => {
  const child = Bun.spawn(["bun", "test", "--timeout", "60000", "./motion-graphic-placement.browser.fixture.tsx"], { cwd: import.meta.dir, stdout: "pipe", stderr: "pipe" });
  const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  if (code !== 0) throw new Error(`${stdout}\n${stderr}`);
  expect(code).toBe(0);
}, 120_000);
