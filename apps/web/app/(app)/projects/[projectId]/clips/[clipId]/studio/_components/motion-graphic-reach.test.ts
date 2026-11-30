import { expect, test } from "bun:test";

// The fixture stands in for the painters with module mocks: run it in its own process so they never reach other suites.
test("caption reach in uploaded brand fonts (motion-graphic-reach.contract.fixture.ts)", async () => {
  const child = Bun.spawn(["bun", "test", "./motion-graphic-reach.contract.fixture.ts"], { cwd: import.meta.dir, stdout: "pipe", stderr: "pipe" });
  const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  if (code !== 0) throw new Error(`${stdout}\n${stderr}`);
  expect(code).toBe(0);
}, 30_000);
