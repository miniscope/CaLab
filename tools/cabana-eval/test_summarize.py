"""Tests for summarize.py: `python3 -m unittest discover tools/cabana-eval`."""

import math
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import summarize as S  # noqa: E402

HEAD = (
    "regime\tactivity\tduration_s\tdrift\tspeed_mod\tmodulated\tseed\tvariant\tcell\tgain\tsigma_cm\tinformation\t"
    "p_information\tpadj_information\tstability\tp_stability\tpadj_stability\tis_place"
)


def row(seed, variant, cell, gain, p_i, p_s, place, drift=0):
    return (
        f"markov\tevents\t600\t{drift}\t0\tuntuned\t{seed}\t{variant}\t{cell}\t{gain}\t3\t0.5\t"
        f"{p_i}\t{p_i}\t0.1\t{p_s}\t{p_s}\t{int(place)}"
    )


class Summarize(unittest.TestCase):
    def write(self, lines):
        d = Path(tempfile.mkdtemp())
        p = d / "run.tsv"
        p.write_text("\n".join([HEAD, *lines]) + "\n")
        return p

    def test_rates_per_seed(self):
        p = self.write(
            [
                row(0, "default", 0, 0, 0.01, 0.01, True),
                row(0, "default", 1, 0, 0.5, 0.01, False),
                row(0, "default", 2, 0, 0.5, 0.5, False),
                row(0, "default", 3, 0, 0.04, 0.5, False),
                row(0, "default", 4, 5, 0.01, 0.01, True),
                row(0, "default", 5, 5, 0.01, 0.2, False),
            ]
        )
        st = S.per_seed(S.read_rows([p]), 0.05)
        m = st[("markov", "events", 600.0, 0.0, 0.0, "untuned", "default")][0]
        self.assertEqual(m["fpr_information"], 0.5)
        self.assertEqual(m["fpr_stability"], 0.5)
        self.assertEqual(m["fpr_both_raw"], 0.25)
        self.assertEqual(m["fpr_place"], 0.25)
        self.assertEqual(m["power_place_g5"], 0.5)
        self.assertEqual(m["power_information_g5"], 1.0)
        self.assertEqual(m["power_stability_g5"], 0.5)
        self.assertEqual(m["power_stability_adj_g5"], 0.5)
        self.assertEqual(m["power_information_adj_g5"], 1.0)
        self.assertEqual(m["fdp"], 0.5)

    def test_interval_is_over_seeds(self):
        m, lo, hi, n = S.mean_ci([0.0, 0.1, 0.2])
        self.assertAlmostEqual(m, 0.1)
        self.assertEqual(n, 3)
        self.assertAlmostEqual(hi - m, 4.303 * 0.1 / math.sqrt(3))
        self.assertTrue(math.isnan(S.mean_ci([0.3])[1]))

    def test_paired_difference_of_identical_arms_is_zero(self):
        lines = []
        for seed in range(3):
            for v in ("default", "null_seed"):
                lines.append(row(seed, v, 0, 0, 0.01 * (seed + 1), 0.5, False))
                lines.append(row(seed, v, 1, 5, 0.01, 0.01, True))
        rep = S.report(S.per_seed(S.read_rows([self.write(lines)]), 0.05), 0.05)
        self.assertIn(
            "| markov | events | 600 | 0 | 0 | untuned | null_seed | fpr_information | 0.000", rep
        )
        self.assertNotIn("| yes |", rep)

    def test_modulated_arms_are_kept_apart(self):
        lines = []
        for seed in range(3):
            lines.append(row(seed, "default", 0, 0, 0.5, 0.5, False))
            lines.append(row(seed, "default", 0, 0, 0.01, 0.01, True, drift=1))
            lines.append(row(seed, "halves", 0, 0, 0.01, 0.5, False, drift=1))
        st = S.per_seed(S.read_rows([self.write(lines)]), 0.05)
        plain = st[("markov", "events", 600.0, 0.0, 0.0, "untuned", "default")]
        drift = st[("markov", "events", 600.0, 1.0, 0.0, "untuned", "default")]
        self.assertEqual(plain[0]["fpr_place"], 0.0)
        self.assertEqual(drift[0]["fpr_place"], 1.0)
        rep = S.report(st, 0.05)
        self.assertIn("| markov | events | 600 | 1 | 0 | untuned | halves | fpr_place | -1.000", rep)

    def test_files_without_modulation_columns_read_as_unmodulated(self):
        old = HEAD.replace("drift\tspeed_mod\tmodulated\t", "")
        p = Path(tempfile.mkdtemp()) / "old.tsv"
        p.write_text(old + "\n" + "markov\tevents\t600\t0\tdefault\t0\t0\t3\t0.5\t0.01\t0.01\t0.1\t0.5\t0.5\t0\n")
        st = S.per_seed(S.read_rows([p]), 0.05)
        self.assertIn(("markov", "events", 600.0, 0.0, 0.0, "untuned", "default"), st)


if __name__ == "__main__":
    unittest.main()
