import { describe, expect, test } from "bun:test";
import { ApiError } from "@narriflow/api-client";
import { checkFile } from "./file-check";
import { type FailedFile, formatBytes, jobFailureMessage, refusalMessage } from "./upload-messages";

const MIB = 1024 * 1024;
const GIB = 1024 * MIB;
const file = (name: string, size: number, type = "") => ({ name, size, type });

describe("checkFile: plan 5.2 rows the browser can judge", () => {
  test("accepted files get their kind and the content type they will be stored with", () => {
    expect(checkFile(file("a.png", 10, "image/png"), { section: "media" })).toEqual({ ok: true, kind: "image", contentType: "image/png" });
    expect(checkFile(file("Brand.otf", 10), { section: "font" })).toEqual({ ok: true, kind: "font", contentType: "font/otf" });
    // The extension wins over a wrong or empty browser type.
    expect(checkFile(file("Brand.ttf", 10, "application/octet-stream"), { section: "font" })).toMatchObject({ contentType: "font/ttf" });
    expect(checkFile(file("clip.mov", 10, "video/mp4"), { section: "media" })).toMatchObject({ contentType: "video/quicktime" });
    expect(checkFile(file("voice.m4a", 10, "audio/x-m4a"), { section: "audio" })).toMatchObject({ kind: "audio", contentType: "audio/mp4" });
    // No extension: the browser's type decides.
    expect(checkFile(file("photo", 10, "image/jpeg"), { section: "image" })).toMatchObject({ contentType: "image/jpeg" });
  });

  test("too large, with each type's cap", () => {
    expect(checkFile(file("big.mp4", 2 * GIB + 1), { section: "media" })).toEqual({
      ok: false,
      title: "“big.mp4” is too large",
      description: "Files can be up to 2 GB.",
    });
    expect(checkFile(file("big.mp4", 2 * GIB), { section: "media" }).ok).toBe(true);
    expect(checkFile(file("a.gif", 50 * MIB + 1), { section: "media" })).toMatchObject({ description: "GIFs can be up to 50 MB." });
    expect(checkFile(file("a.svg", 10 * MIB + 1), { section: "media" })).toMatchObject({ description: "SVGs can be up to 10 MB." });
    expect(checkFile(file("a.woff2", 20 * MIB + 1), { section: "font" })).toMatchObject({ description: "Fonts can be up to 20 MB." });
  });

  test("empty", () => {
    expect(checkFile(file("blank.png", 0), { section: "media" })).toEqual({
      ok: false,
      title: "“blank.png” is empty",
      description: "Choose a file that has content.",
    });
  });

  test("formats with their own advice", () => {
    const refused = (name: string, section: "media" | "font" = "media") => {
      const { ok: _, ...message } = checkFile(file(name, 10), { section }) as { ok: false; title: string; description: string };
      return message;
    };
    expect(refused("IMG.HEIC")).toEqual({ title: "HEIC isn't supported", description: "Export the photo as JPG and upload that." });
    expect(refused("a.avif")).toEqual({ title: "AVIF isn't supported", description: "Export the photo as JPG and upload that." });
    expect(refused("a.mkv")).toEqual({ title: "MKV isn't supported", description: "Export the video as MP4 and upload that." });
    expect(refused("a.webm")).toEqual({ title: "WebM isn't supported", description: "Export the video as MP4 and upload that." });
    expect(refused("a.ogg")).toEqual({ title: "OGG isn't supported", description: "Upload an MP3, WAV or M4A." });
    expect(refused("a.woff", "font")).toEqual({
      title: "WOFF isn't supported",
      description: "Upload the TTF, OTF or WOFF2 version of this font.",
    });
  });

  test("any other type, and a file in the wrong section, get the section's help line", () => {
    expect(checkFile(file("notes.pdf", 10, "application/pdf"), { section: "media" })).toEqual({
      ok: false,
      title: "This file type isn't supported",
      description: "PNG, JPG, WebP, SVG, GIF, MP4, MOV, MP3, WAV or M4A. Up to 2 GB each (GIF 50 MB, SVG 10 MB).",
    });
    expect(checkFile(file("Brand.ttf", 10), { section: "media" })).toMatchObject({ title: "This file type isn't supported" });
    expect(checkFile(file("a.png", 10), { section: "font" })).toEqual({
      ok: false,
      title: "This file type isn't supported",
      description: "TTF, OTF or WOFF2, up to 20 MB.",
    });
    expect(checkFile(file("a.mp3", 10), { section: "image" })).toMatchObject({ description: "Upload a PNG, JPG, WebP, SVG or GIF." });
    // A known format outside the section reads as any other type there.
    expect(checkFile(file("a.woff", 10), { section: "media" })).toMatchObject({ title: "This file type isn't supported" });
  });
});

const png: FailedFile = { name: "pic.png", sizeBytes: 3 * GIB, kind: "image", contentType: "image/png", section: "media" };
const refusal = (code: string, status: number, details?: Record<string, unknown>) =>
  new ApiError({ code, message: `server says ${code}`, status, ...(details ? { details } : {}) });

