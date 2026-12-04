import { describe, expect, test } from "bun:test";
import { projectHasLiveSource } from "./clip-preparation";

const PROJECT = "00000000-0000-4000-8000-0000000000b1";
const probe = {
  durationSec: 20,
  video: { width: 1920, height: 1080, frameRate: { numerator: 30, denominator: 1 }, startTimecode: null },
  audio: { sampleRate: 48000, channels: 2 },
  facts: {
    format: { name: "matroska", startTimeSec: 0, durationSec: 20, sizeBytes: 1000, bitRate: null }, attachedPictureCount: 0, videos: [],
    audios: [{ index: 0, codec: "opus", profile: null, timeBase: null, startPts: null, startTimeSec: 0, durationTs: null, durationSec: 20, endTimeSec: 20,
      frameCount: null, bitRate: null, sampleRate: 48000, channels: 2, channelLayout: "stereo", sampleFormat: "fltp", initialPadding: null, trailingPadding: null }],
  },
};
const project = { id: PROJECT, sourceStorageKey: "execution/1/t/o/source_video", sourceSizeBytes: 1000n, sourceRevision: 1, sourceProbe: probe };
const artifact = {
  role: "source_video", committedAt: new Date("2026-12-05T00:00:00Z"), byteLength: 1000n, etag: '"source"', checksumSha256: "c".repeat(64),
  sourceVideoBinding: { projectId: PROJECT, sourceRevision: 1, mediaIdentity: { provider: "upload", mediaId: "job" }, audioTrack: null, probe,
    wholeSource: true, audioStartTimeSec: 0, videoStartTimeSec: null, probeVersion: "normalized-probe-1", toolchainFingerprint: "e".repeat(64) },
};

const read = (projectRow: object | null, artifactRow: object | null) => projectHasLiveSource({
  project: { findUnique: async () => projectRow },
  executionArtifact: { findUnique: async () => artifactRow },
} as never, PROJECT);

describe("projectHasLiveSource", () => {
  test("a committed source video matching size, binding and probe is live", async () => {
    expect(await read(project, artifact)).toBe(true);
  });

  test("no source at all is not live", async () => {
    expect(await read(null, artifact)).toBe(false);
    expect(await read({ ...project, sourceStorageKey: null }, artifact)).toBe(false);
  });

  test("a missing artifact is not live", async () => {
    expect(await read(project, null)).toBe(false);
  });

  test("the wrong role is not live", async () => {
    expect(await read(project, { ...artifact, role: "source_audio" })).toBe(false);
  });

  test("an uncommitted artifact is not live", async () => {
    expect(await read(project, { ...artifact, committedAt: null })).toBe(false);
  });

  test("a size mismatch is not live", async () => {
    expect(await read(project, { ...artifact, byteLength: 999n })).toBe(false);
  });

  test("a binding for another project or source revision is not live", async () => {
    const bound = (change: object) => ({ ...artifact, sourceVideoBinding: { ...artifact.sourceVideoBinding, ...change } });
    expect(await read(project, bound({ projectId: "00000000-0000-4000-8000-0000000000b2" }))).toBe(false);
    expect(await read(project, bound({ sourceRevision: 2 }))).toBe(false);
  });
});
