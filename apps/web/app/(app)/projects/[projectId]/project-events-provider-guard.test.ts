import { expect, test } from "bun:test";
import { resolve } from "node:path";

// The provider needs a DOM and mocked hook modules, so it runs in the happy-dom fixture subprocess.
test("fallback refresh guard: stream flaps never cancel a pending detail read", async () => {
  const child = Bun.spawn(["bun", "test", "./apps/web/app/(app)/projects/[projectId]/project-events-provider.browser.fixture.tsx"], {
    cwd: resolve(import.meta.dir, "../../../../../.."), stdout: "pipe", stderr: "pipe",
  });
  const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  if (code !== 0) throw new Error(`${stdout}\n${stderr}`);
  expect(code).toBe(0);
});

// The real Clips tab, panel and provider on a mocked stream, in their own happy-dom process.
test("processing bar, mounted (processing-progress.browser.fixture.tsx)", async () => {
  const child = Bun.spawn(["bun", "test", "./processing-progress.browser.fixture.tsx"], { cwd: import.meta.dir, stdout: "pipe", stderr: "pipe" });
  const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  if (code !== 0) throw new Error(`${stdout}\n${stderr}`);
  expect(code).toBe(0);
}, 120_000);

// The real hub, socket client and query client against a faked server.
test("returning to a Project that finished while hidden (project-events-return.browser.fixture.tsx)", async () => {
  const child = Bun.spawn(["bun", "test", "./project-events-return.browser.fixture.tsx"], { cwd: import.meta.dir, stdout: "pipe", stderr: "pipe" });
  const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  if (code !== 0) throw new Error(`${stdout}\n${stderr}`);
  expect(code).toBe(0);
}, 120_000);
