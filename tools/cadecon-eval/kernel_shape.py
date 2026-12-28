"""Shape of a bi-exponential kernel exp(-t/tau_d) - exp(-t/tau_r): time to peak and FWHM (seconds).

Needs numpy.
"""

import math

import numpy as np


def tpeak(tr, td):
    """Time to peak (s) of exp(-t/td) - exp(-t/tr); tr when the two are equal."""
    if abs(td - tr) < 1e-12:
        return tr
    return tr * td * math.log(td / tr) / (td - tr)


def fwhm(tr, td, n=20000):
    """Full width at half maximum (s), on a 20000-point grid over [0, 12 td] with linear crossings."""
    t = np.linspace(0, 12 * td, n)
    y = np.exp(-t / td) - np.exp(-t / tr)
    pk = y.max()
    above = np.where(y >= pk / 2)[0]
    a, b = above[0], above[-1]
    t0 = t[a - 1] + (pk / 2 - y[a - 1]) / (y[a] - y[a - 1]) * (t[a] - t[a - 1]) if a > 0 else t[a]
    t1 = t[b] + (y[b] - pk / 2) / (y[b] - y[b + 1]) * (t[b + 1] - t[b]) if b + 1 < n else t[b]
    return float(t1 - t0)


def octave_errors(tr, td, true_tr, true_td):
    """Signed octave errors (log2 estimate / truth) of time to peak and FWHM."""
    return (
        math.log2(tpeak(tr, td) / tpeak(true_tr, true_td)),
        math.log2(fwhm(tr, td) / fwhm(true_tr, true_td)),
    )
