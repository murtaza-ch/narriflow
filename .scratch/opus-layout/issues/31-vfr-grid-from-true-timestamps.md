# 31 - The VFR grid reads true source timestamps, and a property test is the gate

**Source:** Sol review 12 (`../review-sol-12.md`), P1 and P2. Reproducers: `../review12-bframe-seek.test.ts` (3 fail) and `../review12-argument-parity.test.ts` (passes; keep it as a guard).

**Why a new ticket:** reviews 9 through 12 each found a new edge in the same rule. Both remaining causes come from rebuilding source time out of FFmpeg's seek shift:
- **P1:** the predecessor is missing when the seek lands on a B-frame keyframe whose dts is before the seek and pts after it. This is HEVC in MOV with 2 B-frames and ordinary GOPs, the iPhone shape.
- **P2:** the seek shift is rounded to the stream time base, so adding the requested microseconds back does not restore the true pts. The slot/8 bias moves the tie to 3/8 instead of removing it.

**The model (orchestrator decision):**
1. **Read true timestamps.**
   - The grid stage sees the source's true presentation timestamps, not ones rebuilt from the seek: use `-copyts` on the grid video input only, or an equivalent you prove.
   - Normalized source time = pts − the container start used today (`-ss` origin). Compute it from the probe and verify it against the offset fixture (video 22 ms after the container start).
   - Grid slot k is at normalized k/R. `fps` must see the same timestamps whatever the seek. Then trim to the requested slots and rebase exactly to the seek-relative clock the plan uses.
   - The detector guard from ticket 21, which bans `-copyts`, applies to the analysis clock. Update it to allow exactly this grid input and keep every other guarantee.
2. **Guarantee the predecessor.**
   - Seek the grid input earlier by a bounded margin. Sol showed 1 s fixes both reproducers.
   - Then verify: if the first decoded picture's presentation time is after the first required slot, retry from an earlier keyframe, ultimately from 0. Never publish the next picture as the predecessor.
   - Pick the simplest correct mechanism: an in-graph check, or a cheap ffprobe of packets around S beforehand. Measure its cost.
3. **Rounding.** Remove the slot/8 bias unless it is still needed once timestamps are true. If you keep a rounding policy, state it, and make the tests prove it gives the same picture for every seek.
4. **Unchanged:**
   - Audio keeps its exact seek.
   - A/V start and offsets are unchanged.
   - Constant-rate args are byte-identical, and `review12-argument-parity.test.ts` stays green.
   - The same shared rule is used by the renderer (both builders, uncut and cut), the proxy and the detector.

**The gate (required): a property test.** This is the definition of done, so you find the edges, not the reviewer. In `apps/media/src/source-frame-grid.native.test.ts` (or similar), generate VFR fixtures across:
- codecs: H.264 and HEVC
- B-frames: 0 and 2
- containers / time bases: MP4 1/1000, MP4 1/90000, MOV 1/600 and the MOV default
- gap patterns: sparse (Sol 11), burst (Sol 12), the 40 fps keep-0,1-mod-6 pattern (Sol 12 P2), and one random-drop pattern with a fixed seed

For each fixture, take at least 40 seeks, including seeks inside gaps, on half-slot and 3/8-slot ties, and just after B-frame keyframes. Assert every output slot's picture hash equals normalization from 0, then trim. Keep the runtime reasonable by running the fixture cases concurrently, and report it.

**Tests (also):**
- [x] Port `review12-bframe-seek.test.ts` into the media tests, then delete it from `.scratch`. Port `review12-argument-parity.test.ts` too. (`source-frame-grid.native.test.ts` and `composition-argument-parity.test.ts`; both deleted from `.scratch`.)
- [x] Render (13 variants) on one HEVC B-frame fixture. (`burst gaps, HEVC with B-frames`, all scenarios; plus `... after a 1.5 s gap`, the padded variants.)
- [x] Proxy windows and detector range starts inside gaps. (HEVC B-frame fixture, windows 5.8, 6.1, 6.9, 7.1 s.)
- [x] Every existing VFR and CFR test passes. (Expectations that named the old arguments were updated.)
- [x] Code comments and ticket 29's Comments are corrected where they claimed exactness.

