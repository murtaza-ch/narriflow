import { describe, expect, test } from "bun:test";
import {
  assetLibraryMediaListQuerySchema,
  assetLibraryMediaRowSchema,
  assetLibrarySummarySchema,
  decodeAssetLibraryCursor,
  encodeAssetLibraryCursor,
} from "./asset-library";

const ID = "00000000-0000-4000-8000-000000000001";
const cursor = { w: ID, k: "all", t: "2026-12-07T10:00:00.123Z", i: ID } as const;

describe("asset library read schemas", () => {
  test("a list query defaults to the first page of 48 and coerces query strings", () => {
    expect(assetLibraryMediaListQuerySchema.parse({})).toEqual({ kind: "all", limit: 48 });
    expect(assetLibraryMediaListQuerySchema.parse({ kind: "audio", limit: "12" })).toEqual({ kind: "audio", limit: 12 });
  });

  test.each([{ limit: 0 }, { limit: 49 }, { limit: 1.5 }, { limit: "x" }, { kind: "font" }, { cursor: "" }, { other: 1 }])("rejects %j", (query) => {
    expect(assetLibraryMediaListQuerySchema.safeParse(query).success).toBe(false);
  });

  test("a cursor round-trips and only this module's text decodes", () => {
    const text = encodeAssetLibraryCursor(cursor);
    expect(text).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(decodeAssetLibraryCursor(text)).toEqual(cursor);
    for (const bad of ["", "abc", "====", btoa("[]"), btoa(JSON.stringify({ ...cursor, extra: 1 })), btoa(JSON.stringify({ ...cursor, t: "2026-12-07" }))]) {
      expect(decodeAssetLibraryCursor(bad)).toBeNull();
    }
  });

  test.each([
    "2026-99-07T10:00:00.000Z", "2026-13-01T00:00:00.000Z", "2026-02-30T00:00:00.000Z", "2025-02-29T00:00:00.000Z",
    "2026-12-07T24:00:00.000Z", "2026-12-07T10:60:00.000Z", "2026-12-07T10:00:60.000Z", "0000-01-01T00:00:00.000Z",
  ])("a cursor with the impossible instant %s does not decode", (t) => {
    expect(decodeAssetLibraryCursor(encodeAssetLibraryCursor({ ...cursor, t }))).toBeNull();
  });

  test("a leap day and the first and last millisecond of a year decode", () => {
    for (const t of ["2028-02-29T12:00:00.000Z", "2026-01-01T00:00:00.000Z", "2026-12-31T23:59:59.999Z", "0001-01-01T00:00:00.000Z"]) {
      expect(decodeAssetLibraryCursor(encodeAssetLibraryCursor({ ...cursor, t }))).toEqual({ ...cursor, t });
    }
  });

  test("the row and summary shapes", () => {
    const row = { id: ID, kind: "audio", animated: false, title: "t", contentType: "audio/mpeg", sizeBytes: 5, width: null, height: null, durationSec: 3, fingerprint: "f", thumbnailUrl: null, createdAt: "2026-12-07T10:00:00.000Z" };
    expect(assetLibraryMediaRowSchema.parse(row)).toEqual(row);
    expect(assetLibraryMediaRowSchema.safeParse({ ...row, kind: "font" }).success).toBe(false);
    const summary = { storage: { usedBytes: 1, reservedBytes: 0, limitBytes: 2 }, fonts: { used: 0, limit: null }, requirement: { requiredTier: "pro", message: "m" }, canManage: true };
    expect(assetLibrarySummarySchema.parse(summary)).toEqual(summary);
    expect(assetLibrarySummarySchema.parse({ ...summary, requirement: null }).requirement).toBeNull();
  });
});
