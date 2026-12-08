import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test } from "bun:test";
import {
  inspectMp3Audio,
  inspectMp4Audio,
  inspectMp4Video,
  inspectStillImageHeader,
  inspectWavAudio,
  memoryByteSource,
  sniffImageType,
} from "./worker-media-inspector";

function u32be(n: number): Uint8Array {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n, false);
  return b;
}

function u32le(n: number): Uint8Array {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n, true);
  return b;
}

function u16be(n: number): Uint8Array {
  const b = new Uint8Array(2);
  new DataView(b.buffer).setUint16(0, n, false);
  return b;
}

function u16le(n: number): Uint8Array {
  const b = new Uint8Array(2);
  new DataView(b.buffer).setUint16(0, n, true);
  return b;
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, p) => sum + p.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

function str(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  return concat(u32be(data.byteLength), str(type), data, u32be(0));
}

function makeExifTiff(orientation: number): Uint8Array {
  // Little-endian TIFF with 1 IFD0 entry: tag 0x0112 (Orientation), type SHORT (3), count 1, value = orientation.
  return concat(
    str("II"),
    u16le(42),
    u32le(8), // IFD0 at offset 8
    u16le(1), // 1 entry
    u16le(0x0112),
    u16le(3),
    u32le(1),
    u16le(orientation),
    u16le(0),
    u32le(0), // next IFD
  );
}

function makePng(width: number, height: number, extraChunks: Uint8Array[] = []): Uint8Array {
  const ihdr = concat(u32be(width), u32be(height), new Uint8Array([8, 6, 0, 0, 0]));
  return concat(
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    ...extraChunks,
    pngChunk("IEND", new Uint8Array(0)),
  );
}

function makeJpeg(width: number, height: number, orientation?: number): Uint8Array {
  const parts: Uint8Array[] = [new Uint8Array([0xff, 0xd8])];
  if (orientation !== undefined) {
    const payload = concat(str("Exif\0\0"), makeExifTiff(orientation));
    parts.push(new Uint8Array([0xff, 0xe1]), u16be(payload.byteLength + 2), payload);
  }
  const sof0 = concat(new Uint8Array([8]), u16be(height), u16be(width), new Uint8Array([3, 1, 0x11, 0, 2, 0x11, 0, 3, 0x11, 0]));
  parts.push(new Uint8Array([0xff, 0xc0]), u16be(sof0.byteLength + 2), sof0);
  parts.push(new Uint8Array([0xff, 0xda, 0x00, 0x08, 1, 1, 0, 0, 63, 0, 0x00, 0xff, 0xd9]));
  return concat(...parts);
}

function makeWebpVp8x(width: number, height: number, options: { animated?: boolean; orientation?: number } = {}): Uint8Array {
  const flags = (options.animated ? 0x02 : 0) | (options.orientation ? 0x08 : 0);
  const w = width - 1;
  const h = height - 1;
  const vp8x = new Uint8Array([flags, 0, 0, 0, w & 0xff, (w >> 8) & 0xff, (w >> 16) & 0xff, h & 0xff, (h >> 8) & 0xff, (h >> 16) & 0xff]);
  const chunks = [concat(str("VP8X"), u32le(vp8x.byteLength), vp8x)];
  if (options.orientation) {
    const exif = makeExifTiff(options.orientation);
    chunks.push(concat(str("EXIF"), u32le(exif.byteLength), exif, exif.byteLength & 1 ? new Uint8Array([0]) : new Uint8Array(0)));
  }
  const body = concat(str("WEBP"), ...chunks);
  return concat(str("RIFF"), u32le(body.byteLength), body);
}

function makeWav(sampleRate: number, channels: number, durationSec: number, truncateBy = 0): Uint8Array {
  const bytesPerSample = 2;
  const blockAlign = channels * bytesPerSample;
  const byteRate = sampleRate * blockAlign;
  const dataSize = Math.round(durationSec * byteRate);
  const fmt = concat(u16le(1), u16le(channels), u32le(sampleRate), u32le(byteRate), u16le(blockAlign), u16le(16));
  const payload = new Uint8Array(Math.max(0, dataSize - truncateBy));
  const riffSize = 4 + (8 + fmt.byteLength) + (8 + dataSize);
  return concat(str("RIFF"), u32le(riffSize), str("WAVE"), str("fmt "), u32le(fmt.byteLength), fmt, str("data"), u32le(dataSize), payload);
}

