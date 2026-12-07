import { expect, test } from "bun:test";

// The mounted tests need a DOM: run them in their own process so happy-dom's globals reach no other suite.
test("My library panel and the graphic image slot, mounted (library-panel.browser.fixture.tsx)", async () => {
  const child = Bun.spawn(["bun", "test", "--timeout", "60000", "./library-panel.browser.fixture.tsx"], {
    cwd: import.meta.dir,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  if (code !== 0) throw new Error(`${stdout}\n${stderr}`);
  expect(code).toBe(0);
}, 180_000);
