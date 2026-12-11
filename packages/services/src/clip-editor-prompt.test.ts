import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { CLIP_EDITOR_JSON_SCHEMA, CLIP_EDITOR_SYSTEM_PROMPT, CLIP_EDITOR_USER_TEMPLATE } from "./clip-editor-prompt";

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

test("the system prompt is the judged v3.3 file, byte for byte", () => {
  expect(sha256(CLIP_EDITOR_SYSTEM_PROMPT)).toBe("1f0bd367de15833fccde9130d59e37317e43d62525c09f4100f4f9a28c7ebb04");
});

test("the user template is the judged file, byte for byte", () => {
  expect(sha256(CLIP_EDITOR_USER_TEMPLATE)).toBe("9d1672b8f63b094ae1f02c61575d4e1392dcbd6f34f728c63f1b59ec19aed101");
});

test("the response schema is the judged one, key order included", () => {
  expect(sha256(JSON.stringify(CLIP_EDITOR_JSON_SCHEMA))).toBe("08540c31cbb35464aecd79411daaec145222a04abedf11a193e3abc614306a47");
});
