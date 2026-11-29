"""Live (Discover end) vs Extract peak SNR per cell, from live_qc_chrome.mjs output.

usage: live_qc_compare.py OUT_DIR   (needs numpy)
"""
import json, glob, numpy as np, re
import sys
D = sys.argv[1]
for f in sorted(glob.glob(f'{D}/cells-*.json')):
    tag=re.search(r'cells-(.*)\.json',f).group(1); d=json.load(open(f))
    de={r['id']:r for r in d['discoverEnd']}; ex={r['id']:r for r in d['extractEnd']}
    ids=[i for i in de if i in ex and de[i]['snr'] is not None and ex[i]['snr'] is not None and np.isfinite(de[i]['snr']) and np.isfinite(ex[i]['snr'])]
    a=np.array([de[i]['snr'] for i in ids]); b=np.array([ex[i]['snr'] for i in ids])
    scopes={s:sum(1 for i in ids if de[i]['scope']==s) for s in ['window','live']}
    pa=np.array([de[i]['pass'] for i in ids]); pb=np.array([ex[i]['pass'] for i in ids])
    lowa=a<5; lowb=b<5
    print(f"{tag}: n={len(ids)} scopes@discoverEnd={scopes} median discoverEnd {np.median(a):.1f} extract {np.median(b):.1f} ratio median {np.median(a/b):.2f} p10 {np.percentile(a/b,10):.2f} p90 {np.percentile(a/b,90):.2f} spearman {np.corrcoef(np.argsort(np.argsort(a)),np.argsort(np.argsort(b)))[0,1]:.3f}; low<5 discoverEnd {lowa.sum()} extract {lowb.sum()} ; flips low->ok {int((lowa&~lowb).sum())} ok->low {int((~lowa&lowb).sum())}")
