import { describe, expect, test } from "bun:test";
import type { S3Client } from "@aws-sdk/client-s3";
import { createClosureListingStorage } from "./workspace-closure-storage";

const config = { accountId: "a".repeat(32), bucket: "narriflow-dev", accessKeyId: "k", secretAccessKey: "s" } as never;
const prefix = "notifications/00000000-0000-4000-8000-000000000001/";

function storage(body: Record<string, unknown>, status = 200) {
	const client = { send: async () => ({ $metadata: { httpStatusCode: status }, ...body }) } as unknown as S3Client;
	return createClosureListingStorage(config, { client });
}

describe("closure listing confirmation", () => {
	test("a stated empty page is empty", async () => {
		expect(await storage({ IsTruncated: false, KeyCount: 0 }).listPage(prefix, { continuationToken: null, limit: 1 })).toEqual({ keys: [], next: null });
	});

	test("a 200 with an empty body is not a listing", async () => {
		await expect(storage({}).listPage(prefix, { continuationToken: null, limit: 1 })).rejects.toThrow("closure_listing_unconfirmed");
	});

	test("a body without KeyCount, or a KeyCount that disagrees with the keys, is not a listing", async () => {
		await expect(storage({ IsTruncated: false }).listPage(prefix, { continuationToken: null, limit: 1 })).rejects.toThrow("closure_listing_unconfirmed");
		await expect(storage({ IsTruncated: false, KeyCount: 1 }).listPage(prefix, { continuationToken: null, limit: 1 })).rejects.toThrow("closure_listing_unconfirmed");
	});

	test("a truncated page needs its continuation token", async () => {
		const page = { IsTruncated: true, KeyCount: 1, Contents: [{ Key: `${prefix}a.json` }] };
		await expect(storage(page).listPage(prefix, { continuationToken: null, limit: 1 })).rejects.toThrow("closure_listing_unconfirmed");
		expect(await storage({ ...page, NextContinuationToken: "t" }).listPage(prefix, { continuationToken: null, limit: 1 })).toEqual({ keys: [`${prefix}a.json`], next: "t" });
	});
});
