"""Tests for evidence_screens.py: `python -m unittest discover tools/cala-eval` (or pytest)."""

import math
import sys
import unittest
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import evidence_screens as E  # noqa: E402


class EvidenceFunctions(unittest.TestCase):
    def test_one_block_cannot_confirm(self):
        # Largest single-block gain (z at the cap): log(1 + q (e^{A cap - A^2/2} - 1)) = 2.85 < log(1/alpha).
        top = float(E.log_e(50.0))
        self.assertAlmostEqual(top, 2.849, places=3)
        self.assertLess(top, math.log(1 / E.ALPHA))
        self.assertGreaterEqual(2 * float(E.log_e(5.0)), math.log(1 / E.ALPHA))

    def test_a_4_sigma_block_and_a_silent_block(self):
        self.assertAlmostEqual(float(E.log_e(4.0)), 0.261, places=3)
        self.assertEqual(math.ceil(math.log(1 / E.ALPHA) / float(E.log_e(4.0))), 18)
        # Mean cost of a block under N(0, 1): about 3e-5, so ten silent hours of 1 s blocks cost about 1.1 of the
        # 4.6 a confirmation needs.
        z = np.linspace(-8, 8, 160001)
        dens = np.exp(-z * z / 2) / math.sqrt(2 * math.pi)
        mean = float((E.log_e(z) * dens).sum() * (z[1] - z[0]))
        self.assertLess(mean, 0)
        self.assertAlmostEqual(-mean * 36000, 1.13, delta=0.05)

    def test_mean_e_under_the_null_is_at_most_one(self):
        z = np.linspace(-10, 10, 200001)
        dens = np.exp(-z * z / 2) / math.sqrt(2 * math.pi)
        self.assertLessEqual(float((np.exp(E.log_e(z)) * dens).sum() * (z[1] - z[0])), 1.0)

    def test_two_sided_pair_function(self):
        # A proportional active block subtracts about log 2; a 4 sigma deviation adds about 6.6.
        self.assertAlmostEqual(float(E.log_e_two_sided(0.0)), math.log(0.5), places=3)
        self.assertAlmostEqual(float(E.log_e_two_sided(4.0)), float(E.log_e_two_sided(-4.0)))
        self.assertAlmostEqual(float(E.log_e_two_sided(9.0)), float(E.log_e_two_sided(4.0)))
        self.assertGreater(float(E.log_e_two_sided(4.0)), 6.5)

    def test_nan_blocks_carry_no_evidence(self):
        self.assertEqual(float(E.log_e(np.nan)), 0.0)

    def test_first_crossing(self):
        self.assertEqual(E.first_crossing(np.array([1.0, 1.0, 3.0]), 4.5, -3.0), (1, 2))
        self.assertEqual(E.first_crossing(np.array([-1.0, -2.5, 9.0]), 4.5, -3.0), (-1, 1))
        self.assertEqual(E.first_crossing(np.array([0.1]), 4.5, -3.0), (0, -1))


class Blocks(unittest.TestCase):
    def setUp(self):
        self.saved = E.BASELINE_S
        E.BASELINE_S = None

    def tearDown(self):
        E.BASELINE_S = self.saved

    def test_the_causal_baseline_removes_a_static_offset(self):
        E.BASELINE_S = 60.0
        rng = np.random.default_rng(2)
        t = np.arange(20000)
        u = 3.0 + rng.normal(0, 0.5, t.size)
        _i, z, _a, _b = E.block_z(t, u, np.full(t.size, 0.25), 20)
        self.assertEqual(z.size, 1000 - E.BASELINE_MIN)
        self.assertLess(abs(float(np.mean(z))), 0.2)
        self.assertAlmostEqual(float(np.var(z)), 1.0, delta=0.15)
    def test_block_z_is_unit_normal_for_white_coordinates(self):
        rng = np.random.default_rng(1)
        t = np.arange(40000)
        v = np.full(t.size, 0.25)
        u = rng.normal(0, 0.5, t.size)
        _i, z, _a, _b = E.block_z(t, u, v, 20)
        self.assertAlmostEqual(float(np.var(z)), 1.0, delta=0.1)

    def test_partial_blocks_are_dropped(self):
        t = np.array([0, 1, 2, 3, 20])
        _i, z, _a, _b = E.block_z(t, np.ones(5), np.ones(5), 4)
        self.assertEqual(z.size, 1)

    def test_auc_with_ties(self):
        self.assertEqual(E.auc([2, 3], [0, 1]), 1.0)
        self.assertEqual(E.auc([1], [1]), 0.5)


class PairRule(unittest.TestCase):
    def setUp(self):
        self.saved = E.BASELINE_S
        E.BASELINE_S = None

    def tearDown(self):
        E.BASELINE_S = self.saved

    def pair(self, ci, cj):
        rng = np.random.default_rng(3)
        n = ci.size
        t = np.arange(n)
        V = np.tile([1.0, 1.0, -0.3], (n, 1))
        L = np.linalg.cholesky(np.array([[1.0, -0.3], [-0.3, 1.0]]))
        e = rng.normal(size=(n, 2)) @ L.T
        return dict(t=t, ui=ci + e[:, 0], uj=cj + e[:, 1], V=V)

    def test_proportional_traces_merge_and_independent_ones_split(self):
        n, nb = 20 * 600, 20
        rng = np.random.default_rng(5)
        act = np.repeat(rng.random(n // nb) < 0.1, nb) * 3.0
        one = self.pair(act, 0.5 * act)
        lam, side, blocks = E.pair_rule(one, nb, 1.0)
        self.assertEqual(side, -1)
        self.assertGreater(blocks, 5)
        other = np.repeat(rng.random(n // nb) < 0.1, nb) * 3.0
        two = self.pair(act, other)
        lam2, side2, _ = E.pair_rule(two, nb, 1.0)
        self.assertEqual(side2, 1)
        self.assertGreater(lam2, lam)

    def test_a_silent_neighbour_is_not_merged_under_the_both_gate(self):
        n, nb = 20 * 600, 20
        rng = np.random.default_rng(7)
        act = np.repeat(rng.random(n // nb) < 0.1, nb) * 3.0
        quiet = self.pair(act, np.zeros(n))
        self.assertEqual(E.pair_rule(quiet, nb, 1.0, "either")[1], -1)
        _lam, side, blocks = E.pair_rule(quiet, nb, 1.0, "both")
        self.assertEqual((side, blocks), (0, 0))


class Truncate(unittest.TestCase):
    def test_truncate_keeps_only_early_frames(self):
        d = object.__new__(E.Dump)
        t = np.arange(10)
        d.cells = {1: dict(t=t, u=t * 1.0, m=np.zeros((10, 3)), v=np.ones(10)), 2: dict(t=t + 8, u=t * 1.0)}
        d.pairs = {(1, 2): dict(t=t + 5, ui=t * 1.0, uj=t * 1.0, V=np.ones((10, 3)), ver=np.zeros(10))}
        d.placebo_t, d.placebo_u, d.placebo_v = t, np.ones((10, 4)), np.ones((10, 4))
        d.frames = 18
        d.truncate(6)
        self.assertEqual(d.frames, 6)
        self.assertEqual(list(d.cells), [1])
        self.assertEqual(d.cells[1]["m"].shape, (6, 3))
        self.assertEqual(d.pairs[(1, 2)]["t"].tolist(), [5])
        self.assertEqual(d.placebo_u.shape, (6, 4))


if __name__ == "__main__":
    unittest.main()
