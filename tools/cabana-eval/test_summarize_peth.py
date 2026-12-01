"""Tests for summarize_peth.py: `python3 -m unittest discover tools/cabana-eval`."""

import math
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import summarize_peth as S  # noqa: E402

HEAD = (
    "regime\tactivity\tduration_s\tbase_rate_hz\tevents\tdrift\tseed\tvariant\tcell\tgain\t"
    "n_events\tn_edge\tn_overlap\tresponse\tp_response\tpadj_response\tresponsive\tresponse_t\t"
    "p_meandiff\twilcoxon_p\tlatency_s\tlatency_sign\tplanted_latency_s"
)


def row(seed, cell, gain, p, called, wil, lat, sign, response=1.0):
    return (
        f"markov\tevents\t600\t0.5\trandom:20:10\tnone\t{seed}\tdefault\t{cell}\t{gain}\t"
        f"30\t0\t0\t{response}\t{p}\t{p}\t{int(called)}\t2.0\t{p}\t{wil}\t{lat}\t{sign}\t0.3"
    )


class SummarizePeth(unittest.TestCase):
    def stats(self, lines):
        d = Path(tempfile.mkdtemp())
        p = d / "run.tsv"
        p.write_text("\n".join([HEAD, *lines]) + "\n")
        return S.per_seed(S.read_rows([p]), 0.05)

    def test_rates_per_seed(self):
        st = self.stats(
            [
                row(0, 0, 0, 0.01, True, 0.5, "NaN", 0),
                row(0, 1, 0, 0.5, False, 0.01, 0.2, 1),
                row(0, 2, 0, 0.5, False, 0.5, "NaN", 0),
                row(0, 3, 0, 0.5, False, 0.5, "NaN", 0),
                row(0, 4, 3, 0.01, True, 0.01, 0.5, 1),
                row(0, 5, 3, 0.2, False, 0.5, "NaN", 0),
                row(0, 6, -0.9, 0.01, True, 0.5, 0.4, -1, response=-1.0),
            ]
        )
        m = next(iter(st.values()))[0]
        self.assertEqual(m["fpr_resp"], 0.25)
        self.assertEqual(m["fpr_call"], 0.25)
        self.assertEqual(m["fpr_wilcoxon"], 0.25)
        self.assertEqual(m["fpr_latency"], 0.25)
        self.assertEqual(m["resp_g3"], 0.5)
        self.assertEqual(m["latency_g3"], 0.5)
        self.assertAlmostEqual(m["lat_err_s_g3"], 0.2)
        self.assertEqual(m["sign_ok_g-0.9"], 1.0)
        self.assertAlmostEqual(m["fdp"], 1 / 3)
        self.assertIn("## Calibration", S.report(st, 0.05))

    def test_no_called_cells_leave_fdp_undefined(self):
        st = self.stats([row(0, 0, 0, 0.5, False, 0.5, "NaN", 0)])
        self.assertTrue(math.isnan(next(iter(st.values()))[0]["fdp"]))


if __name__ == "__main__":
    unittest.main()
