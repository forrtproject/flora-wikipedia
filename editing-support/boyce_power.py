#!/usr/bin/env python3
"""Power of each Boyce et al. 2023 (doi:10.1098/rsos.231240) student replication to detect its original effect.

Boyce, Mathur & Frank pooled 176 PSYCH 251 class replications; per-study results exist only in their coded
dataset (github.com/vboyce/251-254-MA, linked from osf.io/xwn9m). We count a replication as credible
evidence only if it had at least 80% power (two-sided alpha .05) to detect the original study's effect size
as Boyce et al. computed it, in the same design. The original's test statistic z = d / SE(d) (or b / SE(b)
for a regression coefficient) is scaled by the square root of the ratio of participants, replication to
original, which is the power-analysis convention and does not depend on the effect-size metric. (Boyce et
al.'s replication SEs are not used: some replications were analysed at trial level, e.g. t(1101.9) with 56
participants, which would overstate power.) The original N is the one implied by the original's degrees of
freedom when Boyce et al. derived it. Rows without an original test statistic have unknown power and are not
credible.

Writes RUN/cache/boyce_osf/power.json (read by common.load_packets, which drops Boyce et al. as a replication
of originals without a credible row) and, per original with credible rows, rows/<doi slug>.txt, which
evidence.py lists in the packet as the replication's dataset rows. Rebuild the affected packets afterwards.

Usage: boyce_power.py
"""
import csv
import json
import math
import re
from statistics import NormalDist

from common import RUN
from evidence import slug

BOYCE = '10.1098/rsos.231240'
DIR = RUN / 'cache' / 'boyce_osf'
THRESHOLD = 0.80
# original DOI -> rows of Boyce's dataset (matched on the article link and citation in raw_data.csv)
ROWS = {
    '10.1037/0022-3514.77.4.785': ['kim1999'],
    '10.1037/0022-3514.95.1.76': ['monin2008'],
    '10.1037/a0012833': ['albarracín2008'],
    '10.1037/a0031047': ['gray2014'],
    '10.1037/a0035663': ['goff2014'],
    '10.1037/pspi0000081': ['rogers2017'],
    '10.1037/xge0000263': ['nook2017'],
    '10.1073/pnas.1118373109': ['piff2012'],
    '10.1086/511799': ['correll2007'],
    '10.1111/j.1467-9280.2007.01909.x': ['birch2007_1', 'birch2007_2'],
    '10.1111/j.1467-9280.2008.02157.x': ['payne2008'],
    '10.1126/science.1132491': ['vohs2006'],
    '10.1126/science.1238041': ['mani2013'],
    '10.1126/science.1250830': ['wilson2014'],
    '10.1177/0093650215609676': ['nekmat2019'],
    '10.1177/0146167207309195': ['maddux2008'],
    '10.1177/0146167214524992': ['fu2014'],
    '10.1177/0956797610397956': ['brady2011'],
    '10.1177/0956797611418350': ['sheppes2011'],
    '10.1177/0956797611428079': ['livingston2012'],
    '10.1177/0956797612449177': ['feinberg2013'],
    '10.1177/0956797613508412': ['wilkins2014'],
    '10.1177/0956797614527113': ['craig2014'],
    '10.1177/0956797614559285': ['storm2015'],
    '10.1177/0956797615625640': ['chou2016'],
    '10.1177/0956797616639727': ['haimovitz2016_1', 'haimovitz2016_2'],
    '10.1177/0956797616640705': ['huh2016'],
    '10.1177/0956797616674999': ['brown-iannuzzi2017_1', 'brown-iannuzzi2017_2'],
    '10.1177/0956797616685771': ['jordan2017_1', 'jordan2017_2'],
    '10.1177/0956797618806296': ['mirault2018'],
    '10.1177/0956797618818484': ['pilditch2019'],
}


def num(x):
    try:
        v = float(x)
        return None if math.isnan(v) else v
    except (TypeError, ValueError):
        return None


def power(r):
    d, se = num(r.get('target_d_calc')), num(r.get('target_d_calc_se'))
    if d is not None and se:
        z, how = abs(d) / se, 'original d / SE(d)'
    else:
        m = re.fullmatch(r'bse:?b=([-.\d]+)\(([.\d]+)\)', (r.get('target_raw_stat') or '').replace(' ', ''))
        if not m:
            return None, None, 'no original test statistic in Boyce et al.\'s data'
        z, how = abs(float(m[1])) / float(m[2]), 'original b / SE(b)'
    nt = num(r.get('target_N_calc')) or num(r.get('target_N'))
    nr = num(r.get('replication_N'))
    if not nt or not nr:
        return None, None, 'sample sizes missing'
    zr, N = z * math.sqrt(nr / nt), NormalDist()
    return N.cdf(zr - 1.96) + N.cdf(-zr - 1.96), z, f'{how}, N {nt:.0f} -> {nr:.0f}'