function makeMp3Frames(frameCount: number): Uint8Array {
  // MPEG1 Layer III, 128 kbps (bitrateIndex=9), 44100 Hz (rateIndex=0), no padding -> 417 bytes per frame, 1152 samples.
  const frameSize = 417;
  const frame = new Uint8Array(frameSize);
  frame.set([0xff, 0xfb, 0x90, 0x00], 0);
  const out = new Uint8Array(frameSize * frameCount);
  for (let i = 0; i < frameCount; i += 1) out.set(frame, i * frameSize);
  return out;
}

function box(type: string, body: Uint8Array): Uint8Array {
  return concat(u32be(8 + body.byteLength), str(type), body);
}

/** Minimal decoder configs: one SPS (NAL 7) and one PPS (NAL 8); for HEVC one VPS, SPS and PPS (NAL 32, 33, 34). */
const AVCC = new Uint8Array([1, 0x64, 0, 0x1f, 0xff, 0xe1, 0, 2, 0x67, 0x64, 1, 0, 2, 0x68, 0xee]);
const HVCC = concat(
  new Uint8Array([1, ...new Array(21).fill(0), 3]),
  new Uint8Array([0x20, 0, 1, 0, 2, 0x40, 0x01, 0x21, 0, 1, 0, 2, 0x42, 0x01, 0x22, 0, 1, 0, 2, 0x44, 0x01]),
);

/** An ES_Descriptor holding an AAC DecoderConfigDescriptor with a 2-byte AudioSpecificConfig. */
const ESDS = new Uint8Array([0x03, 0x19, 0, 1, 0, 0x04, 0x11, 0x40, 0x15, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x05, 0x02, 0x12, 0x10, 0x06, 0x01, 0x02]);
/** An ALACSpecificConfig: 4096-sample frames, 16-bit, mono, 44.1 kHz. */
const ALAC_COOKIE = new Uint8Array([0, 0, 0x10, 0, 0, 16, 40, 10, 14, 1, 0, 255, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xac, 0x44]);

/** `stts` timing one sample for `ticks`, and `stsc` putting that sample in the one chunk. */
function timing(ticks: number): Uint8Array {
  const stts = box("stts", concat(new Uint8Array(4), u32be(1), u32be(1), u32be(ticks)));
  const stsc = box("stsc", concat(new Uint8Array(4), u32be(1), u32be(1), u32be(1), u32be(1)));
  return concat(stts, stsc);
}

