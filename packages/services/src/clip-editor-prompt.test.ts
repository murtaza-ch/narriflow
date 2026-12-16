import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { CLIP_EDITOR_JSON_SCHEMA, CLIP_EDITOR_SYSTEM_PROMPT, CLIP_EDITOR_USER_TEMPLATE } from "./clip-editor-prompt";
import { CLIP_EDITOR_CHAPTER_PROMPT_VERSION, CLIP_EDITOR_CHAPTER_SYSTEM_PROMPT } from "./clip-editor-prompt-chapter";
import { CLIP_EDITOR_LONG_PROMPT_VERSION, CLIP_EDITOR_LONG_SYSTEM_PROMPT } from "./clip-editor-prompt-long";

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

test("the system prompt is the v4.1-E file, byte for byte", () => {
  expect(sha256(CLIP_EDITOR_SYSTEM_PROMPT)).toBe("5b9616fe0feeb0ccf3cc113224cf97f8d77e8fb574a8de1dead2ed2d90a3ea9f");
});

test("the long system prompt is v4.1-E with the long-lengths design's 19 replacements and the judged ending check, byte for byte", () => {
  expect(CLIP_EDITOR_LONG_PROMPT_VERSION).toBe("long-v2");
  expect(sha256(CLIP_EDITOR_LONG_SYSTEM_PROMPT)).toBe("be1995e8597e55db961277abdc421a57e3d02c61f5c1d7660b4df59fbe663adb");
});

test("the chapter system prompt is long-v2 with the frozen chapter text's replacements, byte for byte", () => {
  expect(CLIP_EDITOR_CHAPTER_PROMPT_VERSION).toBe("chapter-v1");
  expect(sha256(CLIP_EDITOR_CHAPTER_SYSTEM_PROMPT)).toBe("818cae6dfa93bff6d3dcbfbe19e6d1f4a5bc3b2b0bf4fafbeeb999c213413327");
});

test("the user template is the v4.1-E file, byte for byte", () => {
  expect(sha256(CLIP_EDITOR_USER_TEMPLATE)).toBe("59d48278ec8f969ed4349924e08fc3c8db5d953abfccec5ce47c2004d8364efc");
});

test("the response schema is the judged one, key order included", () => {
  expect(sha256(JSON.stringify(CLIP_EDITOR_JSON_SCHEMA))).toBe("08540c31cbb35464aecd79411daaec145222a04abedf11a193e3abc614306a47");
});
