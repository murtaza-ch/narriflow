/** SVG fixtures shared by the policy test (each passes) and the conversion test (each converts). */
export const NS = `xmlns="http://www.w3.org/2000/svg"`;
export const XLINK = `xmlns:xlink="http://www.w3.org/1999/xlink"`;
export const svg = (body: string, attributes = `${NS} viewBox="0 0 10 10"`) => `<svg ${attributes}>${body}</svg>`;

export const ACCEPTED_SVGS: ReadonlyArray<[string, string | Uint8Array]> = [
  ["a use of a fragment", svg(`<defs><rect id="a" width="5" height="5"/></defs><use href="#a"/><use xlink:href=" #a"/>`, `${NS} ${XLINK} viewBox="0 0 10 10"`)],
  ["a gradient fill by fragment", svg(`<defs><linearGradient id="g"><stop offset="0" stop-color="red"/></linearGradient></defs><rect width="10" height="10" fill="url(#g)"/>`)],
  ["a clip-path with spaces and quotes", svg(`<clipPath id="c"><rect width="5" height="5"/></clipPath><rect width="10" height="10" clip-path="url( #c )" mask="url('#c')"/>`)],
  ["a link around a shape", svg(`<a href="https://example.com"><rect width="10" height="10"/></a>`)],
  ["a public DOCTYPE with no internal subset", `<?xml version="1.0" encoding="utf-8"?><!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">${svg(`<rect width="10" height="10"/>`)}`],
  ["a UTF-8 byte-order mark", new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode(svg(`<rect width="10" height="10"/>`))])],
  ["RDF metadata with its own text-like elements", svg(`<metadata><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns:dc="http://purl.org/dc/elements/1.1/"><rdf:Description><dc:title>Logo</dc:title><rdf:text>words</rdf:text></rdf:Description></rdf:RDF></metadata><rect width="10" height="10"/>`)],
  ["an Inkscape named view", svg(`<sodipodi:namedview id="nv" pagecolor="#ffffff" inkscape:zoom="1.5"/><g inkscape:label="Layer 1" inkscape:groupmode="layer"><rect width="10" height="10" style="fill:#ff0000;stroke:none"/></g>`,
    `${NS} xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" xmlns:sodipodi="http://sodipodi.sourceforge.net/DTD/sodipodi-0.dtd" width="210mm" height="297mm"`)],
  ["width and height with no viewBox", svg(`<rect width="10" height="10"/>`, `${NS} width="10" height="10"`)],
  ["a style element with fragment urls", svg(`<style>.a { fill: url(#g); clip-path: url( "#c" ) }</style><rect class="a" width="10" height="10"/>`)],
];
