import { expect, test } from "bun:test";

// The fixture mocks shared modules, so it runs in a process of its own.
test("deleting from the Exports page, mounted (exports-screen.browser.fixture.tsx)", async () => {
	const child = Bun.spawn(["bun", "test", "./exports-screen.browser.fixture.tsx"], { cwd: import.meta.dir, stdout: "pipe", stderr: "pipe" });
	const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
	expect(code, `${stdout}\n${stderr}`).toBe(0);
}, 60_000);
