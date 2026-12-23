import { expect, test } from "bun:test";
import { searchEveryStatus, showAllBeside } from "./default-view";

const failed = ["failed", "dead_letter"];

test("a search started in the Failed view looks through every status", () => {
  expect(searchEveryStatus({ status: ["dead_letter", "failed"] }, { q: "an-id" }, failed)).toEqual({ q: "an-id", status: undefined });
});

test("a status picked for the search stays", () => {
  expect(searchEveryStatus({ status: ["running"] }, { q: "a" }, failed)).toEqual({ q: "a", status: ["running"] });
  expect(searchEveryStatus({ status: failed, q: "a" }, { q: "ab" }, failed)).toEqual({ q: "ab", status: failed });
  expect(searchEveryStatus({ status: failed }, { sort: "updatedAt:asc" }, failed)).toEqual({ sort: "updatedAt:asc", status: failed });
});

test("the URL says All only while nothing filters the list", () => {
  expect(showAllBeside({ sort: "updatedAt:asc" })).toEqual({ show: "all" });
  expect(showAllBeside({ status: failed })).toEqual({ show: undefined });
});
