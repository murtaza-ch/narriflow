import { describe, expect, test } from "bun:test";
import { ApiError } from "@narriflow/api-client";
import { publishingKeys } from "@narriflow/api-client/publishing";
import { workspaceNoticeReads } from "@narriflow/api-client/progress";
import { CancelledError, QueryClient } from "@tanstack/react-query";
import { ignoreSupersededRead, isUncertainFailure, publishingQueries } from "./publishing-client";

const scope = { userId: "user_1", workspaceId: "workspace_1" };
const runtime = { transport: {} as never };
const window = { from: "2026-10-01T00:00:00.000Z", to: "2026-10-31T23:59:59.999Z" };

describe("publishing queries", () => {
	test("the calendar is keyed inside one identity and Workspace, by its window", () => {
		expect(publishingQueries.calendar(runtime, scope, window).queryKey).toEqual(publishingKeys.calendar(scope, window));
		expect(publishingKeys.calendar(scope, window).slice(0, 4)).toEqual(["nf", "user_1", "workspace_1", "publishing"]);
	});

	test("the calendar and queue never poll: a publishing notice re-reads them and the Project's posts, not the accounts", async () => {
		const queryClient = new QueryClient();
		const project = "50000000-0000-4000-8000-000000000001";
		const reads = [
			publishingQueries.calendar(runtime, scope, window),
			publishingQueries.queue(runtime, scope),
			{ queryKey: [...publishingKeys.projectPosts(scope, project), "active"] },
			publishingQueries.accounts(runtime, scope),
		];
		for (const options of reads) {
			expect(options).not.toHaveProperty("refetchInterval");
			queryClient.setQueryData(options.queryKey, {});
		}
		await Promise.all(workspaceNoticeReads(scope, "publishing", project).map((filters) => queryClient.invalidateQueries(filters)));
		expect(reads.map((options) => queryClient.getQueryState(options.queryKey)?.isInvalidated)).toEqual([true, true, true, false]);
	});

	test("the guidance read uses the key the Workspace guidance setting invalidates", () => {
		expect(publishingQueries.guidance(runtime, scope).queryKey).toEqual(["nf", "user_1", "workspace_1", "publishing", "guidance"]);
	});
});

describe("uncertain failures", () => {
	const failure = (status: number) => new ApiError({ code: "x", message: "x", status });
	test("conflicts, outages and unreachable APIs are re-read; plain refusals are not", () => {
		for (const status of [0, 409, 500, 503]) expect(isUncertainFailure(failure(status))).toBe(true);
		for (const status of [400, 402, 403, 404, 422, 429]) expect(isUncertainFailure(failure(status))).toBe(false);
	});
});

describe("superseded reads", () => {
	test("a read a newer one cancelled is not a failure", () => {
		expect(() => ignoreSupersededRead(new CancelledError())).not.toThrow();
	});

	test("a real failure still surfaces", () => {
		const failure = new Error("Network down");
		expect(() => ignoreSupersededRead(failure)).toThrow(failure);
	});
});
