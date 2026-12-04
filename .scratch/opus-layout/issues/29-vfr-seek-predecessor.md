# 29 - A seek keeps the native frame the first grid slot needs

**Source:** Sol review 11, P1 (`../review-sol-11.md`). Reproducer: `../review11-vfr-sparse-seek.test.ts`, 1 fail. Output frames 0–13 show the new camera under the old crop.

**The problem:** ticket 24 put every consumer on one global grid, but the input `-ss` discards the native frame before the seek. When the seek falls inside a long native gap, `fps` fills every slot from the seek to the next native frame with that next frame, so the slots show the wrong camera's picture.
- The ticket 24 claim that "only output frame 0 can differ" is wrong. The gap can span many slots; screen recordings have multi-second gaps.
- The render, the proxy and the detector all seek, so all three are affected. A padded preview starting earlier keeps the predecessor, so the preview and the export also disagree.

**What must hold:** for any seek S, every grid slot k/R ≥ S shows exactly the picture the same slot shows in an unseeked, from-0 normalization of the source. That includes the first slot and every slot inside a gap.

**Suggested approach (verify with native tests; do not trust it):**
- The needed predecessor is the last native frame at or before the first slot. It is never before the keyframe at or before S, because that keyframe is itself a frame at or before S.
- So decode from that keyframe: input `-ss` with `-noaccurate_seek` on the video input, or an equivalent. Then run the existing global-grid filter (restore source time, `fps` anchored to the grid, `start_time` = first slot ≥ S), then return to the seek-relative clock.
- Audio must keep its exact seek. If the video and audio share one input, give audio its own accurate input or `atrim` it. A/V sync and the output start must stay exactly as today (the existing tests assert output video and audio start at 0).
- Apply the same rule in all three places the grid is used: the renderer (`composition-ffmpeg-adapter.ts`, both video builders, uncut and cut), the proxy (`tasks/clip-preview.ts`), and the detector (`layout-evidence-runtime.ts`).
- Constant-rate sources must stay byte-identical: no `-noaccurate_seek` and no arg change for them.
- If the keyframe approach fails (for example on a source with no keyframes near S), report it with evidence rather than inventing a fixed pre-roll. A fixed pre-roll is insufficient for long gaps.

**Tests (native):**
- [x] Port `../review11-vfr-sparse-seek.test.ts` into `apps/media/src/camera-cut-timing.test.ts`, then delete it from `.scratch`.
- [x] Sparse gaps (the 2 fps slow pattern) and burst gaps (several frames dropped in a row), with seeks inside a gap, at the gap's start and at its end. Run the render with the 13 variants on at least one sparse fixture.
- [x] Proxy: window starts inside a gap agree with a from-0 normalization on every slot.
- [x] Detector: a range start inside a gap puts boundaries where a from-0 run would.
- [x] Every existing VFR and CFR case still passes; constant-rate args are unchanged.
- [x] Output audio and video start at 0, and A/V offsets are unchanged in every variant.
- [x] The ticket 24 "frame-0 exception" text in code comments and its Comments is corrected.

**Deploy:** media image rebuild and the toolchain fingerprint, like ticket 24. Decide whether the policy needs a bump beyond v9; v9 is not deployed yet, so bundling into v9 is fine if nothing has shipped.

**Blocked by:** none

**Status:** done

## Comments

**Built (2026-12-05).** ~~The keyframe approach is exact for every source it can reach; it has one limit, a B-frame stream with a gap (below). Everything else here was proved natively before it was relied on.~~ **Wrong twice, corrected by ticket 31 (Sol review 12; see the end of this file).** The keyframe approach was not exact for the HEVC/B-frame sources it could reach, and the tie bias below did not make the picture independent of the seek.

