#!/usr/bin/env python3
"""Per-study results of the Reproducibility Project: Psychology (Open Science Collaboration 2015,
doi:10.1126/science.aac4716) for the originals in the claim-review packets.

The Science paper reports only aggregate results. Each replication has its own OSF project with the team's final
report (FLoRA's url_r), and the project's master data file (osf.io/fgjvw, rpp_data.csv) codes the original and
replication statistics and the "Replicate" judgement that FLoRA's outcome code comes from.

Writes RUN/cache/osc_rpp/:
  rpp_data.csv               the master data file
  rows/<doi slug>.txt        the master-data rows of this original (one per replicated study)
  reports/<osf node>.txt     the team's final report, converted to text
  index.json                 original DOI -> [{node, url, row, report_path, report_file}]
evidence.py lists the rows and reports in the packet; validate.py accepts quotes from them. Rebuild the affected
packets afterwards.

Usage: osc_rpp.py            (fetches what is missing; reruns reuse the cache)
"""
import csv
import io
import json
import re
import subprocess
import tempfile
import time
import urllib.request

from common import OSC, RUN, SEARCH, dump_json, load_json, load_packets
from evidence import slug

DIR = RUN / 'cache' / 'osc_rpp'
DATA_URL = 'https://osf.io/download/fgjvw/'
UA = {'User-Agent': 'flora-wikipedia-research/1.0'}

# Columns of rpp_data.csv shown to agents, in this order
COLS = ['Study Num', 'Study Title (O)', 'Authors (O)', 'Journal (O)', 'Volume (O)', 'Issue (O)', 'Pages (O)',
        'Project URL', 'Replicated study number (R)', 'Description of effect (O)', 'Type of analysis (O)',
        'Test statistic (O)', 'N (O)', 'Reported P-value (O)', 'Effect size (O)', 'Planned Power',
        "Original Author's Assessment", '1st author (R)', 'Senior author (R)', 'Institution 1st author (R)',
        'Test statistic (R)', 'N (R)', 'P-value (R)', 'Direction (R)', 'Type of analysis (R)', 'Effect Size (R)',
        'Power (R)', 'Replicate (R)', 'Notes (R)', 'Differences (R)', 'Replication similarity (R)',
        'Effect similarity (R)', 'Findings similarity (R)', 'T_r..O.', 'T_r..R.', 'O within CI R',
        'Meta-analytic estimate (Fz)', 'Meta-analysis significant']


def node(url):
    m = re.search(r'osf\.io/([a-z0-9]{5})', url or '')
    return m[1] if m else None


def get(url, tries=4):
    for i in range(tries):
        try:
            return urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=90).read()
        except Exception:
            if i == tries - 1:
                raise
            time.sleep(5 * (i + 1))


def osf_listing(url):
    out = []
    while url:
        d = json.loads(get(url))
        out += d['data']
        url = d['links'].get('next')
    return out


def osf_files(nid, component=''):
    """All files in the node's OSF storage (recursing into folders and into its components)."""
    out, todo = [], [f'https://api.osf.io/v2/nodes/{nid}/files/osfstorage/']
    while todo:
        for f in osf_listing(todo.pop()):
            a = f['attributes']
            if a['kind'] == 'folder':
                todo.append(f['relationships']['files']['related']['href'])
            else:
                out.append(dict(name=a['name'], path=component + a['materialized_path'], download=f['links']['download'],
                                modified=a.get('date_modified') or ''))
    for c in osf_listing(f'https://api.osf.io/v2/nodes/{nid}/children/'):
        out += osf_files(c['id'], f"{component}[{c['attributes']['title']}]")
    return out


def score(f):
    """How likely a file is the team's final (post-data) report."""
    n, name = f['path'].lower(), f['name'].lower()
    if not re.search(r'\.(pdf|docx?|odt|rtf|html?)$', name):
        return -99
    s = 4 * ('report' in n) + 2 * ('final' in n) + ('replication' in name) \
        + any(w in name for w in ['revised', 'after review', 'post', 'results'])
    s -= 6 * bool(re.search(r'pre[- _]?data|proposal|draft|consent|stimul|debrief|instruction|questionnaire', n))
    s -= 3 * bool(re.search(r'\[(data|materials|study materials|measures|procedure|analysis audit)[^\]]*\]', n)
                  and 'report' not in name)
    return s


def pick_report(files):
    docs = sorted((f for f in files if score(f) >= 1), key=lambda f: (score(f), f['modified']))
    return docs[-1] if docs else None