**Deploy:** this goes into the same single deploy (media image and fingerprint). Policy is at v10 (ticket 30), so no extra bump is needed if both ship together; confirm.

**Blocked by:** none (coordinate with ticket 30 in `apps/media`; see the brief).

**Status:** done

## Comments

**Built (2026-12-05).** The model needed one change: `-copyts` is a global FFmpeg option, so it cannot be on the grid input only. It would also stop shifting the audio input's `-ss` and every music, SFX, dub and B-roll input. The equivalent used, proved natively: the grid's video input is opened with `-itsoffset` equal to its `-ss`.

*FFmpeg 7.1.5 evidence.*
- The demuxer shifts timestamps by `itsoffset - (seek + container start)`. With both seek terms the same text, they cancel in integer microseconds before the single rounding to the stream time base. Frames then carry exactly the pts they have with no seek (container start removed, the same normalization the from-0 reference uses). On a 1/1000 mp4:
  - `-noaccurate_seek -ss 1.2345` gives pts -35, -10, 115 (shift 1.2345 rounded to 1235 ticks).
  - Adding `-itsoffset 1.2345` gives 1200, 1225, 1350, the true pts.
  - `-ss 0.0011 -itsoffset 0.0011` gives 0, 25, 150 (identical to no seek).
  - The offset fixtures (video 22 ms after the container start, mp4 1/1000 and mov 1/600) are in the matrix; nothing is computed from the probe.
- Slot rounding is done by `settb=den/num` (exact integer `av_rescale_q`, half up) on those true timestamps, then `fps` only fills (holds the last frame across a gap, later of two on one slot). `start_time` is the first slot at or after the seek. The slot of a frame is therefore a function of the frame alone, so no seek moves a tie. The slot/8 bias and `setpts=PTS+seek` are removed. Control: with `settb=AVTB` (microseconds, fps rounding relative to `start_time`) the matrix fails in every fixture.
- Predecessor: `resolveSourceFrameGridSeek` decodes the first picture of a candidate seek (`ffmpeg ... -frames:v 1 -f framemd5`, with the options the grid will use) and accepts it when that picture's slot is at or before the window's first slot. A picture at or before the first slot is itself a frame at or before it, so the predecessor is decoded, and `fps` never fills with the next picture. Candidates are 1 s, 2 s, 4 s ... before the window, then 0. First tried: `ffprobe -read_intervals`; it lands on the same keyframe (`b.mov` seeks 4.9 and 5.1 give pts 2.8667, seeks 5.8 and 6.1 give 7.2, both tools), but decoding is the exact statement of the requirement and handles leading pictures. Cost: one ffmpeg process per consumer per ladder step, normally one: 0.15 to 0.3 s on a 320x180 file and 0.3 to 0.6 s on a 1080p 42 MB file (a 60 s file), measured at load average 27 to 42. CFR sources never call it.
- Sol's reproducers: the burst fixture (seek 5.8) resolves to 4.8 s and the long-gap one (seek 6.1) to 5.1 s: both candidates are before the decoding time (5.667 s) of the keyframe whose pts is after the seek, so they land on the earlier keyframe. All slots equal the from-0 hashes. The 40 fps keep-0,1-mod-6 fixture at seeks 0.0001 to 0.0111 s: 0 differing slots.

