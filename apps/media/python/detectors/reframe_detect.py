#!/usr/bin/env python3
"""
Auto-reframe face detector for Narriflow.

Samples a clip's frames at a low rate, runs the OpenCV YuNet face detector
(MIT, ~232 KB, CPU-friendly), and emits a JSON list of normalized face centers
the worker smooths into a crop path. Dominant (largest) face per frame — good
for the 1-speaker case; multi-speaker active-speaker selection is a later step.

Usage:
  python3 reframe_detect.py <video> <start_sec> <duration_sec> <fps> <model.onnx> [--multi]

Output (stdout), default mode (byte-identical to before --multi existed):
  {"width": W, "height": H, "samples": [{"t": s, "cx": 0..1|null}]}

Output (stdout), --multi mode (vizard-parity.md "Split-screen 2-up" spike):
  every sample becomes {"t": s, "faces": [{"cx","cy","w","h","score","m"}, ...]},
  all normalized 0..1 and source-pixel-corrected the same way the default
  mode's "cx" is, sorted by ascending cx. Empty list (not null) when no faces
  were detected in that sample.

  "m"/"fm" (active-speaker signal): mean absolute grayscale difference of
  the face's MOUTH region ("m", lower-middle of the box) and UPPER-FACE
  region ("fm", top half) between this sample and the previous sampled
  frame, normalized 0..1. The consumer uses m/(fm+eps): a talker's mouth
  churns MORE than their forehead, while a nodding listener moves uniformly
  (raw mouth diff alone misattributes speech to head motion — verified on
  real two-host footage). None on the first sample. Computed on the
  already-decoded downscaled detection frame — two small ROI diffs per face.

  "seams" (composite-divider signal): loose candidates for the edges of a
  divider bar in this frame, [{"x", "h"}] sorted by x. "x" is the edge's
  position as a fraction of the frame width, "h" the fraction of the frame
  height the edge covers. A dark or coloured gap between two camera panels
  shows as two close seams. Candidates are loose on purpose (see
  `frame_seams`); the persistence and merge rule that turns them into a
  shot's dividers lives in TypeScript (`apps/media/src/tasks/scene-dividers.ts`).
"""
import json
import sys

# Seam candidates (see `frame_seams`). A row counts toward a column's edge
# when the grey level changes by at least SEAM_EDGE_MIN across it; gaps of up
# to SEAM_GAP_ROWS_FRAC of the height (a dark sleeve against a black divider)
# are bridged. Candidates covering less than SEAM_MIN_COVER of the height, or
# less than SEAM_MIN_BOTTOM_COVER of its bottom third, are not emitted. Both
# floors are looser than the TypeScript rule so it can be calibrated without
# re-running detection. Columns within SEAM_EDGE_MARGIN of either side are
# skipped: encoder borders and pillarbox edges are not dividers.
#
# Only the two edges of a bar are emitted: neighbouring edges at most
# SEAM_BAR_MAX_W apart whose strip between them is one flat grey (each row's
# mean within SEAM_BAR_TOLERANCE of the strip's median) in at least
# SEAM_BAR_MIN_FLAT of the rows both edges cover. Calibrated on the 13
# scorecard sources (.scratch/autoframing-vs-opus/dividers): the Hindi
# podcast's black bar is flat in 100% of its rows and the Japanese
# split-screen's blue gap in 93-96%, so both pass in every sample. Studio
# wall corners, gaps between set panels and photo-collage joins persist as
# straight edges between two people just as well, but pass as a bar in at
# most 30% of a shot's samples, and a lone edge was never a composite.
SEAM_EDGE_MIN = 10
SEAM_GAP_ROWS_FRAC = 0.015
SEAM_MIN_COVER = 0.5
SEAM_MIN_BOTTOM_COVER = 0.5
SEAM_EDGE_MARGIN = 0.01
SEAM_BAR_MAX_W = 0.02
SEAM_BAR_TOLERANCE = 24
SEAM_BAR_MIN_FLAT = 0.8


