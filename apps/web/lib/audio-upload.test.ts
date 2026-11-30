import { afterEach, describe, expect, test } from "bun:test";
import { uploadAudioFile, type AudioUploadProgress } from "./audio-upload";

const realXhr = globalThis.XMLHttpRequest;
const realAudio = globalThis.Audio;

/** A PUT that reports two progress steps, then answers `status`. */
function fakeXhr(status: number) {
  return class {
    status = 0;
    upload = { listeners: {} as Record<string, (event: { lengthComputable: boolean; loaded: number; total: number }) => void>, addEventListener(type: string, fn: never) { this.listeners[type] = fn; } };
    listeners: Record<string, () => void> = {};
    open() {}
    setRequestHeader() {}
    withCredentials = true;
    addEventListener(type: string, fn: () => void) { this.listeners[type] = fn; }
    send() {
      this.upload.listeners.progress?.({ lengthComputable: true, loaded: 5, total: 10 });
      this.upload.listeners.progress?.({ lengthComputable: true, loaded: 10, total: 10 });
      this.status = status;
      if (status === 0) this.listeners.error?.();
      else this.listeners.load?.();
    }
  };
}

/** An `<audio>` that reports a 12 s duration at once. */
class FakeAudio {
  duration = 12;
  addEventListener(type: string, fn: () => void) { if (type === "loadedmetadata") queueMicrotask(fn); }
}

const mutations = {
  presignAudioUpload: async () => ({ key: "audio/k", uploadUrl: "https://upload.test/k", contentType: "audio/mpeg" }),
  finalizeAudioUpload: async () => ({ id: "asset-1" }),
} as never;

afterEach(() => {
  globalThis.XMLHttpRequest = realXhr;
  globalThis.Audio = realAudio;
});

describe("audio upload progress", () => {
  test("reports reading, each upload step and saving, in order, then returns the asset", async () => {
    globalThis.XMLHttpRequest = fakeXhr(200) as never;
    globalThis.Audio = FakeAudio as never;
    const seen: AudioUploadProgress[] = [];
    const asset = await uploadAudioFile(new File(["x".repeat(10)], "song.mp3", { type: "audio/mpeg" }), "music", mutations, (progress) => seen.push(progress));
    expect(asset).toEqual({ id: "asset-1" });
    expect(seen).toEqual([
      { stage: "reading" },
      { stage: "uploading", fraction: 0 },
      { stage: "uploading", fraction: 0.5 },
      { stage: "uploading", fraction: 1 },
      { stage: "saving" },
    ]);
  });

  test("a dropped connection is said in words, not as a status code", async () => {
    globalThis.XMLHttpRequest = fakeXhr(0) as never;
    globalThis.Audio = FakeAudio as never;
    await expect(uploadAudioFile(new File(["x"], "song.mp3", { type: "audio/mpeg" }), "music", mutations, () => {})).rejects.toThrow("The upload stopped");
  });
});