*Behaviour per file.*
- `source-frame-grid.ts`: `sourceFrameGridInputArgs(inputSeek)` is `-noaccurate_seek -ss T -itsoffset T` (empty for 0). `sourceFrameGridFilter` is `settb=den/num,fps=R:start_time=T0:eof_action=pass,settb=AVTB,setpts=PTS-S`. `resolveSourceFrameGridSeek` is new; `gridTieBiasMicroseconds` is gone. The doc comment is rewritten.
- `composition-ffmpeg-adapter.ts`: `gridSeekSec` (input field, default 0 = read from the start, always correct) feeds the grid input of both builders. `httpSourceInputArgs` is exported. CFR arguments are untouched.
- `tasks/clip-render-attempt.ts`: resolves the seek once per clip group (telemetry `probe/grid_seek`) when the source has a constant rate.
- `tasks/clip-preview.ts` and `prepare-clip.ts`: the variable-clock proxy takes `gridSeekSec`, resolved before the encode. The `prepare-clip.ts` hunk was swept into ticket 30's commit 7f6237b6d, so HEAD between that commit and this one imports `resolveSourceFrameGridSeek` before it exists.
- `layout-evidence-runtime.ts`: the detector resolves its own seek; no input `-t`, `trim=end=D` after the grid, as before. The ticket 21 guard (no `-copyts`, `-start_at_zero`, `-seek_timestamp`, `-output_ts_offset`) is kept and extended: the grid run also carries `-itsoffset` equal to `-ss`; a constant-rate run carries neither `-itsoffset` nor `-noaccurate_seek`.

*Fixture matrix (the gate), `apps/media/src/source-frame-grid.native.test.ts`.* 22 files, 1391 seeks (45 to 71 each), picture md5 of every slot of a 1.5 s window against normalization from 0, no missing or extra slot:
- {h264, hevc} x {0, 2 B-frames} x {mp4 1/1000, mp4 1/90000, mov 1/600, mov default} x {sparse 2 fps, burst 4 in 12, 40 fps keep 0,1 mod 6, seeded random drops}, assigned so every pair of the three factors occurs (16 files);
- h264 bf2 open GOP (mov default, burst);
- 3 files with a 3.5 s gap before a keyframe whose pts is 3.5 s after its dts (hevc mov default, h264 mp4 1/1000, hevc mov 1/600 with video 22 ms after the container);
- hevc bf2 mp4 1/1000 sparse and h264 bf2 mov 1/600 burst, each with video 22 ms after the container.
- Seeks: frame times plus 0, 0.1, 0.4, 1.1, 3.4, 11.1 ms and minus 1.1 ms; gap middle, one slot after the previous and before the next frame, and every 0.7 s inside gaps; half, 3/8 and 5/8 slot ties; every keyframe and one slot and 0.5 ms either side.
- Runtime: 103 to 108 s for the matrix on a machine at load average 27 to 42 (files 6 at once, seeks 4 at once); the whole file with the three ported reproducers about 110 to 120 s.
- Teeth: a fixed 1 s margin without the check (the rule Sol proposed) fails exactly the three 3.5 s-gap files (it passes Sol's two reproducers, which a 1 s margin fixes); `settb=AVTB` fails every file; the render matrix on `burst gaps, HEVC with B-frames after a 1.5 s gap` fails all four variants with a seek of `S - 0.05`.

*Other tests.* `camera-cut-timing.test.ts` resolves the seek through production code for every render and proxy; its model lost the 0.125 bias; HEVC B-frame fixtures added (full 13 variants at two starts, padded variants at four starts inside a 1.5 s gap where the second camera is on the keyframe, proxy windows, detector range starts). `source-frame-grid.test.ts` has the unit tests of the filter, the input arguments and the resolver (fake worker); the old sweep is replaced by the matrix. `composition-argument-parity.test.ts` (ported) keeps CFR render and proxy arguments byte-identical to `742c2c1b0^` and the grid input last after music, SFX and dub.

**Verification.** biome clean on 13 files; tsc exit 0 for media; the matrix and reproducers 4 pass, 0 fail (22 files, 1391 seeks); `bun test apps/media/src` 1666 pass, 1 fail across 97 files, 645 s (the failure is `worker process samples worker and command memory`, an environment sampler under load average 40; it passes alone); `build:worker` import audit passed.

**Deploy.** Same single deploy: media image and toolchain fingerprint. No policy bump: policy v10 (ticket 30) is committed and neither it nor tickets 24, 29 nor 31 is on origin (`git branch -r --contains 742c2c1b0` is empty), and `preview.videoClock` stays `source-frame-grid-v1` because no preparation made under the grid of ticket 29 has shipped. The reset SQL of ticket 24 is unchanged. Not done: nothing is cached across consumers, so a render of a variable-rate clip pays one extra ffmpeg start (0.15 to 0.6 s).