HEADER = """[Coded dataset of Boyce, Mathur & Frank (2023), doi:10.1098/rsos.231240: the rows for this original study.
Source: github.com/vboyce/251-254-MA (linked from osf.io/xwn9m), data/raw_data.csv and data/processed_data.csv, commit {commit}.
Each row is one student replication from Stanford's PSYCH 251 methods class. Boyce et al.'s codes, in their words
(article, Results and Methods): the subjective replication score (0 to 1; 1 = replicated) was "coded by two independent
raters ... with discrepancies resolved by discussion" and is their primary outcome. p_orig is "the p-value on the null
hypothesis that the original and replication statistics are from the same distribution"; prediction_interval is
"whether the replication statistic fell within the prediction interval of the original statistic". Effect sizes d are
standardized mean differences Boyce et al. recalculated from the reported statistics; a negative replication d means
the opposite direction to the original.
Only replications with at least 80% power to detect the original effect size are listed (power computed by the
FLoRA prototype, not by Boyce et al.: the original test statistic scaled by the square root of the ratio of sample sizes,
two-sided alpha .05).]
"""

FIELDS = [('target_cite', 'Original article'), ('study', 'Original study replicated'), ('effect', 'Key effect (Boyce et al.)'),
          ('how_close', 'Closeness of the replication (Boyce et al.)'), ('target_N', 'Original N'),
          ('target_raw_stat', 'Original key statistic as coded'), ('target_d', 'Original d (Boyce et al.)'),
          ('target_p', 'Original p (recalculated)'), ('replication_N', 'Replication N'),
          ('replication_raw_stat', 'Replication key statistic as coded'), ('rep_d', 'Replication d (Boyce et al.)'),
          ('rep_p', 'Replication p (recalculated)'), ('same_dir', 'Same direction as original'),
          ('instructor_code', 'Replication code: instructor'), ('report_code', 'Replication code: student report'),
          ('adjudicated_code', 'Replication code: adjudicated'),
          ('subjective_replication_score', 'Subjective replication score (final)'),
          ('p_orig', 'p_orig'), ('pred_int', 'Replication within prediction interval'),
          ('power', 'Power to detect the original effect (prototype)')]


def fmt(v):
    if isinstance(v, float):
        return f'{v:.3g}'
    return 'not available' if v in (None, '', 'NA') else str(v)


def render(rows, commit):
    out = [HEADER.format(commit=commit)]
    for i, r in enumerate(rows, 1):
        out += [f'Row {i} ({r["key"]})'] + [f'  {label}: {fmt(r[k])}' for k, label in FIELDS] + ['']
    return '\n'.join(out)


def main():
    proc = {r['target_lastauthor_year']: r for r in csv.DictReader(open(DIR / 'processed_data.csv'))}
    raw = {r['target_lastauthor_year']: r for r in csv.DictReader(open(DIR / 'raw_data.csv'))}
    out = {}
    for doi, keys in ROWS.items():
        rows = []
        for k in keys:
            r = proc.get(k) or raw[k]
            p, z, how = power(r)
            rw = raw[k]
            rows.append(dict(
                key=k, study=rw['study_number'], effect=rw['effect_description'], target_cite=rw['target_cite'],
                in_boyce_analysis=k in proc, include=r['include'], how_close=r['how_close'],
                target_N=r['target_N'], replication_N=r['replication_N'],
                target_d=num(r.get('target_d_calc')), target_p=num(r.get('target_p_calc')),
                rep_d=num(r.get('rep_d_calc')), rep_p=num(r.get('rep_p_calc')), same_dir=r['same_dir'],
                subjective_replication_score=num(r.get('sub_rep')) if k in proc else None,
                instructor_code=r['replicated_instructor_code'], report_code=r['replicated_report_code'],
                adjudicated_code=r['adjudicated_replication_code'],
                target_raw_stat=r['target_raw_stat'], replication_raw_stat=r['replication_raw_stat'],
                p_orig=num(r.get('p_orig')), pred_int=r.get('predInt'),
                original_z=None if z is None else round(z, 2),
                power=None if p is None else round(p, 3), power_basis=how,
                credible=p is not None and p >= THRESHOLD))
        out[doi] = rows
    (DIR / 'power.json').write_text(json.dumps(out, indent=1, ensure_ascii=False))
    commit = (DIR / 'COMMIT').read_text().strip()
    (DIR / 'rows').mkdir(exist_ok=True)
    for doi, rows in out.items():
        path = DIR / 'rows' / f'{slug(doi)}.txt'
        if any(r['credible'] for r in rows):
            path.write_text(render([r for r in rows if r['credible']], commit))
        elif path.exists():
            path.unlink()
    for doi, rows in out.items():
        for r in rows:
            pw = '  n/a' if r['power'] is None else f"{r['power']:.2f}"
            print(f"{'CRED' if r['credible'] else '    '} {pw} {r['key']:22} d_t={r['target_d']} N {r['target_N']}->{r['replication_N']} "
                  f"rep_d={r['rep_d']} rep_p={r['rep_p']} sub_rep={r['subjective_replication_score']} | {r['power_basis']}")


if __name__ == '__main__':
    main()
