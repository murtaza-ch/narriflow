import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { CLIP_EDITOR_JSON_SCHEMA, CLIP_EDITOR_SYSTEM_PROMPT, CLIP_EDITOR_USER_TEMPLATE } from "./clip-editor-prompt";

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

test("the system prompt is the v4.1 file, byte for byte", () => {
  expect(sha256(CLIP_EDITOR_SYSTEM_PROMPT)).toBe("7fb9e1a03b37f89f4894d6f6fe55a4f5c35fea5b1b62a23f6a4c23ca686c47d5");
});

test("the user template is the v4.1 file, byte for byte", () => {
  expect(sha256(CLIP_EDITOR_USER_TEMPLATE)).toBe("11af3a45ab004741d7f643e75f9323f6a1d9fcff5cd92b6d064363cf30b2fa48");
});

test("the response schema is the judged one, key order included", () => {
  expect(sha256(JSON.stringify(CLIP_EDITOR_JSON_SCHEMA))).toBe("08540c31cbb35464aecd79411daaec145222a04abedf11a193e3abc614306a47");
});
