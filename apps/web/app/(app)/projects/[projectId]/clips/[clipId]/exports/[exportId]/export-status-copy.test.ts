import { describe, expect, test } from "bun:test";
import { exportStatusCopy } from "./export-delivery-client";

const variant = (status: string, errorCode: string | null) => ({ status, errorCode }) as never;

describe("a failed export", () => {
	test("says why its first failed format failed", () => {
		expect(exportStatusCopy({ status: "failed", variants: [variant("failed", "render_deadline_exceeded")] }).detail).toBe(
			"This clip took too long to render. Try again, or choose 1080p if you exported in 4K.",
		);
	});

	test("still says a render failed when the code has no message of its own", () => {
		expect(exportStatusCopy({ status: "failed", variants: [variant("failed", null)] }).detail).toBe("A clip failed to render. Try rendering it again.");
	});
});
