import { describe, expect, test } from "bun:test";
import type { TextOutputType } from "@narriflow/validators";
import { requireShownPieces } from "./content-suite.service";

const first = "2026-12-24T10:00:00.000Z";
const second = "2026-12-24T10:05:00.000Z";

/** A Project whose saved pieces are `saved`: format to the time it was last written. */
function project(saved: Partial<Record<TextOutputType, string>>) {
  return {
    contentAsset: {
      findMany: async ({ where }: { where: { type: { in: TextOutputType[] } } }) =>
        where.type.in.flatMap((type) => (saved[type] ? [{ type, updatedAt: new Date(saved[type]) }] : [])),
    },
  } as never;
}

const changed = { code: "content_changed", kind: "conflict" };

describe("a request says which pieces it replaces", () => {
  test("the pieces on the screen are the saved ones: the request goes on", async () => {
    await requireShownPieces(project({}), "p", ["blog_post", "x_thread"], {});
    await requireShownPieces(project({ blog_post: first }), "p", ["blog_post", "x_thread"], { blog_post: first });
  });

  test("a repeated request, whose first answer was lost, is refused", async () => {
    await expect(requireShownPieces(project({ blog_post: first }), "p", ["blog_post", "x_thread"], {})).rejects.toMatchObject(changed);
    await expect(requireShownPieces(project({ blog_post: second }), "p", ["blog_post"], { blog_post: first })).rejects.toMatchObject(changed);
  });

  test("a piece that disappeared is refused, and one nobody asked for doesn't matter", async () => {
    await expect(requireShownPieces(project({}), "p", ["blog_post"], { blog_post: first })).rejects.toMatchObject(changed);
    await requireShownPieces(project({ blog_post: first, x_thread: second }), "p", ["blog_post"], { blog_post: first, x_thread: first });
  });
});