def frame_seams(gray):
    """Divider-bar edge candidates in one grayscale frame.

    Cheap by design (it runs on every 4 fps sample): one central-difference
    column gradient, a 3-column OR to absorb antialiasing, a short vertical
    closing, and a per-column coverage profile. An edge is a local peak of
    that profile that covers at least SEAM_MIN_COVER of the height and reaches
    the bottom third. Its x is the centre of mass of the strong gradient
    around the peak, in continuous pixel coordinates, so a step between pixel
    columns b-1 and b reports x = b / width at any downscale. Edges are kept
    only in pairs that bound a flat bar (`_bar_flatness`)."""
    import cv2
    import numpy as np
    g = gray.astype(np.int16)
    height, width = g.shape[:2]
    if width < 8 or height < 8:
        return []
    step = np.zeros((height, width), dtype=np.int16)
    step[:, 1:-1] = np.abs(g[:, 2:] - g[:, :-2])
    strong = (step >= SEAM_EDGE_MIN).astype(np.uint8)
    exact = strong.mean(axis=0)
    # The strong gradient summed per column: the edge's profile across
    # columns, used only to place a candidate to a fraction of a pixel.
    profile = (step * strong).sum(axis=0) / max(1, height)
    wide = cv2.dilate(strong, np.ones((1, 3), np.uint8))
    gap = max(1, int(round(height * SEAM_GAP_ROWS_FRAC)))
    wide = cv2.morphologyEx(wide, cv2.MORPH_CLOSE, np.ones((2 * gap + 1, 1), np.uint8))
    cover = wide.mean(axis=0)
    bottom = wide[(2 * height) // 3:].mean(axis=0)
    margin = max(2, int(round(width * SEAM_EDGE_MARGIN)))
    edges = []
    passing = (cover >= SEAM_MIN_COVER) & (bottom >= SEAM_MIN_BOTTOM_COVER)
    for c in np.nonzero(passing[margin:width - margin])[0] + margin:
        lo, hi = c - 2, c + 3
        window = exact[lo:hi]
        # Local peak of the exact profile; ties go to the leftmost column.
        if exact[c] < window.max() or (exact[lo:c] >= exact[c]).any():
            continue
        weights = profile[lo:hi] - profile[lo:hi].min()
        total = float(weights.sum())
        centre = float((weights * np.arange(lo, hi)).sum()) / total if total > 0 else float(c)
        edges.append((int(c), centre + 0.5))
    bar_edges = set()
    for (c1, x1), (c2, x2) in zip(edges, edges[1:]):
        if x2 - x1 <= SEAM_BAR_MAX_W * width and _bar_flatness(g, wide, c1, x1, c2, x2) >= SEAM_BAR_MIN_FLAT:
            bar_edges.update(((c1, x1), (c2, x2)))
    return [
        {"x": round(x / width, 4), "h": round(float(cover[c]), 3)}
        for c, x in edges if (c, x) in bar_edges
    ]


def _bar_flatness(g, wide, c1, x1, c2, x2):
    """Share of the rows both edges cover where the strip strictly between
    them (the edges' own transition pixels excluded) is within
    SEAM_BAR_TOLERANCE grey levels of the strip's median. 0 when the strip
    has no interior column or the edges share too few rows."""
    import math
    import numpy as np
    a, b = math.ceil(x1 + 0.5), math.floor(x2 - 0.5)
    rows = (wide[:, c1] > 0) & (wide[:, c2] > 0)
    if b <= a or rows.sum() < SEAM_MIN_COVER * g.shape[0]:
        return 0.0
    strip = g[rows, a:b].mean(axis=1)
    return float((np.abs(strip - np.median(strip)) <= SEAM_BAR_TOLERANCE).mean())


# YuNet is a small CNN designed for ~320x320 inputs, but small faces vanish at
# that size. Feeding it a full 1080p+ frame is wasted compute, so the frame is
# downscaled (preserving aspect ratio, never upscaling) to this longer side and
# the detected box is scaled back to source pixels before normalizing, so the
# emitted cx matches what full-resolution detection would have produced.
#
# 640, not 320, is deliberate (measured on real CC footage through the 540p
# preparation proxy, 4 samples/s): a four-person wide shot (faces ~0.09 of the
# frame height) had all four faces in 33% of samples at 320, 68% at 480 and 98%
# at 640, and a gameplay facecam (face ~0.06 of the frame height) was seen in
# 0% / 20% / 70% of samples. Detector CPU time is roughly 2x the 320 cost
# (4.1 s -> 8.5 s for a 68 s clip); the three detectors run in parallel.
DETECT_MAX_DIM = 640


def _compute_detect_size(width: int, height: int, max_dim: int = DETECT_MAX_DIM):
    """Returns (detect_w, detect_h, scale_x, scale_y) to downscale a
    width x height frame so its longer side is at most max_dim (never
    upscales small/vertical sources)."""
    if width <= 0 or height <= 0:
        return width, height, 1.0, 1.0
    scale = min(1.0, max_dim / max(width, height))
    detect_w = max(1, round(width * scale))
    detect_h = max(1, round(height * scale))
    return detect_w, detect_h, detect_w / width, detect_h / height


def main() -> int:
    if len(sys.argv) < 6:
        print(json.dumps({"error": "usage: reframe_detect.py video start dur fps model"}))
        return 2

    video_path = sys.argv[1]
    start = float(sys.argv[2])
    duration = float(sys.argv[3])
    fps = float(sys.argv[4]) or 4.0
    model_path = sys.argv[5]
    multi = len(sys.argv) > 6 and sys.argv[6] == "--multi"

    try:
        import cv2  # opencv-python-headless
    except Exception as exc:  # pragma: no cover - import guard
        print(json.dumps({"error": f"opencv import failed: {exc}"}))
        return 3

    cap = cv2.VideoCapture(video_path)
    if not cap.isOpened():
        print(json.dumps({"error": "cannot open video"}))
        return 4

    width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH)) or 0
    height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT)) or 0
    src_fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
    if src_fps <= 0:
        src_fps = 30.0

    detect_w, detect_h, scale_x, scale_y = _compute_detect_size(width, height)

    try:
        detector = cv2.FaceDetectorYN.create(
            model_path, "", (max(1, detect_w), max(1, detect_h)),
            score_threshold=0.6, nms_threshold=0.3, top_k=50,
        )
    except Exception as exc:
        cap.release()
        print(json.dumps({"error": f"detector init failed: {exc}"}))
        return 5

    frame_interval = max(1, int(round(src_fps / fps)))

    def region_motion(gray_now, gray_prev, x0, y0, x1, y1):
        """Mean abs grayscale diff of a region between two detection frames,
        normalized 0..1 (None for degenerate/clipped regions)."""
        if gray_prev is None:
            return None
        fh, fw = gray_now.shape[:2]
        x0, y0 = max(0, int(round(x0))), max(0, int(round(y0)))
        x1, y1 = min(fw, int(round(x1))), min(fh, int(round(y1)))
        if x1 - x0 < 2 or y1 - y0 < 2:
            return None
        roi_now = gray_now[y0:y1, x0:x1]
        roi_prev = gray_prev[y0:y1, x0:x1]
        if roi_now.shape != roi_prev.shape:
            return None
        import numpy as _np
        return float(_np.mean(_np.abs(roi_now.astype(_np.int16) - roi_prev.astype(_np.int16)))) / 255.0

    def face_motion_pair(gray_now, gray_prev, x, y, w, h):
        """(mouth, upper_face) motion for one face box. The consumer divides
        mouth by upper-face to cancel whole-head motion: a talker's mouth
        churns MORE than their forehead/eyes; a nodding listener moves
        uniformly. Verified on real two-host footage — raw mouth diff alone
        misattributes speech to a nodding listener."""
        mouth = region_motion(
            gray_now, gray_prev, x + 0.22 * w, y + 0.55 * h, x + 0.78 * w, y + 1.02 * h
        )
        upper = region_motion(gray_now, gray_prev, x, y, x + w, y + 0.5 * h)
        return mouth, upper

    # Seek once to the clip start (as before), then step through frames with
    # grab() — which decodes but skips the expensive color-convert + copy —
    # and only fully retrieve + run detection on the 1-in-`frame_interval`
    # frames we actually sample. Measured on a real 60s/1920x1080 clip against
    # a hard per-sample cv2.CAP_PROP_POS_MSEC seek (seeking to each sampled
    # timestamp directly instead): the hard seek was consistently *slower* —
    # ~1.8x on a ~8.3s-GOP encode, ~4x on a ~0.27s-GOP encode — because each
    # seek re-walks from the nearest prior keyframe (plus fixed per-call seek
    # overhead) even when the target is only a few frames away, while grab()
    # has no such cost. Combined with the downscale above, this measured
    # ~4.5x faster overall than the original full-res/decode-every-frame
    # implementation (8.37s -> 1.84s mean on that same clip), with a max
    # crop-center (cx) deviation of 0.008 against the original output.
    cap.set(cv2.CAP_PROP_POS_MSEC, max(0.0, start) * 1000.0)

    samples = []
    idx = 0
    prev_gray = None  # previous SAMPLED frame, grayscale, detection scale
    while True:
        t = idx / src_fps
        if t >= duration:
            break

        is_sample = idx % frame_interval == 0
        if is_sample:
            ok, frame = cap.read()
        else:
            ok = cap.grab()
            frame = None

        if not ok:
            break

        if is_sample and frame is not None:
            fh, fw = frame.shape[:2]
            if (fw, fh) != (width, height):
                width, height = fw, fh
                detect_w, detect_h, scale_x, scale_y = _compute_detect_size(width, height)
                detector.setInputSize((max(1, detect_w), max(1, detect_h)))

            # Downscale to the detector's intended input size before inference.
            detect_frame = (
                cv2.resize(frame, (detect_w, detect_h), interpolation=cv2.INTER_AREA)
                if (detect_w, detect_h) != (fw, fh)
                else frame
            )

            try:
                _, faces = detector.detect(detect_frame)
            except Exception:
                cap.release()
                print(json.dumps({"error": "face inference failed"}))
                return 6

            if multi:
                gray = cv2.cvtColor(detect_frame, cv2.COLOR_BGR2GRAY)
                out_faces = []
                if faces is not None:
                    for f in faces:
                        # Scale the detected box back up to source pixels
                        # (per-axis, so rounding in the downscaled size can't
                        # skew it) before normalizing — same correction as
                        # the default-mode cx below.
                        x_src = float(f[0]) / scale_x
                        y_src = float(f[1]) / scale_y
                        w_src = float(f[2]) / scale_x
                        h_src = float(f[3]) / scale_y
                        fcx = max(0.0, min(1.0, (x_src + w_src / 2.0) / max(1, width)))
                        fcy = max(0.0, min(1.0, (y_src + h_src / 2.0) / max(1, height)))
                        m, fm = face_motion_pair(
                            gray, prev_gray, float(f[0]), float(f[1]), float(f[2]), float(f[3])
                        )
                        out_faces.append({
                            "cx": fcx,
                            "cy": fcy,
                            "w": float(w_src) / max(1, width),
                            "h": float(h_src) / max(1, height),
                            "score": float(f[14]),
                            "m": round(m, 4) if m is not None else None,
                            "fm": round(fm, 4) if fm is not None else None,
                        })
                out_faces.sort(key=lambda ff: ff["cx"])
                samples.append({
                    "t": round(t, 3), "faces": out_faces, "seams": frame_seams(gray),
                })
                prev_gray = gray
            else:
                cx = None
                if faces is not None and len(faces) > 0:
                    best = max(faces, key=lambda f: float(f[2]) * float(f[3]))
                    # Scale the detected box back up to source pixels (per-axis,
                    # so rounding in the downscaled size can't skew it) before
                    # normalizing, so cx matches full-resolution detection.
                    x_src = float(best[0]) / scale_x
                    w_src = float(best[2]) / scale_x
                    center = (x_src + w_src / 2.0) / max(1, width)
                    cx = max(0.0, min(1.0, center))
                samples.append({"t": round(t, 3), "cx": cx})

        idx += 1

    cap.release()
    if not samples:
        print(json.dumps({"error": "no decoded frames"}))
        return 4
    print(json.dumps({"width": width, "height": height, "samples": samples}))
    return 0


if __name__ == "__main__":
    sys.exit(main())
