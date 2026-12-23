import { describe, expect, test } from "bun:test";
import { decodedFrameReader, ffmpegEncodeProgress, ffmpegProgressReader, outputCheckProgress } from "./ffmpeg-progress";
import { renderProgressReporter } from "./render-group";

describe("ffmpegProgressReader", () => {
  test("reports each out_time_us as a share of the duration, joining split lines", () => {
    const shares: number[] = [];
    const read = ffmpegProgressReader(10, share => shares.push(share));
    read(Buffer.from("frame=1\nout_time_us=N/A\nout_time_us=2500"));
    read(Buffer.from("000\nprogress=continue\nout_time_us=5000000\r\n"));
    read(Buffer.from("out_time_us=12000000\nprogress=end\n"));
    expect(shares).toEqual([0.25, 0.5, 1]);
  });

  test("an unknown duration reports nothing", () => {
    const shares: number[] = [];
    for (const duration of [0, Number.NaN, -1]) ffmpegProgressReader(duration, share => shares.push(share))(Buffer.from("out_time_us=1000000\n"));
    expect(shares).toEqual([]);
  });
});

test("counts decoded video frames, joining split lines and ignoring audio", () => {
  const shares: number[] = [];
  const read = decodedFrameReader(4, share => shares.push(share));
  read(Buffer.from("#tb 0: 1/60\n0,          0,          0,        1,  100, 0x1\n1,          0,          0,     1024, 4096, 0x2\n0"));
  read(Buffer.from(",          1,          1,        1,  100, 0x3\n0,          2,          2,        1,  100, 0x4\n"));
  expect(shares).toEqual([0.25, 0.75]);
});

test("the percent covers the encode and the check of each output, and leaves room to save it", () => {
  const percents: number[] = [];
  for (const index of [0, 1]) {
    ffmpegEncodeProgress({ index, count: 2, durationSec: 10 }, percent => percents.push(percent)).onStdout(Buffer.from("out_time_us=5000000\nout_time_us=10000000\n"));
    const checked = outputCheckProgress({ index, count: 2 }, percent => percents.push(percent));
    checked(0.5);
    checked(1);
  }
  expect(percents.map(percent => Math.round(percent * 100) / 100)).toEqual([20, 40, 43.75, 47.5, 70, 90, 93.75, 97.5]);
});

describe("renderProgressReporter", () => {
  test("sends a rise of 10 points at least 5 s apart, then 15 s after the third, one at a time", async () => {
    let clock = 0;
    const sent: number[] = [];
    let release: () => void = () => {};
    const report = renderProgressReporter(async value => { sent.push(value); await new Promise<void>(resolve => { release = resolve; }); }, () => clock);
    await report(50);
    expect(sent).toEqual([]);
    clock = 5_000;
    await report(9);
    await report(25.9);
    expect(sent).toEqual([25]);
    clock = 20_000;
    await report(90);
    expect(sent).toEqual([25]);
    release();
    await Bun.sleep(0);
    await report(34);
    await report(40);
    expect(sent).toEqual([25, 40]);
    release();
    await Bun.sleep(0);
    clock = 30_000;
    await report(60);
    release();
    await Bun.sleep(0);
    clock = 44_000;
    await report(80);
    expect(sent).toEqual([25, 40, 60]);
    clock = 45_000;
    await report(80);
    expect(sent).toEqual([25, 40, 60, 80]);
  });

  test("a long encode reports to its end, and a short one sends no more than before", async () => {
    const percents = async (encodeSec: number) => {
      let clock = 0;
      const sent: number[] = [];
      const report = renderProgressReporter(async value => { sent.push(value); }, () => clock);
      for (let second = 1; second <= encodeSec; second++) {
        clock = second * 1_000;
        await report(100 * second / encodeSec);
        await Bun.sleep(0);
      }
      return sent;
    };
    expect(await percents(257)).toEqual([10, 20, 30, 40, 50, 60, 70, 80, 90, 100]);
    expect((await percents(15)).length).toBe(3);
  });

  test("a failed send is dropped and the next one can go", async () => {
    let clock = 10_000;
    const sent: number[] = [];
    const report = renderProgressReporter(async value => { sent.push(value); throw new Error("render_control_unavailable"); }, () => clock);
    clock = 20_000;
    await report(20);
    await Bun.sleep(0);
    clock = 30_000;
    await report(40);
    expect(sent).toEqual([20, 40]);
  });
});
