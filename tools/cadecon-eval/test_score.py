"""Tests of score.py and kernel_shape.py: python3 -m unittest discover tools/cadecon-eval."""

import math
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(__file__))

try:
    import numpy  # noqa: F401

    HAVE_NUMPY = True
except ImportError:
    HAVE_NUMPY = False

if HAVE_NUMPY:
    import kernel_shape
    import score


@unittest.skipUnless(HAVE_NUMPY, "needs numpy")
class KernelShapeTest(unittest.TestCase):
    def test_tpeak_closed_form(self):
        tr, td = 0.05, 0.5
        t = kernel_shape.tpeak(tr, td)
        # The derivative of exp(-t/td) - exp(-t/tr) vanishes at the peak.
        self.assertAlmostEqual(-math.exp(-t / td) / td + math.exp(-t / tr) / tr, 0.0, places=9)

    def test_octave_errors_zero_at_truth_and_one_at_double(self):
        self.assertEqual(kernel_shape.octave_errors(0.1, 1.0, 0.1, 1.0), (0.0, 0.0))
        tp, fw = kernel_shape.octave_errors(0.2, 2.0, 0.1, 1.0)
        self.assertAlmostEqual(tp, 1.0, places=9)
        self.assertAlmostEqual(fw, 1.0, places=3)


@unittest.skipUnless(HAVE_NUMPY, "needs numpy")
class CycleTest(unittest.TestCase):
    def test_alternating_trail_is_a_cycle(self):
        tp = [0.0] * 29 + [0.3 if i % 2 else -0.1 for i in range(40)]
        c = score.cycle(tp, settled=False)
        self.assertTrue(c["cycle"])
        self.assertFalse(c["wander"])
        self.assertAlmostEqual(c["amp"], 0.4)
        self.assertEqual(c["phases"], (-0.1, 0.3))

    def test_settled_loop_never_cycles(self):
        tp = [0.0] * 29 + [0.3 if i % 2 else -0.1 for i in range(40)]
        self.assertFalse(score.cycle(tp, settled=True)["cycle"])

    def test_drift_is_wander(self):
        tp = [0.15 * i for i in range(60)]
        c = score.cycle(tp, settled=False)
        self.assertFalse(c["cycle"])
        self.assertTrue(c["wander"])

    def test_short_trail_is_not_scored(self):
        self.assertIsNone(score.cycle([0.0] * 35, settled=False)["amp"])


@unittest.skipUnless(HAVE_NUMPY, "needs numpy")
class ScoreRunTest(unittest.TestCase):
    def run_of(self, trail, stop=None, settle=None):
        return {
            "fs": 30,
            "trueKernel": {"tauRise": 0.1, "tauDecay": 1.0},
            "stopAt": stop,
            "settleAt": settle,
            "trail": [
                {
                    "iteration": i + 1,
                    "tauRise": r,
                    "tauDecay": d,
                    "metrics": {"lag": 0.5, "corr0": 0.9},
                }
                for i, (r, d) in enumerate(trail)
            ],
        }

    def test_ship_is_the_stop_iterate_and_end_the_last(self):
        trail = [(1 / 30, 1.0)] * 3 + [(0.1, 1.0)] * 5
        s = score.score_run(self.run_of(trail, stop=4, settle=8))
        self.assertEqual(s["ship"]["iter"], 4)
        self.assertEqual(s["end"]["iter"], 8)
        self.assertEqual(s["end"]["tp"], 0.0)
        self.assertFalse(s["ship"]["floor"])
        self.assertTrue(score.score_run(self.run_of(trail, stop=2))["ship"]["floor"])

    def test_unstopped_loop_ships_at_the_cap(self):
        trail = [(0.1, 1.0)] * 40
        s = score.score_run(self.run_of(trail), ship_cap=30)
        self.assertEqual(s["ship"]["iter"], 30)

    def test_bounds(self):
        s = score.score_run(self.run_of([(0.5, 0.505)]))
        self.assertTrue(s["end"]["kbound"])
        self.assertTrue(s["end"]["ceil"])

    def test_group_of(self):
        self.assertEqual(
            score.group_of("x/slow_dense_6_s3_twinrl.json"), ("slow_dense_6", "twinrl", 3)
        )
        self.assertEqual(score.group_of("other.json"), ("other", "", None))


if __name__ == "__main__":
    unittest.main()