function makeMp4Video(options: {
  majorBrand?: string;
  codec?: string;
  width?: number;
  height?: number;
  durationSec?: number;
  rotation?: 0 | 90 | 180 | 270;
  pasp?: [number, number];
  moovAtEnd?: boolean;
  truncateMdatBy?: number;
} = {}): Uint8Array {
  const {
    majorBrand = "isom",
    codec = "avc1",
    width = 1920,
    height = 1080,
    durationSec = 10,
    rotation = 0,
    pasp,
    moovAtEnd = false,
    truncateMdatBy = 0,
  } = options;
  const timescale = 1000;
  const dur = Math.round(durationSec * timescale);
  const ftyp = box("ftyp", concat(str(majorBrand), u32be(0), str("isom"), str("mp42")));
  const mvhdBody = new Uint8Array(100);
  const mvhdView = new DataView(mvhdBody.buffer);
  mvhdView.setUint32(12, timescale, false);
  mvhdView.setUint32(16, dur, false);
  const mvhd = box("mvhd", mvhdBody);

  const tkhdBody = new Uint8Array(84);
  const tkhdView = new DataView(tkhdBody.buffer);
  const rad = (rotation * Math.PI) / 180;
  const a = Math.round(Math.cos(rad) * 65536);
  const b = Math.round(Math.sin(rad) * 65536);
  tkhdView.setInt32(40, a, false);
  tkhdView.setInt32(44, b, false);
  tkhdView.setInt32(52, -b, false);
  tkhdView.setInt32(56, a, false);
  const tkhd = box("tkhd", tkhdBody);

  const mdhdBody = new Uint8Array(24);
  const mdhdView = new DataView(mdhdBody.buffer);
  mdhdView.setUint32(12, timescale, false);
  mdhdView.setUint32(16, dur, false);
  const mdhd = box("mdhd", mdhdBody);

  const hdlr = box("hdlr", concat(new Uint8Array(8), str("vide"), new Uint8Array(12)));

  const visualEntryHeader = new Uint8Array(78);
  const entryView = new DataView(visualEntryHeader.buffer);
  entryView.setUint16(24, width, false);
  entryView.setUint16(26, height, false);
  const paspBox = pasp ? box("pasp", concat(u32be(pasp[0]), u32be(pasp[1]))) : new Uint8Array(0);
  const configBox = codec.startsWith("avc") ? box("avcC", AVCC) : box("hvcC", HVCC);
  const sampleEntry = box(codec, concat(visualEntryHeader, configBox, paspBox));
  const stsd = box("stsd", concat(new Uint8Array(4), u32be(1), sampleEntry));

  const mdatPayload = new Uint8Array(256);
  const mdat = box("mdat", mdatPayload);

  // Place chunk offset inside mdat payload (valid when not truncated, invalid when truncated past file size).
  const buildMoov = (chunkOffset: number) => {
    const stco = box("stco", concat(new Uint8Array(4), u32be(1), u32be(chunkOffset)));
    const stsz = box("stsz", concat(new Uint8Array(4), u32be(16), u32be(1)));
    const stbl = box("stbl", concat(stsd, timing(dur), stco, stsz));
    const minf = box("minf", stbl);
    const mdia = box("mdia", concat(mdhd, hdlr, minf));
    const trak = box("trak", concat(tkhd, mdia));
    return box("moov", concat(mvhd, trak));
  };

  if (moovAtEnd) {
    const chunkOffset = ftyp.byteLength + 8;
    const moov = buildMoov(chunkOffset);
    const full = concat(ftyp, mdat, moov);
    return truncateMdatBy > 0 ? full.subarray(0, full.byteLength - truncateMdatBy) : full;
  }
  const placeholderMoov = buildMoov(0);
  const chunkOffset = ftyp.byteLength + placeholderMoov.byteLength + 8 + (truncateMdatBy > 0 ? 1000 : 0);
  const moov = buildMoov(chunkOffset);
  return concat(ftyp, moov, mdat);
}

function makeM4aAudio(options: { codec?: string; durationSec?: number; invalidOffset?: boolean } = {}): Uint8Array {
  const { codec = "mp4a", durationSec = 5.5, invalidOffset = false } = options;
  const timescale = 44100;
  const dur = Math.round(durationSec * timescale);
  const ftyp = box("ftyp", concat(str("M4A "), u32be(0), str("M4A "), str("isom")));
  const mdhdBody = new Uint8Array(24);
  new DataView(mdhdBody.buffer).setUint32(12, timescale, false);
  new DataView(mdhdBody.buffer).setUint32(16, dur, false);
  const mdhd = box("mdhd", mdhdBody);
  const hdlr = box("hdlr", concat(new Uint8Array(8), str("soun"), new Uint8Array(12)));
  const config = codec === "alac" ? box("alac", concat(new Uint8Array(4), ALAC_COOKIE)) : box("esds", concat(new Uint8Array(4), ESDS));
  const stsd = box("stsd", concat(new Uint8Array(4), u32be(1), box(codec, concat(new Uint8Array(28), config))));
  const mdat = box("mdat", new Uint8Array(128));
  const chunkOffset = invalidOffset ? 999_999 : ftyp.byteLength + 8;
  const stco = box("stco", concat(new Uint8Array(4), u32be(1), u32be(chunkOffset)));
  const stsz = box("stsz", concat(new Uint8Array(4), u32be(16), u32be(1)));
  const moov = box("moov", box("trak", box("mdia", concat(mdhd, hdlr, box("minf", box("stbl", concat(stsd, timing(dur), stco, stsz)))))));
  return concat(ftyp, mdat, moov);
}

