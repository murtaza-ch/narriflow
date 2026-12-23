import { describe, expect, test } from "bun:test";
import {
  ALL_TEXT_OUTPUT_TYPES,
  answerJsonSchema,
  CONTENT_REWRITE_NOTE_MAX,
  contentAssetSchema,
  contentAssetText,
  contentBriefSchema,
  contentChapterLines,
  contentClock,
  contentDraftSchemas,
  contentVersions,
  generateContentSuiteRequestSchema,
  TEXT_OUTPUT_TYPE_LABELS,
} from ".";

const accepts = (request: object) => generateContentSuiteRequestSchema.safeParse({ replaces: {}, ...request }).success;

describe("what may be asked for", () => {
  test("no types means every format, and every format has a label", () => {
    expect(generateContentSuiteRequestSchema.parse({ replaces: {} }).types).toEqual([...ALL_TEXT_OUTPUT_TYPES]);
    expect(Object.keys(TEXT_OUTPUT_TYPE_LABELS)).toEqual([...ALL_TEXT_OUTPUT_TYPES]);
  });

  test("a format may be asked for once, and only ones that exist", () => {
    expect(accepts({ types: ["blog_post", "blog_post"] })).toBe(false);
    expect(accepts({ types: ["newsletter_excerpt"] })).toBe(false);
    expect(accepts({ types: [] })).toBe(false);
  });

  test("a note says what to change about one format", () => {
    expect(generateContentSuiteRequestSchema.parse({ types: ["newsletter"], note: "  shorter ", replaces: {} }).note).toBe("shorter");
    expect(accepts({ types: ["newsletter", "blog_post"], note: "shorter" })).toBe(false);
    expect(accepts({ note: "shorter" })).toBe(false);
    expect(accepts({ types: ["newsletter"], note: "x".repeat(CONTENT_REWRITE_NOTE_MAX + 1) })).toBe(false);
  });

  test("every request names the pieces it was made from, even when there are none", () => {
    const updatedAt = "2026-12-24T10:00:00.000Z";
    expect(contentVersions([{ type: "newsletter", updatedAt }])).toEqual({ newsletter: updatedAt });
    expect(accepts({ replaces: contentVersions([{ type: "newsletter", updatedAt }]) })).toBe(true);
    expect(accepts({ replaces: undefined })).toBe(false);
    expect(accepts({ replaces: { newsletter_excerpt: updatedAt } })).toBe(false);
    expect(accepts({ replaces: { newsletter: "yesterday" } })).toBe(false);
  });
});

describe("a stored piece", () => {
  const stored = { id: "11111111-1111-4111-8111-111111111111", projectId: "22222222-2222-4222-8222-222222222222", createdAt: "2026-12-24T10:00:00.000Z", updatedAt: "2026-12-24T10:00:00.000Z" };

  test("holds the content of its own format", () => {
    expect(contentAssetSchema.safeParse({ ...stored, type: "x_thread", content: { posts: ["One"] } }).success).toBe(true);
    expect(contentAssetSchema.safeParse({ ...stored, type: "x_thread", content: { body: "One" } }).success).toBe(false);
    expect(contentAssetSchema.safeParse({ ...stored, type: "x_thread", content: { posts: [] } }).success).toBe(false);
  });
});

describe("a piece as text", () => {
  test("clocks are written the way YouTube reads chapter marks", () => {
    expect([0, 65.9, 599, 3727].map(contentClock)).toEqual(["0:00", "1:05", "9:59", "1:02:07"]);
    expect(contentChapterLines([{ startSec: 0, title: "Start" }, { startSec: 75, title: "The fire" }])).toBe("0:00 Start\n1:15 The fire");
  });

  test("each format reads as it will be pasted, with empty parts left out", () => {
    expect(contentAssetText({ type: "blog_post", content: { title: "Opening night", body: "He came early." } })).toBe("# Opening night\n\nHe came early.");
    expect(contentAssetText({ type: "x_thread", content: { posts: ["One", "Two"] } })).toBe("One\n\nTwo");
    expect(contentAssetText({ type: "newsletter", content: { subject: "Early", preview: "", body: "He came early." } })).toBe("Subject: Early\n\nHe came early.");
    expect(contentAssetText({ type: "show_notes", content: { title: "Ep 1", summary: "A night.", chapters: [], takeaways: ["Cook first."], mentioned: [] } })).toBe("Ep 1\n\nA night.\n\nTakeaways\n- Cook first.");
    expect(contentAssetText({ type: "quote_cards", content: { quotes: [{ text: "Cook first.", speaker: "Dana", startSec: 3 }, { text: "Eat.", speaker: null, startSec: 9 }] } })).toBe('"Cook first."\nDana\n\n"Eat."');
  });
});

describe("what the models are asked to answer", () => {
  /** Strict JSON answers need every object closed and every key required. */
  function looseObjects(schema: unknown, path = "answer"): string[] {
    if (Array.isArray(schema)) return schema.flatMap((item, index) => looseObjects(item, `${path}[${index}]`));
    if (typeof schema !== "object" || schema === null) return [];
    const node = schema as Record<string, unknown>;
    const keys = Object.keys((node.properties as object | undefined) ?? {});
    const loose = node.type === "object" && (node.additionalProperties !== false || keys.some((key) => !(node.required as string[]).includes(key)));
    return [...(loose ? [path] : []), ...Object.entries(node).flatMap(([key, value]) => looseObjects(value, `${path}.${key}`))];
  }

  test("every answer schema is strict all the way down", () => {
    for (const schema of [contentBriefSchema, ...Object.values(contentDraftSchemas)]) {
      const answer = answerJsonSchema(schema);
      expect(answer).toMatchObject({ type: "object" });
      expect(answer).not.toHaveProperty("$schema");
      expect(looseObjects(answer)).toEqual([]);
    }
  });
});
