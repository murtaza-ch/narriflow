import { describe, expect, test } from "bun:test";
import { checkSvgPolicy } from "./svg-policy";
import { ACCEPTED_SVGS, NS, svg, XLINK } from "./svg-policy.fixtures";

const check = (source: string | Uint8Array) => checkSvgPolicy(typeof source === "string" ? new TextEncoder().encode(source) : source);
const UNSUPPORTED = { ok: false, code: "visual_asset_svg_unsupported" };
const TEXT = { ok: false, code: "visual_asset_svg_text" };

describe("refused as unsupported", () => {
  const cases: Array<[string, string]> = [
    ["a script", svg(`<script>alert(1)</script>`)],
    ["an image from https", svg(`<image href="https://example.com/a.png" width="10" height="10"/>`)],
    ["an image from a file", svg(`<image href="file:///etc/passwd" width="10" height="10"/>`)],
    ["an embedded image", svg(`<image href="data:image/png;base64,iVBORw0KGgo=" width="10" height="10"/>`)],
    ["an feImage with xlink:href data", svg(`<filter id="f"><feImage xlink:href="data:image/png;base64,iVBORw0KGgo="/></filter>`, `${NS} ${XLINK} viewBox="0 0 10 10"`)],
    ["a foreignObject", svg(`<foreignObject width="10" height="10"><div xmlns="http://www.w3.org/1999/xhtml">hi</div></foreignObject>`)],
    ["a use of another file", svg(`<use href="other.svg#a"/>`)],
    ["a fill from https", svg(`<rect width="10" height="10" fill="url(https://example.com/p.svg#g)"/>`)],
    ["an @import in a style element", svg(`<style>@import url(a.css);</style><rect width="10" height="10"/>`)],
    ["a quoted remote url in a style element", svg(`<style>rect { fill: url("http://example.com/p.svg#g") }</style><rect width="10" height="10"/>`)],
    ["an xml-stylesheet instruction", `<?xml-stylesheet href="a.css"?>${svg(`<rect width="10" height="10"/>`)}`],
    ["an escaped @import", svg(`<style>@\\69mport "a.css";</style><rect width="10" height="10"/>`)],
    ["an escaped url( in a style attribute", svg(`<rect width="10" height="10" style="fill:u\\72l(http://x)"/>`)],
    ["a comment before @import", svg(`<style>/* */@import url(a.css)</style><rect width="10" height="10"/>`)],
    ["xml:base on the root", svg(`<rect width="10" height="10"/>`, `${NS} xml:base="https://x/" viewBox="0 0 10 10"`)],
    ["a url( spelled with a character reference", svg(`<rect width="10" height="10" fill="&#117;rl(https://x/p.svg#g)"/>`)],
    ["@import split by an XML comment", svg(`<style>@imp<!-- -->ort url(a.css);</style><rect width="10" height="10"/>`)],
    ["@import in CDATA", svg(`<style><![CDATA[@import url(a.css);]]></style><rect width="10" height="10"/>`)],
    ["an XInclude", svg(`<xi:include xmlns:xi="http://www.w3.org/2001/XInclude" href="/etc/passwd" parse="text"/>`)],
  ];
  for (const [name, source] of cases) test(name, () => expect(check(source)).toEqual(UNSUPPORTED));
});

describe("refused as live text", () => {
  test("a text element", () => expect(check(svg(`<text x="1" y="5">Hi</text>`))).toEqual(TEXT));
  test("a tspan inside a switch", () => expect(check(svg(`<switch><g><tspan>Hi</tspan></g></switch>`))).toEqual(TEXT));
  test("text and an image, in either order", () => {
    expect(check(svg(`<text>Hi</text><image href="https://x/a.png"/>`))).toEqual(TEXT);
    expect(check(svg(`<image href="https://x/a.png"/><text>Hi</text>`))).toEqual(TEXT);
  });
  test("an early rule still wins over text", () =>
    expect(check(`<?xml-stylesheet href="a.css"?>${svg(`<text>Hi</text>`)}`)).toEqual(UNSUPPORTED));
});

describe("refused before or while parsing", () => {
  test("a billion-laughs DOCTYPE with an internal subset", () => {
    const lol = `<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY lol "lol"><!ENTITY lol2 "&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;">]>`;
    expect(check(`${lol}${svg(`<desc>&lol2;</desc>`)}`)).toEqual(UNSUPPORTED);
  });
  test("UTF-16 with a byte-order mark", () => {
    const source = `﻿${svg(`<rect width="10" height="10"/>`)}`;
    const bytes = new Uint8Array(source.length * 2);
    for (let index = 0; index < source.length; index += 1) { bytes[index * 2] = source.charCodeAt(index) & 0xff; bytes[index * 2 + 1] = source.charCodeAt(index) >> 8; }
    expect(check(bytes)).toEqual(UNSUPPORTED);
  });
  test("a declared ISO-8859-1 encoding", () =>
    expect(check(`<?xml version="1.0" encoding="ISO-8859-1"?>${svg(`<rect width="10" height="10"/>`)}`)).toEqual(UNSUPPORTED));
  test("a gzip (.svgz) file", () => {
    const gz = Bun.gzipSync(new TextEncoder().encode(svg(`<rect width="10" height="10"/>`)));
    expect(check(gz)).toEqual(UNSUPPORTED);
  });
  test("an 11 MiB file", () => {
    const body = `<rect width="10" height="10"/>`.repeat(Math.ceil((11 * 1024 ** 2) / 30));
    expect(check(svg(body))).toEqual(UNSUPPORTED);
  });
  test("invalid UTF-8", () => {
    const bytes = new TextEncoder().encode(svg(`<rect width="10" height="10" id="xx"/>`));
    bytes[bytes.indexOf(0x78)] = 0xc3; // a lead byte followed by an ASCII byte
    expect(check(bytes)).toEqual(UNSUPPORTED);
  });
  test("a NUL in the first four bytes", () => expect(check(`<\0sv${svg("")}`)).toEqual(UNSUPPORTED));
  test("unclosed markup", () => expect(check(`<svg ${NS} viewBox="0 0 10 10"><g><rect width="10" height="10"/>`)).toEqual(UNSUPPORTED));
  test("a root html element", () => expect(check(`<html xmlns="http://www.w3.org/1999/xhtml"><svg ${NS} viewBox="0 0 1 1"/></html>`)).toEqual(UNSUPPORTED));
  test("a root svg with no namespace", () => expect(check(`<svg viewBox="0 0 10 10"><rect width="10" height="10"/></svg>`)).toEqual(UNSUPPORTED));
  test("a root with width only", () => expect(check(svg(`<rect width="10" height="10"/>`, `${NS} width="10"`))).toEqual(UNSUPPORTED));
  test("an unbound prefix", () => expect(check(svg(`<foo:bar/>`))).toEqual(UNSUPPORTED));
});

describe("accepted", () => {
  for (const [name, source] of ACCEPTED_SVGS) test(name, () => expect(check(source)).toEqual({ ok: true }));
});
