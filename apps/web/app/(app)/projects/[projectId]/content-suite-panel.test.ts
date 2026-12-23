import { expect, test } from "bun:test";

// The panel needs a DOM, so it runs in a happy-dom subprocess, which keeps browser globals out of this process.
test("the Repurpose tab: generate, read, rewrite one format, and what happens when that fails", async () => {
  const child = Bun.spawn(["bun", "test", "./content-suite-panel.browser.fixture.tsx"], { cwd: import.meta.dir, stdout: "pipe", stderr: "pipe" });
  const [exitCode, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  if (exitCode !== 0) throw new Error(`${stdout}\n${stderr}`);
  expect(exitCode).toBe(0);
}, 30_000);
