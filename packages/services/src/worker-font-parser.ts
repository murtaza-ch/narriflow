import { brotliDecompressSync } from "node:zlib";
import { BrandFontIntegrityError, type ParsedBrandFont } from "./brand-font-contract";

/**
 * Pure-TypeScript TTF, OTF and WOFF2 metadata parser for Cloudflare Workers.
 * Uses only typed arrays and `node:zlib` (`brotliDecompressSync`, native in
 * Workers `nodejs_compat`) — no `fontkit`, no `fs`, no native binaries.
 * Produces the exact `ParsedBrandFont` contract required by caption layout and ASS burn-in.
 */

const MAX_WOFF2_DECOMPRESSED_BYTES = 64 * 1024 * 1024;

/** W3C WOFF2 Table 5: known OpenType table tags indexed 0..62. */
const WOFF2_KNOWN_TAGS: readonly string[] = [
  "cmap", "head", "hhea", "hmtx", "maxp", "name", "OS/2", "post",
  "cvt ", "fpgm", "glyf", "loca", "prep", "CFF ", "VORG", "EBDT",
  "EBLC", "gasp", "hdmx", "kern", "LTSH", "PCLT", "VDMX", "vhea",
  "vmtx", "BASE", "GDEF", "GPOS", "GSUB", "EBSC", "JSTF", "MATH",
  "CBDT", "CBLC", "COLR", "CPAL", "SVG ", "sbix", "acnt", "avar",
  "bdat", "bloc", "bsln", "cvar", "fdsc", "feat", "fmtx", "fvar",
  "gvar", "hsty", "just", "lcar", "mort", "morx", "opbd", "prop",
  "trak", "Zapf", "Silf", "Glat", "Gloc", "Feat", "Sill",
];

interface TableSlice {
  readonly data: Uint8Array;
  readonly view: DataView;
}

function ascii(bytes: Uint8Array, offset: number, length: number): string {
  let out = "";
  for (let i = 0; i < length; i += 1) out += String.fromCharCode(bytes[offset + i]!);
  return out;
}

function normalizeFontName(value: string, maximumLength: number): string {
  const normalized = value.normalize("NFKC").replace(/\s+/g, " ").trim();
  if (!normalized || normalized.length > maximumLength) {
    throw new BrandFontIntegrityError("brand_font_name_invalid");
  }
  return normalized;
}

function makeSlice(buf: Uint8Array, offset: number, length: number): TableSlice {
  if (offset < 0 || length < 0 || offset + length > buf.byteLength) {
    throw new BrandFontIntegrityError("brand_font_malformed");
  }
  const data = buf.subarray(offset, offset + length);
  return { data, view: new DataView(data.buffer, data.byteOffset, data.byteLength) };
}

function readUIntBase128(bytes: Uint8Array, cursor: { offset: number }): number {
  let accum = 0;
  for (let i = 0; i < 5; i += 1) {
    if (cursor.offset >= bytes.byteLength) throw new BrandFontIntegrityError("brand_font_malformed");
    const byte = bytes[cursor.offset++]!;
    if (i === 0 && byte === 0x80) throw new BrandFontIntegrityError("brand_font_malformed");
    if (accum & 0xfe000000) throw new BrandFontIntegrityError("brand_font_malformed");
    accum = (accum << 7) | (byte & 0x7f);
    if ((byte & 0x80) === 0) return accum >>> 0;
  }
  throw new BrandFontIntegrityError("brand_font_malformed");
}

function extractSfntTables(bytes: Uint8Array): Map<string, TableSlice> {
  if (bytes.byteLength < 12) throw new BrandFontIntegrityError("brand_font_malformed");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const numTables = view.getUint16(4, false);
  if (numTables === 0 || 12 + numTables * 16 > bytes.byteLength) {
    throw new BrandFontIntegrityError("brand_font_malformed");
  }
  const tables = new Map<string, TableSlice>();
  for (let i = 0; i < numTables; i += 1) {
    const entry = 12 + i * 16;
    const tag = ascii(bytes, entry, 4);
    const offset = view.getUint32(entry + 8, false);
    const length = view.getUint32(entry + 12, false);
    if (offset + length > bytes.byteLength) throw new BrandFontIntegrityError("brand_font_malformed");
    tables.set(tag, makeSlice(bytes, offset, length));
  }
  return tables;
}

