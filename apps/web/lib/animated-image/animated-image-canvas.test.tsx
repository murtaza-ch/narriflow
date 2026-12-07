import { expect, test } from "bun:test";

// The component needs a DOM, so it runs in the repo's happy-dom fixture subprocess, which keeps browser globals out of this process.
test("AnimatedImageCanvas: thumbnail until painted, failure note, retry on a new URL, safe unmount", async () => {
	const child = Bun.spawn(["bun", "test", "./animated-image-canvas.browser.fixture.tsx"], {
		cwd: import.meta.dir,
		stdout: "pipe",
		stderr: "pipe",
	});
	const [exitCode, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
	if (exitCode !== 0) throw new Error(`${stdout}\n${stderr}`);
	expect(exitCode).toBe(0);
}, 30_000);
