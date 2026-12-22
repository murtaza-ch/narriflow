import { expect, test } from "bun:test";
import { compactUsd, costChange, usdColumn } from "./format";

test("shows cents on every amount of a column once any has them", () => {
  expect([1, 1.2].map(usdColumn([1, 1.2]))).toEqual(["$1.00", "$1.20"]);
  expect([1, 24].map(usdColumn([1, 24]))).toEqual(["$1", "$24"]);
});

test("reads a rise in cost as bad only from 1%", () => {
  expect(costChange(100.5, 100)).toMatchObject({ direction: "up", good: "up" });
  expect(costChange(101, 100)).toMatchObject({ direction: "up", good: "down" });
  expect(costChange(90, 100)).toMatchObject({ direction: "down", good: "down" });
});

test("writes cents in full on an axis", () => {
  expect([0.8, 15, 2500].map(compactUsd)).toEqual(["$0.80", "$15", "$2.5K"]);
});
