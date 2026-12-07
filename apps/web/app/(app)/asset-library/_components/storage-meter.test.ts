import { expect, test } from "bun:test";
import { fontSlotsText, freeText } from "./storage-meter";

const MIB = 1024 ** 2;
const GIB = 1024 ** 3;

test("free space keeps a decimal from 100 GB and never rounds up to the limit", () => {
  expect(freeText(69 * MIB, 250 * GIB)).toEqual({ label: "Free", value: "249.9 GB" });
  expect(freeText(0, 250 * GIB)).toEqual({ label: "Free", value: "250.0 GB" });
  expect(freeText(97 * GIB, 100 * GIB)).toEqual({ label: "Free", value: "3.0 GB" });
  expect(freeText(100 * GIB, 100 * GIB)).toEqual({ label: "Free", value: "0 MB" });
});

test("over the limit it says by how much", () => {
  expect(freeText(262 * GIB, 250 * GIB)).toEqual({ label: "Over by", value: "12.0 GB" });
});

test("font slots show the cap only when the plan has one", () => {
  expect(fontSlotsText({ used: 3, limit: 20 })).toBe("3 of 20");
  expect(fontSlotsText({ used: 7, limit: null })).toBe("7");
});
