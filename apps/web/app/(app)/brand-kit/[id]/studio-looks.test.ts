import { expect, test } from "bun:test";

// Isolate DOM globals and module mocks from the rest of the web suite.
test("the studio's look draft saves once, locks while saving and comes back after leaving", async () => {
  const child = Bun.spawn(["bun", "test", "./studio-looks.browser.fixture.tsx"], {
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
