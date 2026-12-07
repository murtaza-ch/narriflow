import { describe, expect, test } from "bun:test";
import { createExecutionTransfer } from "./execution-transfer";
import { nativeValidationWorkInput } from "./native-validation-work";

const MIB = 1024n ** 2n;
const SHA = "a".repeat(64);
const ID = "00000000-0000-4000-8000-0000000000f1";
const INPUT_HASH = "c".repeat(64);

function database(input: Record<string, unknown>, inputByteLength: bigint) {
  return { nativeValidationJob: { findUnique: async () => ({ id: ID, status: "processing", attemptToken: "t1", inputHash: INPUT_HASH, inputStorageKey: "visual-assets/u/uploads/a", inputEtag: "\"e\"", inputByteLength, input }) } } as never;
}
const visual = (contentType: string, over: Record<string, unknown> = {}) => ({ kind: "visual", key: "visual-assets/u/uploads/a", contentType, sizeBytes: 1000, fingerprint: SHA, title: "Hero", provenance: "uploaded", ...over });
const audio = (contentType: string) => ({ kind: "audio", key: "workspaces/w/audio-assets/uploads/a", contentType, sizeBytes: 1000, fingerprint: SHA, title: "Song", audioKind: "music" });
const font = { kind: "font", key: "brand-fonts/u/uploads/a", contentType: "font/ttf", sizeBytes: 1000, fingerprint: SHA, licenseConfirmed: true };

describe("the validation work package", () => {
  test("a still image lists the binary, the probe and the WebP tile; the command names its stored types", async () => {
    const work = await nativeValidationWorkInput(database(visual("image/jpeg"), 1000n), ID);
    expect(work.command).toEqual({ kind: "visual", expected: { contentType: "image/jpeg", byteLength: 1000, sha256: SHA, storedContentTypes: ["image/jpeg"] } });
    expect(work.outputs).toEqual([
      { role: "validated_asset", contentType: "image/jpeg", maxBytes: 1000n, bindingHash: INPUT_HASH },
      { role: "probe", contentType: "application/json", maxBytes: 65536n, bindingHash: INPUT_HASH },
      { role: "thumbnail", contentType: "image/webp", maxBytes: 262144n, bindingHash: INPUT_HASH },
    ]);
  });

  test("a video lists its tile too", async () => {
    const work = await nativeValidationWorkInput(database(visual("video/mp4"), 5n * MIB), ID);
    expect(work.outputs.map((output) => output.role)).toEqual(["validated_asset", "probe", "thumbnail"]);
    expect(work.outputs[0]).toMatchObject({ contentType: "video/mp4", maxBytes: 5n * MIB });
  });

  test("an SVG stores a PNG of up to 32 MiB; a GIF may store itself or a PNG, with the same ceiling", async () => {
    const svg = await nativeValidationWorkInput(database(visual("image/svg+xml"), 2000n), ID);
    expect(svg.command.expected).toMatchObject({ contentType: "image/svg+xml", storedContentTypes: ["image/png"] });
    expect(svg.outputs[0]).toEqual({ role: "validated_asset", contentType: "image/png", maxBytes: 32n * MIB, bindingHash: INPUT_HASH });
    const small = await nativeValidationWorkInput(database(visual("image/gif"), 5n * MIB), ID);
    expect(small.command.expected).toMatchObject({ storedContentTypes: ["image/gif", "image/png"] });
    expect(small.outputs[0]).toMatchObject({ contentType: "image/gif", maxBytes: 32n * MIB });
    const big = await nativeValidationWorkInput(database(visual("image/gif"), 40n * MIB), ID);
    expect(big.outputs[0]).toMatchObject({ contentType: "image/gif", maxBytes: 40n * MIB });
  });

  test("audio lists the binary and the probe, with no tile", async () => {
    const work = await nativeValidationWorkInput(database(audio("audio/x-m4a"), 3n * MIB), ID);
    expect(work.command).toEqual({ kind: "audio", expected: { contentType: "audio/x-m4a", byteLength: Number(3n * MIB), sha256: SHA, storedContentTypes: ["audio/x-m4a"] } });
    expect(work.outputs).toEqual([
      { role: "validated_asset", contentType: "audio/x-m4a", maxBytes: 3n * MIB, bindingHash: INPUT_HASH },
      { role: "probe", contentType: "application/json", maxBytes: 65536n, bindingHash: INPUT_HASH },
    ]);
  });

  test("a font job is unchanged", async () => {
    const work = await nativeValidationWorkInput(database(font, 1000n), ID);
    expect(work.command).toEqual({ kind: "font", expected: { contentType: "font/ttf", byteLength: 1000, sha256: SHA } });
    expect(work.outputs).toEqual([
      { role: "validated_font", contentType: "font/ttf", maxBytes: 1000n, bindingHash: INPUT_HASH },
      { role: "probe", contentType: "application/json", maxBytes: 65536n, bindingHash: INPUT_HASH },
    ]);
  });
});

