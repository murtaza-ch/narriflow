import { expect, test } from "bun:test";
import { opensNewEntry } from "./upload-entry";

test("leaving a failed import for a bare /upload opens a fresh import", () => {
  expect(opensNewEntry("project=p1", "")).toBe(true);
  expect(opensNewEntry("project=p1", "mode=caption_only")).toBe(true);
  expect(opensNewEntry("project=p1", "project=p2")).toBe(true);
});

test("Commit's own rewrite to ?project= keeps the page, and an unchanged link opens nothing", () => {
  expect(opensNewEntry("", "project=p1")).toBe(false);
  expect(opensNewEntry("url=https%3A%2F%2Fyoutu.be%2Faaaaaaaaaaa&mode=clip", "project=p1")).toBe(false);
  expect(opensNewEntry("project=p1", "project=p1")).toBe(false);
  expect(opensNewEntry("", "")).toBe(false);
});
