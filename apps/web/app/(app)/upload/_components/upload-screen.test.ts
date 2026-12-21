import { expect, test } from "bun:test";

// The mounted page mocks the router and API modules and needs DOM globals, so it runs in its own process.
test("the import page opens each new import once and keeps a form through anything else (upload-screen.browser.fixture.tsx)", async () => {
  const child = Bun.spawn(["bun", "test", "./upload-screen.browser.fixture.tsx"], { cwd: import.meta.dir, stdout: "pipe", stderr: "pipe" });
  const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  if (code !== 0) throw new Error(`${stdout}\n${stderr}`);
  expect(code).toBe(0);
}, 120_000);