describe("assigning the validation outputs", () => {
  const fence = { reference: { dispatchId: ID, deploymentEpoch: 1, kind: "modal_execution", subject: { kind: "native_validation", id: ID }, generation: 1, inputHash: INPUT_HASH },
    attemptToken: "00000000-0000-4000-8000-0000000000b1", owner: "00000000-0000-4000-8000-0000000000b2" };

  /** The real transfer, with the authority, the transaction and storage faked: it assigns outputs through `assignOutputs`. */
  async function workPackage(input: Record<string, unknown>, byteLength: bigint) {
    const created: Array<Record<string, unknown>> = [];
    const cleanup: string[] = [];
    const live = { fence, functionName: "asset_validation", leaseExpiresAt: new Date(Date.now() + 90_000), operationDeadlineAt: new Date(Date.now() + 100_000), input: null };
    const tx = {
      $queryRaw: async () => [{ now: new Date() }],
      executionArtifact: { findUnique: async () => null, create: async ({ data }: { data: Record<string, unknown> }) => { created.push(data); return data; } },
      executionInboxReceipt: { upsert: async () => ({}) },
      createMany: async ({ data }: { data: Array<{ objectKey: string }> }) => { cleanup.push(...data.map((row) => row.objectKey)); return { count: data.length }; },
    };
    const transfer = createExecutionTransfer({
      database: {} as never,
      authority: { authorize: async () => live, withAuthority: async (_fence: unknown, _started: boolean, work: (tx: unknown, authority: unknown, ref: unknown) => unknown) => work(tx, live, {}) } as never,
      storage: { signSource: async () => ({ url: "https://r2.test/source", headers: {}, expiresAt: new Date(Date.now() + 60_000) }) } as never,
      resolvePackageWithinAuthority: async () => {
        const work = await nativeValidationWorkInput(database(input, byteLength), ID);
        return { input: { kind: "inline", command: work.command }, sources: [{ ...work.source, name: "asset_source", byteLength: Number(work.source.byteLength) }],
          outputs: work.outputs.map((output) => ({ ...output, maxBytes: Number(output.maxBytes) })) };
      },
    });
    const verified = { metadata: { audience: "executor-control", deliveryId: "d1", keyId: "k" }, requestHash: "r" };
    const result = await transfer.execute({ command: { action: "work-package", fence }, verifiedRequest: verified as never });
    if (result.disposition !== "work_package") throw new Error("expected a work package");
    return { outputs: result.outputs, created, cleanup };
  }

  test("a visual job's three outputs are assigned: PNG, JPEG, WebP and GIF binaries; a WebP tile", async () => {
    const { outputs, created, cleanup } = await workPackage(visual("image/gif"), 5n * MIB);
    expect(outputs.map((output) => output.role)).toEqual(["validated_asset", "probe", "thumbnail"]);
    expect(outputs[0]!.contentTypes).toEqual(expect.arrayContaining(["image/gif", "image/png", "image/jpeg", "image/webp", "video/mp4", "video/quicktime"]));
    expect(outputs[2]!.contentTypes).toContain("image/webp");
    expect(created.map((row) => row.role)).toEqual(["validated_asset", "probe", "thumbnail"]);
    // Every assigned output has the cleanup obligation that releases it when nothing adopts it.
    expect(cleanup).toEqual(created.map((row) => row.storageKey as string));
  });

  test("an audio job's binary may be any of the five audio types", async () => {
    const { outputs } = await workPackage(audio("audio/mpeg"), 3n * MIB);
    expect(outputs.map((output) => output.role)).toEqual(["validated_asset", "probe"]);
    expect(outputs[0]!.contentTypes).toEqual(expect.arrayContaining(["audio/mpeg", "audio/wav", "audio/x-wav", "audio/mp4", "audio/x-m4a"]));
  });

  test("an SVG job assigns a PNG binary of up to 32 MiB", async () => {
    const { outputs, created } = await workPackage(visual("image/svg+xml"), 2000n);
    expect(outputs[0]).toMatchObject({ contentType: "image/png", maxBytes: 32 * 1024 ** 2 });
    expect(created[0]).toMatchObject({ contentType: "image/png", maxBytes: 32n * MIB });
  });

  test("a font job is unchanged: two outputs", async () => {
    const { outputs } = await workPackage(font, 1000n);
    expect(outputs.map((output) => output.role)).toEqual(["validated_font", "probe"]);
  });
});