describe("refusalMessage", () => {
  test("storage full, from the server's free space and offered tier", () => {
    expect(
      refusalMessage(refusal("asset_library_storage_full", 409, { availableBytes: 1.5 * GIB, requiredTier: "business" }), png, "pro"),
    ).toEqual({
      title: "Your library is full",
      description: "This file needs 3 GB and you have 1.5 GB left. Delete files or upgrade to Business for 250 GB.",
      upgradeTier: "business",
    });
    expect(refusalMessage(refusal("asset_library_storage_full", 409, { availableBytes: 200 * MIB, requiredTier: null }), png, "business")).toEqual({
      title: "Your library is full",
      description: "This file needs 3 GB and you have 200 MB left. Delete files to make room.",
    });
  });

  test("storage full with nothing left says zero", () => {
    expect(refusalMessage(refusal("asset_library_storage_full", 409, { availableBytes: 0, requiredTier: "business" }), png, "pro")).toEqual({
      title: "Your library is full",
      description: "This file needs 3 GB and you have 0 KB left. Delete files or upgrade to Business for 250 GB.",
      upgradeTier: "business",
    });
  });

  test("font limit on Pro and on Business", () => {
    const font: FailedFile = { ...png, name: "a.ttf", kind: "font", contentType: "font/ttf", section: "font" };
    expect(refusalMessage(refusal("asset_library_font_limit_reached", 409, { limit: 3, requiredTier: "business" }), font, "pro")).toEqual({
      title: "You've used all 3 fonts",
      description: "Business includes 20 fonts.",
      upgradeTier: "business",
    });
    expect(refusalMessage(refusal("asset_library_font_limit_reached", 409, { limit: 20, requiredTier: null }), font, "business")).toEqual({
      title: "You've reached 20 fonts",
      description: "Delete a font to add another.",
    });
  });

  test("a plan refusal names the offered tier", () => {
    expect(refusalMessage(refusal("plan_feature_required", 402, { requiredTier: "pro", feature: "brand.customFonts" }), png, "creator")).toMatchObject({
      title: "Uploads need Pro",
      upgradeTier: "pro",
    });
  });

  test("the server's own type, size and empty refusals read as the browser's", () => {
    expect(refusalMessage(refusal("asset_upload_type_unsupported", 422, { reason: "heic" }), png, "pro")).toMatchObject({ title: "HEIC isn't supported" });
    expect(refusalMessage(refusal("asset_upload_type_unsupported", 422, { reason: "nope" }), png, "pro")).toMatchObject({
      title: "This file type isn't supported",
    });
    expect(refusalMessage(refusal("asset_upload_too_large", 422, { maxBytes: 1 }), png, "pro")).toMatchObject({ title: "“pic.png” is too large" });
    expect(refusalMessage(refusal("asset_upload_empty", 422), png, "pro")).toMatchObject({ title: "“pic.png” is empty" });
    expect(refusalMessage(refusal("capability_denied", 403), png, "pro")).toEqual({
      title: "You can't upload here",
      description: "Ask an owner, admin or editor.",
    });
  });

  test("network failures and 5xx are not refusals", () => {
    expect(refusalMessage(new ApiError({ code: "network_error", message: "x", status: 0 }), png, "pro")).toBeNull();
    expect(refusalMessage(refusal("internal_error", 500), png, "pro")).toBeNull();
    expect(refusalMessage(new Error("boom"), png, "pro")).toBeNull();
  });
});

describe("jobFailureMessage", () => {
  const video: FailedFile = { ...png, name: "clip.mp4", kind: "video", contentType: "video/mp4" };
  test.each([
    ["visual_asset_probe_failed", "“clip.mp4” couldn't be read", "The file is damaged or isn't a real video."],
    ["visual_asset_mime_mismatch", "“clip.mp4” couldn't be read", "The file is damaged or isn't a real video."],
    ["visual_asset_codec_unsupported", "This video can't be used", "It uses a format we can't play. Export it as an H.264 MP4 and upload that."],
    ["visual_asset_svg_text", "This SVG has live text", "Convert the text to outlines, or export a PNG, and upload that."],
    ["visual_asset_svg_unsupported", "This SVG couldn't be converted", "Export it as PNG and upload that."],
    [
      "visual_asset_gif_unsupported",
      "This GIF can't be used",
      "Animated GIFs can be up to 2048 px a side, 1000 frames and 60 seconds, and large ones need fewer frames. Make it smaller or shorter and upload it again.",
    ],
    ["asset_validation_deadline", "Checking took too long", "Try again."],
    ["asset_validation_fingerprint_mismatch", "“clip.mp4” couldn't be read", "The file is damaged or isn't a real video."],
  ])("%s", (code, title, description) => {
    expect(jobFailureMessage(code, video, "pro")).toEqual({ title, description });
  });

  test("audio and font probes name their kind; the font cap is the font limit", () => {
    expect(jobFailureMessage("audio_asset_probe_failed", { ...png, name: "a.mp3", kind: "audio" }, "pro")).toEqual({
      title: "“a.mp3” couldn't be read",
      description: "The file is damaged or isn't a real audio file.",
    });
    expect(jobFailureMessage("brand_font_invalid", { ...png, name: "a.ttf", kind: "font" }, "pro")).toMatchObject({
      description: "The file is damaged or isn't a real font.",
    });
    expect(jobFailureMessage("brand_font_cap_reached", { ...png, kind: "font" }, "pro")).toEqual({
      title: "You've used all 3 fonts",
      description: "Business includes 20 fonts.",
      upgradeTier: "business",
    });
    expect(jobFailureMessage("brand_font_cap_reached", { ...png, kind: "font" }, "business")).toEqual({
      title: "You've reached 20 fonts",
      description: "Delete a font to add another.",
    });
  });
});

test("formatBytes", () => {
  expect(formatBytes(3 * GIB)).toBe("3 GB");
  expect(formatBytes(1.5 * GIB)).toBe("1.5 GB");
  expect(formatBytes(340 * MIB)).toBe("340 MB");
  expect(formatBytes(2.5 * MIB)).toBe("2.5 MB");
  expect(formatBytes(100)).toBe("1 KB");
  expect(formatBytes(0)).toBe("0 KB");
});
