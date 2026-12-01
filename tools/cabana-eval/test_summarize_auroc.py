"""Tests for summarize_auroc.py: `python3 -m unittest discover tools/cabana-eval`."""

import math
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import summarize_auroc as S  # noqa: E402

HEAD = (
    "regime\tactivity\tduration_s\tspeeds\tcomparison\tseed\tvariant\tcell\tstate_gain\t"
    "speed_gain\tauroc\tp\tpadj\tn_shuffles\tgroups_ks\twarn"
)


def row(seed, variant, cell, sg, vg, p, padj):
    return (
        f"markov\tevents\t1200\t3/7\ts1_vs_rest\t{seed}\t{variant}\t{cell}\t{sg}\t{vg}\t0.5\t"
        f"{p}\t{padj}\t999\tNaN\t0"
    )


class SummarizeAuroc(unittest.TestCase):
    def write(self, lines):
        d = Path(tempfile.mkdtemp())
        p = d / "run.tsv"
        p.write_text("\n".join([HEAD, *lines]) + "\n")
        return p

    def test_rates_split_untuned_and_speed_cells(self):
        p = self.write(
            [
                row(0, "plain", 0, 0, 0, 0.01, 0.2),
                row(0, "plain", 1, 0, 0, 0.5, 0.5),
                row(0, "plain", 2, 0, 10, 0.01, 0.01),
                row(0, "plain", 3, 0, 10, 0.01, 0.2),
                row(0, "plain", 4, 0, 10, "NaN", "NaN"),
                row(0, "plain", 5, 2, 10, 0.001, 0.01),
                row(0, "plain", 6, 2, 10, 0.3, 0.6),
            ]
        )
        m = S.per_seed(S.read_rows([p]), 0.05)[
            ("markov", "events", 1200.0, "3/7", "s1_vs_rest", "plain")
        ][0]
        self.assertEqual(m["fpr_untuned"], 0.5)
        # A NaN p-value is no test.
        self.assertEqual(m["fpr_speed"], 1.0)
        self.assertEqual(m["power_g2_v10"], 0.5)
        self.assertEqual(m["power_adj_g2_v10"], 0.5)
        # Corrected calls: cells 2 (speed only) and 5 (tuned).
        self.assertEqual(m["fdp"], 0.5)
        self.assertTrue(math.isnan(m["groups_ks"]))

    def test_report_pairs_variants_with_plain(self):
        lines = []
        for seed in range(3):
            for v, p in (("plain", 0.01), ("s2", 0.5)):
                lines.append(row(seed, v, 0, 0, 10, p, p))
        out = S.report(S.per_seed(S.read_rows([self.write(lines)]), 0.05), 0.05)
        self.assertIn("| s2 | fpr_speed | -1.000 [-1.000, -1.000] | yes |", out)


if __name__ == "__main__":
    unittest.main()
