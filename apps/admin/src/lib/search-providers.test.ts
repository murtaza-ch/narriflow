import { expect, test } from "bun:test";
import { answersEarlierText } from "./search-providers";

test("results can be picked only when they answer what is typed now", () => {
  expect(answersEarlierText("acme ", "acme", false)).toBe(false);
  // Typed on, before the pause that sends it.
  expect(answersEarlierText("acme co", "acme", false)).toBe(true);
  // Sent, with the last answer still shown in its place.
  expect(answersEarlierText("acme co", "acme co", true)).toBe(true);
});