function extractWoff2Tables(bytes: Uint8Array): Map<string, TableSlice> {
  if (bytes.byteLength < 48) throw new BrandFontIntegrityError("brand_font_malformed");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const flavor = ascii(bytes, 4, 4);
  if (flavor === "ttcf") throw new BrandFontIntegrityError("brand_font_collection_unsupported");
  const validFlavor =
    flavor === "OTTO" ||
    flavor === "true" ||
    (bytes[4] === 0x00 && bytes[5] === 0x01 && bytes[6] === 0x00 && bytes[7] === 0x00);
  if (!validFlavor) throw new BrandFontIntegrityError("brand_font_malformed");

  const declaredLength = view.getUint32(8, false);
  const numTables = view.getUint16(12, false);
  const reserved = view.getUint16(14, false);
  const totalCompressedSize = view.getUint32(20, false);
  if (declaredLength !== bytes.byteLength || numTables === 0 || reserved !== 0) {
    throw new BrandFontIntegrityError("brand_font_malformed");
  }

  const cursor = { offset: 48 };
  const entries: Array<{ tag: string; streamLength: number }> = [];
  for (let i = 0; i < numTables; i += 1) {
    if (cursor.offset >= bytes.byteLength) throw new BrandFontIntegrityError("brand_font_malformed");
    const flags = bytes[cursor.offset++]!;
    const tagIndex = flags & 0x3f;
    const transformVersion = (flags >>> 6) & 0x03;
    let tag: string;
    if (tagIndex === 63) {
      if (cursor.offset + 4 > bytes.byteLength) throw new BrandFontIntegrityError("brand_font_malformed");
      tag = ascii(bytes, cursor.offset, 4);
      cursor.offset += 4;
    } else {
      tag = WOFF2_KNOWN_TAGS[tagIndex]!;
    }
    const origLength = readUIntBase128(bytes, cursor);
    // Per WOFF2 spec: glyf (10) & loca (11) use transformVersion 0 as transformed and 3 as untransformed;
    // all other tables use transformVersion 0 as untransformed.
    const isGlyfOrLoca = tagIndex === 10 || tagIndex === 11 || tag === "glyf" || tag === "loca";
    const transformed = isGlyfOrLoca ? transformVersion === 0 : transformVersion !== 0;
    const transformLength = transformed ? readUIntBase128(bytes, cursor) : null;
    entries.push({ tag, streamLength: transformLength ?? origLength });
  }

  if (cursor.offset + totalCompressedSize > bytes.byteLength) {
    throw new BrandFontIntegrityError("brand_font_malformed");
  }

  let decompressed: Uint8Array;
  try {
    const out = brotliDecompressSync(bytes.subarray(cursor.offset, cursor.offset + totalCompressedSize), {
      maxOutputLength: MAX_WOFF2_DECOMPRESSED_BYTES,
    });
    decompressed = new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
  } catch {
    throw new BrandFontIntegrityError("brand_font_malformed");
  }

  const tables = new Map<string, TableSlice>();
  let pos = 0;
  for (const entry of entries) {
    if (pos + entry.streamLength > decompressed.byteLength) {
      throw new BrandFontIntegrityError("brand_font_malformed");
    }
    tables.set(entry.tag, makeSlice(decompressed, pos, entry.streamLength));
    pos += entry.streamLength;
  }
  return tables;
}

function decodeUtf16Be(bytes: Uint8Array): string {
  if (bytes.byteLength % 2 !== 0) return "";
  const codes: number[] = [];
  for (let i = 0; i < bytes.byteLength; i += 2) {
    codes.push((bytes[i]! << 8) | bytes[i + 1]!);
  }
  return String.fromCharCode(...codes);
}

function decodeMacRoman(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.byteLength; i += 1) out += String.fromCharCode(bytes[i]!);
  return out;
}

interface NameRecord {
  platformID: number;
  encodingID: number;
  languageID: number;
  nameID: number;
  value: string;
}

function readNameRecords(table: TableSlice): NameRecord[] {
  if (table.data.byteLength < 6) throw new BrandFontIntegrityError("brand_font_malformed");
  const count = table.view.getUint16(2, false);
  const stringOffset = table.view.getUint16(4, false);
  if (6 + count * 12 > table.data.byteLength || stringOffset > table.data.byteLength) {
    throw new BrandFontIntegrityError("brand_font_malformed");
  }
  const records: NameRecord[] = [];
  for (let i = 0; i < count; i += 1) {
    const base = 6 + i * 12;
    const platformID = table.view.getUint16(base, false);
    const encodingID = table.view.getUint16(base + 2, false);
    const languageID = table.view.getUint16(base + 4, false);
    const nameID = table.view.getUint16(base + 6, false);
    const length = table.view.getUint16(base + 8, false);
    const offset = table.view.getUint16(base + 10, false);
    const start = stringOffset + offset;
    if (start + length > table.data.byteLength) continue;
    const raw = table.data.subarray(start, start + length);
    let value: string | null = null;
    if (platformID === 0 || (platformID === 3 && (encodingID === 0 || encodingID === 1 || encodingID === 10))) {
      value = decodeUtf16Be(raw);
    } else if (platformID === 1 && encodingID === 0) {
      value = decodeMacRoman(raw);
    }
    if (value !== null) records.push({ platformID, encodingID, languageID, nameID, value });
  }
  return records;
}

