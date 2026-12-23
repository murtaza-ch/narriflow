import { describe, expect, test } from "bun:test";
import { exportStatusCopy } from "./export-delivery-client";

const variant = (status: string, errorCode: string | null) => ({ status, errorCode }) as never;

describe("a failed export", () => {
	test("says why its first failed format failed", () => {
		expect(exportStatusCopy({ status: "failed", progress: 100, variants: [variant("failed", "render_deadline_exceeded")] }).detail).toBe(
			"This clip took too long to render. Try again, or choose 1080p if you exported in 4K.",
		);
	});

	test("still says a render failed when the code has no message of its own", () => {
		expect(exportStatusCopy({ status: "failed", progress: 100, variants: [variant("failed", null)] }).detail).toBe("A clip failed to render. Try rendering it again.");
	});
});

describe("an export in progress", () => {
	const detail = (status: "queued" | "rendering", progress: number) => exportStatusCopy({ status, progress, variants: [variant("rendering", null)] }).detail;

	test("names the step it is on", () => {
		expect(detail("queued", 0)).toBe("Getting your clip ready to render.");
		expect(detail("rendering", 45)).toBe("Rendering your saved version.");
		expect(detail("rendering", 90)).toBe("Almost done. Saving the file.");
	});
});