*FFmpeg 7.1.5 evidence (probe: a per-slot frame hash against a from-0 normalization, 150 seeks 0.5 to 26 s, a 3 s window).*
- Slot rule, from `vf_fps.c` (n7.1): `out_pts = out_pts_off + rescale_near(in_pts - in_pts_off)`, and a slot is filled with the last buffered frame until the next one rounds to it or before it. So a slot inside a gap shows the frame BEFORE the gap, and a seek must keep it.
- `-ss` (accurate) discards the frame before the seek: 144 of 150 seeks differ from the from-0 grid on the 30 fps clock with 1 s gaps, 148 of 150 on Sol's 2 fps clock, 134 of 150 on the burst clock. With `-noaccurate_seek` the same 150 seeks differ in 0 slots (sparse), once the two points below are handled.
- `-noaccurate_seek` decodes from the last keyframe at or before the seek with pts still shifted by exactly the seek (`n:0 pts:-7680 pts_time:-0.5` for `-ss 0.5`). The audio of the same input would start early too, so audio keeps its own accurate input.
- Input `-t` with `-noaccurate_seek` counts from the KEYFRAME, not the seek (`-ss 5.2 -t 3` read packets to source 6.53 only; `-to` behaved the same). The grid's video input therefore has no input length; the render and proxy bound it with their existing output `-t`, and the detector with `trim=end=D` after the grid, which also stops the read (900 s file: 0.09 s against 1.55 s for the full read).
- Half-slot ties (found by the sweep, not in the ticket): with the seek, `fps` rounds relative to `start_time` (`in_pts_off`), a rounded microsecond, and the input shift is rounded to the stream's time base, so a frame exactly half a slot from two slots flips between seeks. Sol's own fixture is all ties (0.5 s frames on a 15 fps grid). Sweep without a fix: 70 of 150 seeks differ (1/15360 time base), 48 of 150 (mkv, 1/1000), 132 of 150 (mov, 1/600). ~~A fixed bias of an eighth of a slot added to the restored time before rounding makes every tie a plain round-up with a margin far above those errors: 0 of 150 on all three.~~ (Wrong: it moved the tie to 3/8 of a slot and the input shift is still rounded to the stream's time base, Sol review 12 P2; ticket 31 removes the bias and reads true timestamps.) Frames on a slot are unaffected. The bias lives in `sourceFrameGridFilter` (the one place all three consumers share), constant-rate sources never run it.
- A/V: the output video and audio start at 0 in every one of the 13 variants (the matrix asserts both < 1 ms); the proxy's audio starts at 0 and its picture at its first slot (under one slot), as before.

*The limit* (**not a limit of exotic sources: any HEVC-in-MOV or H.264 stream with two B-frames and an ordinary GOP, the iPhone shape, hit it at gaps of a fraction of a second, Sol review 12 P1; ticket 31 repairs it**)*.* A stream encoded with B-frames and a gap longer than its reorder delay can carry, on the keyframe after the gap, a decoding time before the seek and a presentation time after it. The mov demuxer seeks by decoding time and lands on that keyframe, so the frame before the gap is never decoded. Evidence: `-bf 2 -g 250` on a 30 fps clock keeping 4 frames in 12 plus one after a 3.1 s gap: keyframe packet `pts 23.366667 dts 20.200000`; `-noaccurate_seek -ss 20.395` decodes first `pts_time 2.97168` (source 23.37), the predecessor at 20.233 is never read; 17 of 150 seeks fail (20.395 to 21.26, every slot of the gap). Constant-reorder, no-B-frame and single-keyframe B-frame sources (all existing fixtures) are exact. It cannot be repaired from the filter graph, and a fixed pre-roll would only move the limit (it is bounded by the gap, not by a constant). ~~Not done; the screen-recording sources that matter are encoded without B-frames.~~ (Ticket 31 does it: decode the first picture of the candidate seek, move earlier until it is at or before the first slot.)

*Behaviour per file.*
- `source-frame-grid.ts`: `sourceFrameGridInputArgs(seek)` (`-noaccurate_seek -ss S`), `gridTieBiasMicroseconds`, the filter adds the bias before rounding and subtracts only the seek on the way back. Doc rewritten: which frame a slot shows, the tie bias, the limit, no "frame-0 exception".
- `composition-ffmpeg-adapter.ts`: a variable-rate source reads its video from a LAST input (`sourceFrameGridInput`: after music, SFX and dub, so no other index moves), opened with `-noaccurate_seek` and no `-t`; input 0 keeps `-ss S -t D` for audio. Both builders (single and B-roll), uncut and cut; the tail-pad stage reads the same label. The output `-t` bounds the video. Ordinary sources: no new input, the args are untouched.
- `tasks/clip-preview.ts`: a variable-rate proxy with audio takes input 0 (`-ss S -t D`, audio) and input 1 (`-noaccurate_seek -ss S`, video, `-map 1:v:0`); without audio it is one keyframe-seeking input. Constant-rate proxies unchanged.
- `layout-evidence-runtime.ts`: a variable-rate detector reads `-noaccurate_seek -ss S` with no input `-t` and `trim=end=D` after the grid.
- Services untouched. Policy stays 9 as it is on this branch (nothing of v9 is on origin: `git branch -r --contains 032402663` is empty), and `videoClock: "source-frame-grid-v1"` is kept, so no bump. (The shared tree shows another agent already at version 10 for ticket 28; that is theirs.)

*Tests.* `camera-cut-timing.test.ts`: the matrix is now clock-driven (`Clock`: fps, rate, present, select) and the model carries the bias. Added the sparse clock (2 fps, every fifth frame missing, 15 fps grid, keyframe every 8, no B-frames) and the burst clock (4 frames in 12 at 30 fps, 15 fps grid; the first switch's own frame is inside a gap), each with starts at the gap's first frame, inside it and at its end, all 13 variants where the cut arithmetic allows and the padded variants after the first switch: 38 renders-groups, all pass; Sol's exact reproducer is the `review 11 reproducer` spec (3.6 to 6.8, switch at 7.5 s). Proxy and detector tests on both clocks (windows and range starts inside gaps, `hasAudio` on). `source-frame-grid.test.ts`: the from-0 hash sweep on three real files (mp4 1/15360, mkv 1/1000, mov 1/600; 30 seeks) and the arguments. `composition-vfr.test.ts`, `composition-display-geometry.test.ts`, `layout-evidence-runtime.test.ts`: goldens and the input order. Teeth: with the exact seek restored, 34 of 38 matrix tests, both proxy tests, both detector tests and all 3 sweeps fail; with the bias removed, 13 matrix tests and all 3 sweeps fail. Sol's reproducer is deleted from `.scratch`; ticket 24's wrong "frame 0" claim is struck in its Comments.

*Test-only notes.* The unpadded analysis cannot test starts at or after a switch (the evidence needs an old shot longer than its sampling), so the late starts run the padded variants only. Clip starts avoid exact slot multiples and the cut offsets (a frame exactly on a cut edge is a float tie of the test model). A proxy window ending exactly on a slot edge loses its last slot to the output `-t` (the frame's end equals the bound); the proxy tests use 3.93 s. That is how an output `-t` has always behaved here.

**Correction (ticket 31, 2026-12-05).** Two statements above were wrong and are struck: "exact for every source it can reach" (Sol 12 P1: HEVC with two B-frames lands on a keyframe whose decoding time is before the seek and whose presentation time is after it, and the predecessor is missing for 3 to 16 slots) and "the tie bias makes every tie a plain round-up" (Sol 12 P2: the shift of the seek is rounded to the stream's time base, so the picture of a frame near the 3/8-slot decision boundary depended on the seek). Ticket 31 reads true source timestamps (`-itsoffset` cancels the seek shift), rounds frames onto slots at their own times (no bias), and resolves the input seek by decoding the first picture of each candidate. The gate is its property test, `apps/media/src/source-frame-grid.native.test.ts`.
