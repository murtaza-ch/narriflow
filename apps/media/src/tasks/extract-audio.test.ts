import { describe, expect, test } from "bun:test";
import type { WorkerProcessModule } from "../worker-process";
import { extractTranscriptionAudio } from "./extract-audio";

async function argsFor(options: { padToSec?: number }): Promise<string[]> {
  const calls: string[][] = [];
  const workerProcess = { execute: async (request: { args: string[] }) => { calls.push(request.args); return {}; } } as unknown as WorkerProcessModule;
  await extractTranscriptionAudio({ workerProcess, sourcePath: "/work/original.mp4", outputPath: "/work/source-audio.m4a",
    signal: new AbortController().signal, deadlineMs: 60_000, localOnly: true, audioStreamIndex: 1, ...options });
  return calls[0] ?? [];
}

describe("extractTranscriptionAudio", () => {
  test("pads audio cut short in its container with silence up to the container's absolute end", async () => {
    const args = await argsFor({ padToSec: 55.7 });
    const filter = args.indexOf("-af");
    expect(args.slice(filter - 1, filter + 2)).toEqual(["-vn", "-af", "apad,atrim=end=55.700000"]);
  });

  test("leaves the command unchanged without a pad", async () => {
    expect(await argsFor({})).toEqual(["-y", "-nostdin", "-protocol_whitelist", "file,pipe", "-threads", "2", "-filter_threads", "2",
      "-filter_complex_threads", "2", "-i", "/work/original.mp4", "-map", "0:1", "-vn", "-ac", "1", "-ar", "16000", "-b:a", "64k",
      "-threads", "2", "/work/source-audio.m4a"]);
  });
});
