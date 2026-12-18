"""Divider-bar seams on synthetic frames (`reframe_detect.frame_seams`)."""

from pathlib import Path
import sys
import unittest

try:
    import numpy as np
    import cv2  # noqa: F401  (frame_seams needs OpenCV)
except ImportError:  # pragma: no cover - the media image always has both
    np = None

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "detectors"))


def noisy_frame(width=640, height=360, seed=7):
    """Two textured camera halves: smooth gradients plus noise, no straight edges."""
    rng = np.random.default_rng(seed)
    y, x = np.mgrid[0:height, 0:width]
    base = 120 + 40 * np.sin(x / 37.0) * np.cos(y / 23.0)
    return np.clip(base + rng.normal(0, 3, (height, width)), 0, 255).astype(np.uint8)


@unittest.skipIf(np is None, "numpy/OpenCV unavailable")
class FrameSeamsTests(unittest.TestCase):
    def setUp(self):
        from reframe_detect import frame_seams
        self.frame_seams = frame_seams

    def test_a_black_bar_reports_both_edges_at_their_boundaries(self):
        frame = noisy_frame()
        frame[:, 317:323] = 0  # columns 317..322: edges at x = 317/640 and 323/640
        seams = self.frame_seams(frame)
        self.assertEqual(len(seams), 2)
        self.assertAlmostEqual(seams[0]["x"], 317 / 640, delta=0.0016)
        self.assertAlmostEqual(seams[1]["x"], 323 / 640, delta=0.0016)
        self.assertTrue(all(seam["h"] == 1.0 for seam in seams))

    def test_a_bar_under_a_banner_reports_its_covered_height(self):
        frame = noisy_frame()
        frame[:72] = 200  # a flat banner over the top fifth
        frame[72:, 318:322] = 230
        seams = self.frame_seams(frame)
        self.assertEqual(len(seams), 2)
        for seam in seams:
            self.assertGreaterEqual(seam["h"], 0.79)
            self.assertLessEqual(seam["h"], 0.82)

    def test_a_lone_straight_edge_is_not_a_seam(self):
        # A wall corner: one step, nothing flat between two edges.
        frame = noisy_frame()
        frame[:, 320:] = np.clip(frame[:, 320:].astype(np.int16) + 60, 0, 255).astype(np.uint8)
        self.assertEqual(self.frame_seams(frame), [])

    def test_a_strip_that_is_not_flat_is_not_a_bar(self):
        # Two edges 6 px apart with changing content between them (a set panel gap with props in front).
        frame = noisy_frame()
        frame[:, 316] = 0
        frame[:, 323] = 0
        frame[:, 317:323] = np.repeat(np.linspace(0, 255, 360, dtype=np.uint8)[::-1, None] * (np.arange(360)[:, None] % 40 < 20), 6, axis=1)
        self.assertEqual(self.frame_seams(frame), [])

    def test_a_bar_that_stops_short_of_the_bottom_third_is_not_a_seam(self):
        frame = noisy_frame()
        frame[:200, 317:323] = 0
        self.assertEqual(self.frame_seams(frame), [])

    def test_bars_at_the_frame_border_are_skipped(self):
        frame = noisy_frame()
        frame[:, 0:4] = 0
        frame[:, 636:] = 0
        self.assertEqual(self.frame_seams(frame), [])


if __name__ == "__main__":
    unittest.main()