def to_text(data, name):
    ext = name.rsplit('.', 1)[-1].lower()
    if data[:4] == b'%PDF':
        ext = 'pdf'
    with tempfile.NamedTemporaryFile(suffix='.' + ext) as f:
        f.write(data)
        f.flush()
        if ext == 'pdf':
            return subprocess.run(['pdftotext', '-layout', f.name, '-'], capture_output=True, text=True, check=True).stdout
        return subprocess.run(['pandoc', f.name, '-t', 'plain', '--wrap=none'], capture_output=True, text=True,
                              check=True).stdout


def key(title):
    return re.sub(r'[^a-z0-9]', '', (title or '').lower())[:60]


def main():
    (DIR / 'rows').mkdir(parents=True, exist_ok=True)
    (DIR / 'reports').mkdir(exist_ok=True)
    data = DIR / 'rpp_data.csv'
    if not data.exists():
        data.write_bytes(get(DATA_URL))
    rpp = list(csv.DictReader(io.StringIO(data.read_bytes().decode('latin-1'))))
    by_node = {}
    for r in rpp:
        by_node.setdefault(node(r['Project URL']), []).append(r)

    wanted = {p['original_doi'].lower(): p['original_title'] for p in load_packets()
              if any(q['doi_r_norm'].lower() == OSC for q in p['pairs'])}
    flora = {}  # FLoRA rows of these originals whose replication is the RP:P paper or an OSF project
    with open(SEARCH / 'data' / 'flora.csv', newline='', encoding='utf-8-sig') as f:
        for r in csv.DictReader(f):
            if r['doi_o'].lower() in wanted and node(r['url_r']) and \
                    (r['doi_r'].lower() == OSC or node(r['url_r']) in by_node):
                flora.setdefault(r['doi_o'].lower(), []).append(r)

    index = load_json(DIR / 'index.json', {})
    for doi, title in sorted(wanted.items()):
        k = key(title)
        rows = [r for r in rpp if r['Completion (R)'].strip() == '1' and (
            (len(k) >= 15 and (key(r['Study Title (O)']).startswith(k) or k.startswith(key(r['Study Title (O)']))))
            or node(r['Project URL']) in {node(fr['url_r']) for fr in flora.get(doi, [])})]
        # FLoRA's url_r is the RP:P project or, for some rows, the report file itself (an OSF file GUID, not a node);
        # the project comes from the master data, whose report pick matched FLoRA's file in every such case
        nodes = list(dict.fromkeys(node(r['Project URL']) for r in rows))
        entries = []
        for nid in nodes:
            e = dict(node=nid, rpp_rows=[r['Study Num'] for r in rows if node(r['Project URL']) == nid])
            old = next((x for x in index.get(doi, []) if x['node'] == nid and x.get('report_path')), None)
            if old:
                e.update({k: old[k] for k in ['report_path', 'report_file', 'report_chars']})
            else:
                try:
                    rep = pick_report(osf_files(nid))
                    if rep:
                        text = to_text(get(rep['download']), rep['name'])
                        p = DIR / 'reports' / f'{nid}.txt'
                        p.write_text(f"[Replication report of the Reproducibility Project: Psychology study at "
                                     f"https://osf.io/{nid}/ (file {rep['path']}, {rep['download']})]\n\n" + text)
                        e.update(report_path=str(p.relative_to(RUN)), report_file=rep['path'], report_chars=len(text))
                    else:
                        e['report_error'] = 'no report-like document in OSF storage'
                except Exception as ex:
                    e['report_error'] = f'{type(ex).__name__}: {ex}'
            entries.append(e)
            print(doi, nid, e['rpp_rows'], e.get('report_file') or e.get('report_error'), e.get('report_chars', ''))
        if rows:
            (DIR / 'rows' / f'{slug(doi)}.txt').write_text(
                f'[Reproducibility Project: Psychology master data file (rpp_data.csv, https://osf.io/fgjvw), rows for '
                f'the original doi:{doi}. "Replicate (R)" is the replication team\'s yes/no judgement; T_r..O. and '
                f'T_r..R. are the original and replication effect sizes converted to correlations.]\n\n'
                + '\n\n---\n\n'.join('\n'.join(f'{c}: {r[c].strip()}' for c in COLS if (r.get(c) or '').strip())
                                         for r in rows) + '\n')
        else:
            print(doi, 'NO RPP ROW', title)
        index[doi] = entries
    dump_json(DIR / 'index.json', index)


if __name__ == '__main__':
    main()
