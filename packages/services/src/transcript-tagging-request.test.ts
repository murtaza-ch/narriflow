import { expect, test } from "bun:test";
import { requestTaggingReport, type TaggingModel } from "./transcript-tagging-request";

async function sentBody(model: TaggingModel) {
  let body: Record<string, unknown> = {};
  await requestTaggingReport(
    { apiKey: "test", deadline: Date.now() + 60_000, maxOutputTokens: 100, fetch: async (_url, init) => {
      body = JSON.parse(String(init?.body));
      return new Response("", { status: 500 });
    } },
    model,
    { system: "s", user: "u", schemaName: "x", schema: {} },
  );
  return body;
}

test("a model with a service tier asks for it; one without leaves the project default", async () => {
  expect((await sentBody({ model: "m", reasoningEffort: "low", serviceTier: "priority" })).service_tier).toBe("priority");
  expect(await sentBody({ model: "m", reasoningEffort: "low" })).not.toHaveProperty("service_tier");
});
