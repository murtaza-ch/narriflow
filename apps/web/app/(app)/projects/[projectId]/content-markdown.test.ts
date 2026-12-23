import { describe, expect, test } from "bun:test";
import { markdownBlocks, markdownHtml, markdownSpans, titledHtml } from "./content-markdown";

describe("the writers' Markdown", () => {
  test("reads headings, paragraphs and lists, with or without blank lines round a heading", () => {
    expect(markdownBlocks("He came early.\n## The oven\nIt died.\n\n- one\n- two\n\n1. first\n2. second")).toEqual([
      { kind: "paragraph", text: "He came early." },
      { kind: "heading", text: "The oven" },
      { kind: "paragraph", text: "It died." },
      { kind: "list", ordered: false, items: ["one", "two"] },
      { kind: "list", ordered: true, items: ["first", "second"] },
    ]);
  });

  test("a line that only looks like a list stays a paragraph", () => {
    expect(markdownBlocks("- one\nand then he left")).toEqual([{ kind: "paragraph", text: "- one\nand then he left" }]);
    expect(markdownBlocks("2 * 3 * 4 is 24")).toEqual([{ kind: "paragraph", text: "2 * 3 * 4 is 24" }]);
  });

  test("marks bold and italics, and leaves other stars alone", () => {
    expect(markdownSpans("A **very** *cold* oven")).toEqual([
      { text: "A ", mark: null }, { text: "very", mark: "strong" }, { text: " ", mark: null }, { text: "cold", mark: "em" }, { text: " oven", mark: null },
    ]);
    expect(markdownSpans("2 * 3 * 4")).toEqual([{ text: "2 * 3 * 4", mark: null }]);
  });

  test("HTML for the clipboard escapes what the text says", () => {
    expect(markdownHtml("Cook <b>first</b> & **eat**\n\n- a")).toBe("<p>Cook &lt;b&gt;first&lt;/b&gt; &amp; <strong>eat</strong></p><ul><li>a</li></ul>");
    expect(titledHtml("Salt & fire", "## Heat")).toBe("<h1>Salt &amp; fire</h1><h2>Heat</h2>");
  });
});
