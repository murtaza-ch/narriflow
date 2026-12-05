import { expect, mock, test } from "bun:test";

mock.module("@/app/_components/api-provider", () => ({ useApiRuntime: () => ({}), useWorkspaceScope: () => null }));
const { postPollIntervalMs } = await import("./publishing-provider");

test("posts in flight are re-read every 5 s; otherwise every 2 min, to find posts added elsewhere", () => {
  expect(postPollIntervalMs(true)).toBe(5_000);
  expect(postPollIntervalMs(false)).toBe(120_000);
});
