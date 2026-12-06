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

The students' own replication reports, where FLoRA's url_r or the authors' repository links one, are fetched
with --fetch-reports into reports/<row key>.txt and listed with the rows.

Usage: boyce_power.py [--fetch-reports]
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


# Report of the student replication behind each credible row (FLoRA url_r, or the copy in the authors' reports/
# folder). Matched to the row by replication sample size and academic year. None found for monin2008, birch2007_1
# (FLoRA's two links are birch2007_2 and a later rescue study), vohs2006, wilson2014, livingston2012,
# haimovitz2016_2 and brown-iannuzzi2017_2.
STATIC = 'https://rstudio-pubs-static.s3.amazonaws.com/'
REPORTS = {
    'albarracín2008': 'https://osf.io/download/s4j7e/',  # osf.io/yt5q8, "Albarracin et al. 2008 replication report.pdf"
    'nook2017': STATIC + '674065_fa85eb7310c94394a365b2fd7a4f9225.html',  # rpubs.com/HannahEveMarshall/674065
    'correll2007': STATIC + '261365_0d71cb55cd9245539ae7984931edbc4f.html',  # rpubs.com/dmetaxak/correll2007
    'nekmat2019': STATIC + '333287_a1f6ccb88f36405e802c143a248a2206.html',
    'maddux2008': STATIC + '982512_a7900cd418c942cc8cb8a294582d31b6.html',  # authors' reports/maddux2008.html
    'brady2011': 'https://raw.githubusercontent.com/vboyce/251-254-MA/HEAD/reports/brady2011.pdf',
    'sheppes2011': STATIC + '843290_1802edc4e2094503b91d911f83d88003.html',  # authors' reports/sheppes2011.html
    'storm2015': STATIC + '163320_23363f25475b47ff8ed5182d7307d0ee.html',  # rpubs.com/mkmartykeil/replicationfinal
    'brown-iannuzzi2017_1': STATIC + '262502_057e5bcfffc44dc1a242ac06fd15f5b3.html',  # rpubs.com/catherinecthomas/final_replication
    'jordan2017_2': STATIC + '442792_7b0a768f712e4e7b8284e0b97c3554e0.html',  # authors' reports/jordan2017_2.html
    'mirault2018': STATIC + '677256_b80353810ad848b89df6ddacf95c2a0b.html',  # authors' reports/mirault2018.html
}


def fetch_reports():
    import subprocess
    import tempfile
    import urllib.request
    import bs4
    (DIR / 'reports').mkdir(exist_ok=True)
    for key, url in REPORTS.items():
        req = urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0'})
        data = urllib.request.urlopen(req, timeout=60).read()
        if data[:4] == b'%PDF':
            with tempfile.NamedTemporaryFile(suffix='.pdf') as f:
                f.write(data)
                f.flush()
                text = subprocess.run(['pdftotext', '-layout', f.name, '-'], capture_output=True, text=True, check=True).stdout
        else:
            soup = bs4.BeautifulSoup(data.decode('utf-8', 'replace'), 'html.parser')
            for x in soup(['script', 'style', 'img', 'svg', 'noscript']):
                x.decompose()
            text = re.sub(r'\n\s*\n+', '\n\n', soup.get_text('\n'))
        if len(text) < 3000:
            raise SystemExit(f'{key}: only {len(text)} characters from {url}')
        (DIR / 'reports' / f'{key}.txt').write_text(
            f'[Student replication report behind row {key} of Boyce, Mathur & Frank (2023), from {url}]\n\n' + text)
        print(key, len(text))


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
          ('power', 'Power to detect the original effect (prototype)'),
          ('report_path', "Student's replication report (full text)")]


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
                credible=p is not None and p >= THRESHOLD,
                report_path=str((DIR / 'reports' / f'{k}.txt').relative_to(RUN)) if (DIR / 'reports' / f'{k}.txt').exists() else None))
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
    import sys
    if '--fetch-reports' in sys.argv:
        fetch_reports()
    main()
