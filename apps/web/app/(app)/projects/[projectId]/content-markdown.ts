/**
 * The little Markdown the content writers use: paragraphs, `##` headings,
 * lists, bold and italics. Anything else stays as the text it is.
 */
export type MarkdownBlock =
  | { kind: "heading"; text: string }
  | { kind: "paragraph"; text: string }
  | { kind: "list"; ordered: boolean; items: string[] };
export type MarkdownSpan = { text: string; mark: "strong" | "em" | null };

const BULLET = /^\s*[-*]\s+/;
const NUMBER = /^\s*\d+[.)]\s+/;

export function markdownBlocks(markdown: string): MarkdownBlock[] {
  // A heading ends its own line, whether or not a blank line follows it.
  const chunks = markdown.replace(/^(#{1,6}\s[^\n]*)$/gm, "\n$1\n").split(/\n\s*\n/);
  return chunks.flatMap((chunk): MarkdownBlock[] => {
    const lines = chunk.split("\n").filter((line) => line.trim());
    if (lines.length === 0) return [];
    if (/^#{1,6}\s/.test(lines[0]!)) return [{ kind: "heading", text: lines[0]!.replace(/^#+\s+/, "").trim() }];
    for (const [marker, ordered] of [[BULLET, false], [NUMBER, true]] as const) {
      if (lines.every((line) => marker.test(line))) return [{ kind: "list", ordered, items: lines.map((line) => line.replace(marker, "").trim()) }];
    }
    return [{ kind: "paragraph", text: lines.map((line) => line.trim()).join("\n") }];
  });
}

export function markdownSpans(text: string): MarkdownSpan[] {
  const spans: MarkdownSpan[] = [];
  let end = 0;
  for (const match of text.matchAll(/\*\*(?!\s)(.+?)(?<!\s)\*\*|(?<![\p{L}\p{N}*])\*(?![\s*])(.+?)(?<![\s*])\*(?![\p{L}\p{N}*])/gu)) {
    if (match.index > end) spans.push({ text: text.slice(end, match.index), mark: null });
    spans.push(match[1] !== undefined ? { text: match[1], mark: "strong" } : { text: match[2]!, mark: "em" });
    end = match.index + match[0].length;
  }
  if (end < text.length) spans.push({ text: text.slice(end), mark: null });
  return spans;
}

const escapeHtml = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const spansHtml = (text: string) =>
  markdownSpans(text).map(({ text: part, mark }) => (mark ? `<${mark}>${escapeHtml(part)}</${mark}>` : escapeHtml(part))).join("").replaceAll("\n", "<br>");

/** The same piece as HTML for the clipboard, so a blog or newsletter editor pastes real headings. */
export function markdownHtml(markdown: string): string {
  return markdownBlocks(markdown).map((block) => {
    if (block.kind === "heading") return `<h2>${spansHtml(block.text)}</h2>`;
    if (block.kind === "paragraph") return `<p>${spansHtml(block.text)}</p>`;
    const tag = block.ordered ? "ol" : "ul";
    return `<${tag}>${block.items.map((item) => `<li>${spansHtml(item)}</li>`).join("")}</${tag}>`;
  }).join("");
}

export const titledHtml = (title: string, markdown: string) => `<h1>${escapeHtml(title)}</h1>${markdownHtml(markdown)}`;