describe("worker-media-inspector", () => {
  test("sniffs and validates PNG, JPEG (with EXIF orientation), and WebP headers", () => {
    const png = makePng(640, 360);
    expect(sniffImageType(png)).toBe("image/png");
    expect(inspectStillImageHeader(png, "image/png")).toEqual({ contentType: "image/png", width: 640, height: 360 });

    const rotatedPng = makePng(640, 360, [pngChunk("eXIf", makeExifTiff(6))]);
    expect(inspectStillImageHeader(rotatedPng, "image/png")).toEqual({ contentType: "image/png", width: 360, height: 640 });

    const rotatedJpeg = makeJpeg(1200, 800, 8);
    expect(inspectStillImageHeader(rotatedJpeg, "image/jpeg")).toEqual({ contentType: "image/jpeg", width: 800, height: 1200 });

    const webp = makeWebpVp8x(500, 300, { orientation: 6 });
    expect(inspectStillImageHeader(webp, "image/webp")).toEqual({ contentType: "image/webp", width: 300, height: 500 });
  });

  test("rejects MIME mismatches, animated PNG/WebP, and truncated images", () => {
    const jpeg = makeJpeg(400, 300);
    expect(() => inspectStillImageHeader(jpeg, "image/png")).toThrow(expect.objectContaining({ code: "visual_asset_mime_mismatch" }));

    const apng = makePng(100, 100, [pngChunk("acTL", new Uint8Array(8))]);
    expect(() => inspectStillImageHeader(apng, "image/png")).toThrow(expect.objectContaining({ code: "visual_asset_probe_failed" }));

    const animWebp = makeWebpVp8x(100, 100, { animated: true });
    expect(() => inspectStillImageHeader(animWebp, "image/webp")).toThrow(expect.objectContaining({ code: "visual_asset_probe_failed" }));

    const truncatedPng = makePng(100, 100).subarray(0, 35);
    expect(() => inspectStillImageHeader(truncatedPng, "image/png")).toThrow(expect.objectContaining({ code: "visual_asset_probe_failed" }));
  });

  test("inspects WAV, MP3, and M4A audio and rejects truncated/invalid audio", async () => {
    const wav = makeWav(48000, 2, 2.5);
    expect((await inspectWavAudio(memoryByteSource(wav))).durationSec).toBeCloseTo(2.5, 4);
    await expect(inspectWavAudio(memoryByteSource(makeWav(48000, 2, 2.5, 500)))).rejects.toMatchObject({ code: "audio_asset_probe_failed" });

    const mp3 = makeMp3Frames(100);
    expect((await inspectMp3Audio(memoryByteSource(mp3))).durationSec).toBeCloseTo((100 * 1152) / 44100, 4);
    await expect(inspectMp3Audio(memoryByteSource(mp3.subarray(0, mp3.byteLength - 10)))).rejects.toMatchObject({ code: "audio_asset_probe_failed" });

    const m4a = makeM4aAudio({ codec: "mp4a", durationSec: 5.5 });
    const m4aResult = await inspectMp4Audio(memoryByteSource(m4a));
    expect(m4aResult).not.toBe("fallback");
    expect((m4aResult as { durationSec: number }).durationSec).toBeCloseTo(5.5, 3);
    await expect(inspectMp4Audio(memoryByteSource(makeM4aAudio({ codec: "opus" })))).rejects.toMatchObject({ code: "audio_asset_probe_failed" });
    await expect(inspectMp4Audio(memoryByteSource(makeM4aAudio({ invalidOffset: true })))).rejects.toMatchObject({ code: "audio_asset_probe_failed" });
  });

  test("inspects MP4 & QuickTime MOV videos (fast-start, moov-at-end, rotation, SAR) via range reads", async () => {
    const mp4 = makeMp4Video({ width: 1920, height: 1080, durationSec: 12.5 });
    expect(await inspectMp4Video(memoryByteSource(mp4), "video/mp4")).toEqual({
      contentType: "video/mp4",
      width: 1920,
      height: 1080,
      durationSec: 12.5,
    });

    // MOV with moov at end, HEVC codec, and 90-degree phone rotation
    const mov = makeMp4Video({ majorBrand: "qt  ", codec: "hvc1", width: 1920, height: 1080, durationSec: 4, rotation: 90, moovAtEnd: true });
    expect(await inspectMp4Video(memoryByteSource(mov), "video/quicktime")).toEqual({
      contentType: "video/quicktime",
      width: 1080,
      height: 1920,
      durationSec: 4,
    });

    // Non-square pixel aspect ratio (4:3 on 720x480 -> 960x480)
    const anamorphic = makeMp4Video({ width: 720, height: 480, pasp: [4, 3], durationSec: 3 });
    expect(await inspectMp4Video(memoryByteSource(anamorphic), "video/mp4")).toEqual({
      contentType: "video/mp4",
      width: 960,
      height: 480,
      durationSec: 3,
    });

    // MIME mismatch: QuickTime declared as MP4
    await expect(inspectMp4Video(memoryByteSource(mov), "video/mp4")).rejects.toMatchObject({ code: "visual_asset_mime_mismatch" });

    // Unsupported codec (VP9)
    const vp9 = makeMp4Video({ codec: "vp09" });
    await expect(inspectMp4Video(memoryByteSource(vp9), "video/mp4")).rejects.toMatchObject({ code: "visual_asset_codec_unsupported" });

    // Truncated sample table
    const truncated = makeMp4Video({ truncateMdatBy: 10 });
    await expect(inspectMp4Video(memoryByteSource(truncated), "video/mp4")).rejects.toMatchObject({ code: "visual_asset_probe_failed" });

    // Indeterminate duration (0xFFFFFFFF): the length comes from the samples (1000 ticks at 90000 Hz).
    const indeterminate = makeMp4Video({ durationSec: 1 });
    // Overwrite mdhd & mvhd durations (1000) with 0xFFFFFFFF and timescale with 90000
    const indView = new DataView(indeterminate.buffer, indeterminate.byteOffset, indeterminate.byteLength);
    for (let i = 0; i + 20 <= indeterminate.byteLength; i += 1) {
      const tag = String.fromCharCode(indeterminate[i]!, indeterminate[i + 1]!, indeterminate[i + 2]!, indeterminate[i + 3]!);
      if (tag === "mvhd" || tag === "mdhd") {
        indView.setUint32(i + 4 + 12, 90_000, false);
        indView.setUint32(i + 4 + 16, 0xffffffff, false);
      }
    }
    expect((await inspectMp4Video(memoryByteSource(indeterminate), "video/mp4")).durationSec).toBeCloseTo(1000 / 90_000, 6);
  });

  // Files written by ffmpeg (test-fixtures/media); the expected values are ffprobe's.
  const fixture = (name: string) => new Uint8Array(readFileSync(resolve(import.meta.dir, "test-fixtures/media", name)));
  const swapTag = (bytes: Uint8Array, from: string, to: string) => {
    const at = Buffer.from(bytes).toString("latin1").indexOf(from);
    const copy = bytes.slice();
    copy.set(Buffer.from(to, "latin1"), at);
    return copy;
  };

  test("reads real encoder output the way ffprobe does", async () => {
    expect(await inspectMp4Video(memoryByteSource(fixture("h264-faststart.mp4")), "video/mp4")).toEqual({ contentType: "video/mp4", width: 64, height: 36, durationSec: 2 });
    expect(await inspectMp4Video(memoryByteSource(fixture("h264-moov-end.mp4")), "video/mp4")).toEqual({ contentType: "video/mp4", width: 64, height: 36, durationSec: 2 });
    expect(await inspectMp4Video(memoryByteSource(fixture("hevc-rotated.mov")), "video/quicktime")).toEqual({ contentType: "video/quicktime", width: 36, height: 64, durationSec: 1.5 });
    // AAC priming runs the samples ~23 ms past the edit list's 2.5 s; the edit list wins, as in ffprobe.
    expect(await inspectMp4Audio(memoryByteSource(fixture("aac.m4a")))).toEqual({ durationSec: 2.5 });
    expect(await inspectMp4Audio(memoryByteSource(fixture("alac.m4a")))).toEqual({ durationSec: 1 });
  });

  test("refuses real files with missing or cut media, and never stretches a length", async () => {
    const mp4 = fixture("h264-faststart.mp4");
    const cut = mp4.subarray(0, mp4.byteLength - 200);
    await expect(inspectMp4Video(memoryByteSource(cut), "video/mp4")).rejects.toMatchObject({ code: "visual_asset_probe_failed" });
    await expect(inspectMp4Video(memoryByteSource(swapTag(mp4, "avcC", "free")), "video/mp4")).rejects.toMatchObject({ code: "visual_asset_probe_failed" });
    await expect(inspectMp4Video(memoryByteSource(swapTag(mp4, "stts", "free")), "video/mp4")).rejects.toMatchObject({ code: "visual_asset_probe_failed" });
    await expect(inspectMp4Video(memoryByteSource(swapTag(mp4, "stsc", "free")), "video/mp4")).rejects.toMatchObject({ code: "visual_asset_probe_failed" });

    const m4a = fixture("aac.m4a");
    await expect(inspectMp4Audio(memoryByteSource(swapTag(m4a, "esds", "free")))).rejects.toMatchObject({ code: "audio_asset_probe_failed" });
    // A declared length (mdhd, elst) past the samples is refused, as the media worker refuses it.
    const stretched = m4a.slice();
    const view = new DataView(stretched.buffer);
    const text = Buffer.from(m4a).toString("latin1");
    for (const tag of ["mvhd", "mdhd"]) {
      const at = text.indexOf(tag) + 4 + 16;
      view.setUint32(at, view.getUint32(at, false) * 1440, false);
    }
    const elst = text.indexOf("elst") + 4 + 8;
    view.setUint32(elst, view.getUint32(elst, false) * 1440, false);
    await expect(inspectMp4Audio(memoryByteSource(stretched))).rejects.toMatchObject({ code: "audio_asset_probe_failed" });

    // Without an edit list a shortened mdhd changes nothing: the length is the samples', as the read-back measures.
    const shortened = swapTag(m4a, "edts", "free");
    new DataView(shortened.buffer).setUint32(text.indexOf("mdhd") + 4 + 16, 1, false);
    const answer = await inspectMp4Audio(memoryByteSource(shortened));
    if (answer === "fallback") throw new Error("expected an answer");
    expect(answer.durationSec).toBeGreaterThan(2.5);
    expect(answer.durationSec).toBeLessThan(2.54);
  });

  test("refuses decoder configs, descriptions and chunk offsets FFmpeg cannot use", async () => {
    const mp4 = fixture("h264-faststart.mp4");
    const text = Buffer.from(mp4).toString("latin1");
    const box = (tag: string) => {
      const at = text.indexOf(tag) - 4;
      return { at, size: new DataView(mp4.buffer, mp4.byteOffset).getUint32(at, false) };
    };
    const refused = (bytes: Uint8Array) => expect(inspectMp4Video(memoryByteSource(bytes), "video/mp4")).rejects.toMatchObject({ code: "visual_asset_probe_failed" });

    // avcC present but its payload zeroed.
    const avcc = box("avcC");
    const zeroedConfig = mp4.slice();
    zeroedConfig.fill(0, avcc.at + 8, avcc.at + avcc.size);
    await refused(zeroedConfig);

    // stsc naming sample description 999 of 1.
    const stsc = box("stsc");
    const badDescription = mp4.slice();
    new DataView(badDescription.buffer).setUint32(stsc.at + 8 + 4 + 4 + 8, 999, false);
    await refused(badDescription);

    // Every chunk offset 0: the samples would be the container's own boxes, not media in mdat.
    const stco = box("stco");
    const zeroOffsets = mp4.slice();
    zeroOffsets.fill(0, stco.at + 16, stco.at + stco.size);
    await refused(zeroOffsets);

    // stsd claiming 999 entries to make description 999 look valid: only one entry is really there.
    const stsd = box("stsd");
    const inflated = badDescription.slice();
    new DataView(inflated.buffer).setUint32(stsd.at + 12, 999, false);
    await refused(inflated);

    // A zeroed ALAC cookie and an esds that only opens with its tag are not decoder configs.
    const alac = fixture("alac.m4a");
    const alacText = Buffer.from(alac).toString("latin1");
    const cookie = alacText.lastIndexOf("alac") - 4;
    const zeroedCookie = alac.slice();
    zeroedCookie.fill(0, cookie + 12, cookie + new DataView(alac.buffer, alac.byteOffset).getUint32(cookie, false));
    await expect(inspectMp4Audio(memoryByteSource(zeroedCookie))).rejects.toMatchObject({ code: "audio_asset_probe_failed" });
    const aac = fixture("aac.m4a");
    const esds = Buffer.from(aac).toString("latin1").indexOf("esds") - 4;
    const hollow = aac.slice();
    hollow.fill(0, esds + 13, esds + new DataView(aac.buffer, aac.byteOffset).getUint32(esds, false));
    await expect(inspectMp4Audio(memoryByteSource(hollow))).rejects.toMatchObject({ code: "audio_asset_probe_failed" });
    // A DecoderSpecificInfo whose AudioSpecificConfig is zeroed names audio object type 0, which no decoder has.
    const asc = aac.indexOf(0x05, esds + 12 + 20);
    const noObjectType = aac.slice();
    noObjectType.fill(0, asc + 2, asc + 2 + aac[asc + 1]!);
    await expect(inspectMp4Audio(memoryByteSource(noObjectType))).rejects.toMatchObject({ code: "audio_asset_probe_failed" });
  });
});
