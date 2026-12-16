import { expect, spyOn, test } from "bun:test";
import { getPrismaClient } from "@prisma/client/runtime/client";
import { emptyPgAdapter } from "./testing";

/** A generated client's config over an empty schema. `graph` names the encoded parameter graph: three zero counts, then padding Prisma never reads. */
const clientOver = (graph: string) => new (getPrismaClient({
  runtimeDataModel: { models: {}, enums: {}, types: {} }, parameterizationSchema: { strings: [], graph }, previewFeatures: [],
  clientVersion: "7.7.0", engineVersion: "0", activeProvider: "postgresql", inlineSchema: "",
} as unknown as Parameters<typeof getPrismaClient>[0]))({ adapter: emptyPgAdapter() });

test("clients of one schema decode its parameter graph once between them, through patches/@prisma%2Fclient", () => {
  const decodes = spyOn(Buffer, "from");
  const decoded = () => decodes.mock.calls.flatMap(([value, encoding]) => encoding === ("base64url" as never) ? [value as unknown as string] : []);
  try {
    for (let client = 0; client < 3; client++) clientOver("AAAAAAAA");
    expect(decoded()).toEqual(["AAAAAAAA"]);
    // Another schema's graph is its own.
    clientOver("AAAABBBB");
    clientOver("AAAAAAAA");
    expect(decoded()).toEqual(["AAAAAAAA", "AAAABBBB"]);
  } finally { decodes.mockRestore(); }
});