/** Matches fontkit's English-first name lookup for a given OpenType `nameID`. */
function pickName(records: readonly NameRecord[], nameID: number): string | null {
  const matching = records.filter((r) => r.nameID === nameID && r.value.length > 0);
  if (!matching.length) return null;
  const rank = (r: NameRecord): number => {
    if (r.platformID === 3 && r.languageID === 0x0409) return 0; // Windows en-US
    if (r.platformID === 1 && r.languageID === 0) return 1; // Mac English
    if (r.platformID === 0) return 2; // Unicode
    if (r.platformID === 3 && (r.languageID & 0xff) === 0x09) return 3; // Windows other English
    if (r.platformID === 3) return 4;
    if (r.platformID === 1) return 5;
    return 6;
  };
  matching.sort((a, b) => rank(a) - rank(b));
  return matching[0]!.value;
}

/**
 * Validates raw font bytes and extracts the exact family, style, weight, format, and
 * caption-layout face metrics (`ascent`, `descent`, `capHeight`, `assName`) matching
 * `apps/media/src/brand-font-parser.ts`.
 */
export function parseWorkerBrandFont(bytes: Uint8Array): ParsedBrandFont {
  if (bytes.byteLength < 4) throw new BrandFontIntegrityError("brand_font_malformed");
  const sig = ascii(bytes, 0, 4);
  if (sig === "ttcf") throw new BrandFontIntegrityError("brand_font_collection_unsupported");
  const format: ParsedBrandFont["format"] | null =
    sig === "OTTO"
      ? "otf"
      : sig === "wOF2"
        ? "woff2"
        : (bytes[0] === 0x00 && bytes[1] === 0x01 && bytes[2] === 0x00 && bytes[3] === 0x00) || sig === "true"
          ? "ttf"
          : null;
  if (!format) throw new BrandFontIntegrityError("brand_font_malformed");

  const tables = format === "woff2" ? extractWoff2Tables(bytes) : extractSfntTables(bytes);
  const head = tables.get("head");
  const hhea = tables.get("hhea");
  const maxp = tables.get("maxp");
  const os2 = tables.get("OS/2");
  const nameTable = tables.get("name");
  const post = tables.get("post");

  if (!head || head.data.byteLength < 54) throw new BrandFontIntegrityError("brand_font_malformed");
  if (!hhea || hhea.data.byteLength < 36) throw new BrandFontIntegrityError("brand_font_malformed");
  if (!maxp || maxp.data.byteLength < 6) throw new BrandFontIntegrityError("brand_font_malformed");
  if (!os2 || os2.data.byteLength < 78) throw new BrandFontIntegrityError("brand_font_malformed");
  if (!nameTable) throw new BrandFontIntegrityError("brand_font_malformed");
  if (!post || post.data.byteLength < 8) throw new BrandFontIntegrityError("brand_font_malformed");

  const units = head.view.getUint16(18, false);
  const numGlyphs = maxp.view.getUint16(4, false);
  if (units <= 0 || numGlyphs <= 0) throw new BrandFontIntegrityError("brand_font_malformed");

  const records = readNameRecords(nameTable);
  const rawFamily = pickName(records, 1);
  const rawStyle = pickName(records, 2);
  const rawFullName = pickName(records, 4);
  const rawPostscript = pickName(records, 6);
  if (!rawFamily || !rawStyle || !rawFullName || !rawPostscript) {
    throw new BrandFontIntegrityError("brand_font_malformed");
  }

  const family = normalizeFontName(rawFamily, 120);
  const style = normalizeFontName(rawStyle, 80);
  const assName = normalizeFontName(rawFullName, 256);
  if (/[,\\{}\r\n]/.test(assName)) throw new BrandFontIntegrityError("brand_font_name_invalid");

  const os2Version = os2.view.getUint16(0, false);
  const usWeightClass = os2.view.getUint16(4, false);
  const winAscent = os2.view.getUint16(74, false);
  const winDescent = os2.view.getUint16(76, false);
  const rawCapHeight = os2Version >= 2 && os2.data.byteLength >= 90 ? os2.view.getInt16(88, false) : 0;

  const hheaAscent = hhea.view.getInt16(4, false);
  const hheaDescent = hhea.view.getInt16(6, false);
  const italicAngle = post.view.getInt32(4, false);

  const weight = Math.max(100, Math.min(900, Math.round(usWeightClass || 400)));
  const ascent = (winAscent || hheaAscent) / units;
  const descent = (winDescent || Math.abs(hheaDescent)) / units;
  const capHeight = (rawCapHeight || hheaAscent) / units;

  if (![ascent, descent, capHeight].every((value) => Number.isFinite(value) && value >= 0 && value <= 10) || ascent + descent === 0) {
    throw new BrandFontIntegrityError("brand_font_malformed");
  }

  return {
    format,
    family,
    style,
    weight,
    face: {
      name: family,
      file: "",
      assName,
      weight,
      style: italicAngle !== 0 ? "italic" : "normal",
      ascent,
      descent,
      capHeight,
    },
  };
}
