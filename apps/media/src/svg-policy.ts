import { SaxesParser } from "saxes";

/** `ASSET_LIBRARY_SVG_MAX_BYTES` in `@narriflow/validators` pricing (the barrel is too slow to load per job). */
export const SVG_MAX_BYTES = 10 * 1024 ** 2;

export type SvgPolicyResult = { ok: true } | { ok: false; code: "visual_asset_svg_unsupported" | "visual_asset_svg_text" };

const SVG_NS = "http://www.w3.org/2000/svg";
const XLINK_NS = "http://www.w3.org/1999/xlink";
const XML_NS = "http://www.w3.org/XML/1998/namespace";
/** librsvg follows XInclude, so it is refused like an embedded picture, although it is another namespace. */
const XINCLUDE_NS = "http://www.w3.org/2001/XInclude";

const TEXT_ELEMENTS = new Set(["text", "tspan", "textPath", "tref"]);
const EMBEDDING_ELEMENTS = new Set(["image", "feImage", "foreignObject", "script"]);
/** Attributes the renderer reads as CSS and that can hold `url(`. */
const CSS_ATTRIBUTES = new Set(["style", "fill", "stroke", "clip-path", "mask", "filter", "marker", "marker-start", "marker-mid", "marker-end", "cursor"]);
/** `url(` whose target is not a same-document fragment. */
const FOREIGN_URL = /url\((?!\s*["']?#)/i;

const unsupported = { ok: false, code: "visual_asset_svg_unsupported" } as const;

/** Text that may load something: a non-fragment `url(`, `@import`, and in CSS a backslash escape or a comment that could hide either. */
function loadsSomething(value: string, css: boolean) {
  return FOREIGN_URL.test(value) || /@import/i.test(value) || (css && (value.includes("\\") || value.includes("/*")));
}

/** Stops the parse; every early rule gives `visual_asset_svg_unsupported`. */
function refuse(): never { throw new Error("svg_policy_refused"); }

/**
 * The SVG subset Narriflow converts (plan D3, ticket 28): a pure check of the bytes, run before any renderer sees them.
 * Rules 1 to 7 (size, compression, encoding, well-formedness, DOCTYPE, processing instructions, root) refuse at once;
 * live text is reported ahead of the embedding and loading rules, so a file with both gets the text message.
 * Elements and attributes in other namespaces (editor metadata) are ignored, except XInclude.
 */
export function checkSvgPolicy(bytes: Uint8Array): SvgPolicyResult {
  if (bytes.length > SVG_MAX_BYTES) return unsupported;
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) return unsupported;
  const bom = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  if ((bytes[0] === 0xfe && bytes[1] === 0xff) || (bytes[0] === 0xff && bytes[1] === 0xfe) || bytes.subarray(0, 4).includes(0)) return unsupported;
  let source: string;
  try { source = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bom ? bytes.subarray(3) : bytes); }
  catch { return unsupported; }

  let rootSeen = false, text = false, late = false;
  let styleDepth = 0, styleText = "";
  const parser = new SaxesParser<{ xmlns: true; position: false }>({ xmlns: true, position: false });
  parser.on("xmldecl", decl => { if (decl.encoding !== undefined && decl.encoding.toLowerCase() !== "utf-8") refuse(); });
  parser.on("doctype", doctype => { if (doctype.includes("[")) refuse(); });
  // The XML declaration arrives as `xmldecl`; every other processing instruction is refused.
  parser.on("processinginstruction", () => { refuse(); });
  parser.on("opentag", tag => {
    const attributes = Object.values(tag.attributes);
    const plain = (name: string) => attributes.find(attribute => attribute.uri === "" && attribute.local === name)?.value.trim();
    if (!rootSeen) {
      rootSeen = true;
      if (tag.uri !== SVG_NS || tag.local !== "svg" || (!plain("viewBox") && !(plain("width") && plain("height")))) refuse();
    }
    if (attributes.some(attribute => attribute.uri === XML_NS && attribute.local === "base") || tag.uri === XINCLUDE_NS) late = true;
    if (tag.uri !== SVG_NS) return;
    if (TEXT_ELEMENTS.has(tag.local)) text = true;
    if (EMBEDDING_ELEMENTS.has(tag.local)) late = true;
    for (const attribute of attributes) {
      if (attribute.uri !== "" && attribute.uri !== XLINK_NS) continue;
      if (attribute.local === "href" && tag.local !== "a" && !attribute.value.trim().startsWith("#")) late = true;
      if (attribute.uri === "" && loadsSomething(attribute.value, CSS_ATTRIBUTES.has(attribute.local))) late = true;
    }
    if (tag.local === "style") styleDepth += 1;
  });
  // Text split by an XML comment is joined before the check, as the renderer joins it.
  parser.on("text", value => { if (styleDepth > 0) styleText += value; });
  parser.on("cdata", value => { if (styleDepth > 0) styleText += value; });
  parser.on("closetag", tag => {
    if (tag.uri !== SVG_NS || tag.local !== "style") return;
    styleDepth -= 1;
    if (styleDepth === 0) { if (loadsSomething(styleText, true)) late = true; styleText = ""; }
  });
  try { parser.write(source).close(); }
  catch { return unsupported; }
  if (text) return { ok: false, code: "visual_asset_svg_text" };
  return late ? unsupported : { ok: true };
}
