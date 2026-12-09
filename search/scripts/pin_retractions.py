#!/usr/bin/env python3
"""Pin the Retraction Watch database (Crossref) and convert it to the audit's pair format.

Each output row pairs a retracted paper (doi_o) with its retraction notice (doi_r), so
run_audit.R can check whether a Wikipedia page citing the paper also cites the notice.
Only records whose nature is "Retraction" are kept; a DOI with a later reinstatement
is dropped. Corrections and expressions of concern are outside this scope.
"""
import argparse, collections, csv, datetime, hashlib, io, json, pathlib, urllib.request

UA = 'FLoRA-Wikipedia-Audit/0.2 (https://github.com/forrtproject/flora-wikipedia)'
PROJECT = 'crossref%2Fretraction-watch-data'
FILE = 'retraction_watch.csv'
MISSING_PREFIX = '10.0000/retraction-watch-notice-missing-'
FIELDS = ['doi_o', 'title_o', 'author_o', 'journal_o', 'year_o', 'doi_r', 'title_r', 'apa_ref_r', 'year_r',
          'outcome', 'type', 'source', 'subject', 'retraction_reason', 'retraction_date',
          'retraction_watch_id', 'notice_doi_missing']


def get(url):
    req = urllib.request.Request(url, headers={'User-Agent': UA})
    with urllib.request.urlopen(req, timeout=300) as r:
        return r.read()


def clean_doi(x):
    x = (x or '').strip().lower()
    for prefix in ('https://doi.org/', 'http://doi.org/', 'https://dx.doi.org/', 'doi:'):
        if x.startswith(prefix):
            x = x[len(prefix):]
    return x if x.startswith('10.') else ''


def mdy_year(x):
    # Retraction Watch dates look like "3/14/2019 0:00".
    part = (x or '').split(' ')[0].split('/')
    return part[2] if len(part) == 3 else ''


def convert(rows):
    """Return (pairs, counts). Pure function so tests can exercise it offline."""
    by_doi = collections.defaultdict(list)
    for r in rows:
        doi = clean_doi(r.get('OriginalPaperDOI'))
        if doi:
            by_doi[doi].append(r)
    out, counts = [], collections.Counter()
    for doi, recs in by_doi.items():
        natures = [r.get('RetractionNature', '').strip() for r in recs]
        if 'Retraction' not in natures:
            counts['no_retraction_record'] += 1
            continue
        if 'Reinstatement' in natures:
            counts['reinstated'] += 1
            continue
        counts['retracted_dois'] += 1
        for r in recs:
            if r.get('RetractionNature', '').strip() != 'Retraction':
                continue
            notice = clean_doi(r.get('RetractionDOI'))
            # The audit requires both DOIs. A missing notice DOI gets an unregistered
            # placeholder (prefix 10.0000) so the paper is still discovered; such rows
            # can never show notice co-citation and are flagged.
            out.append({
                'doi_o': doi, 'title_o': r.get('Title', ''), 'author_o': r.get('Author', ''),
                'journal_o': r.get('Journal', ''), 'year_o': mdy_year(r.get('OriginalPaperDate')),
                'doi_r': notice or f'{MISSING_PREFIX}{r.get("Record ID", "")}', 'title_r': 'Retraction notice' if notice else '', 'apa_ref_r': '',
                'year_r': mdy_year(r.get('RetractionDate')),
                'outcome': 'retracted', 'type': 'retraction', 'source': 'Retraction Watch',
                'subject': r.get('Subject', ''), 'retraction_reason': r.get('Reason', ''),
                'retraction_date': r.get('RetractionDate', ''),
                'retraction_watch_id': r.get('Record ID', ''),
                'notice_doi_missing': 'TRUE' if not notice else 'FALSE'})
    out.sort(key=lambda x: (x['doi_o'], x['doi_r'], x['retraction_watch_id']))
    # The same paper–notice pair can appear in several records; keep one.
    seen, pairs = set(), []
    for x in out:
        if (x['doi_o'], x['doi_r']) not in seen:
            seen.add((x['doi_o'], x['doi_r']))
            pairs.append(x)
    counts['pairs'] = len(pairs)
    counts['pairs_without_notice_doi'] = sum(x['notice_doi_missing'] == 'TRUE' for x in pairs)
    return pairs, counts


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--output', required=True)
    a = p.parse_args()
    out = pathlib.Path(a.output)
    out.parent.mkdir(parents=True, exist_ok=True)
    if out.exists():
        raise SystemExit('Refusing to overwrite a pinned input; use a new path')
    api = (f'https://gitlab.com/api/v4/projects/{PROJECT}/repository/commits'
           f'?path={FILE}&per_page=1')
    commit = json.loads(get(api))[0]
    url = f'https://gitlab.com/crossref/retraction-watch-data/-/raw/{commit["id"]}/{FILE}'
    content = get(url)
    rows = list(csv.DictReader(io.StringIO(content.decode('utf-8-sig', errors='replace'))))
    needed = {'OriginalPaperDOI', 'RetractionDOI', 'RetractionNature', 'Subject', 'Reason'}
    if not rows or not needed.issubset(rows[0]):
        raise SystemExit('Upstream CSV schema does not contain required fields')
    pairs, counts = convert(rows)
    tmp = out.with_suffix('.csv.tmp')
    with tmp.open('w', newline='', encoding='utf-8') as f:
        w = csv.DictWriter(f, fieldnames=FIELDS)
        w.writeheader()
        w.writerows(pairs)
    tmp.rename(out)
    provenance = {
        'source_url': url, 'upstream_file_commit': commit['id'],
        'upstream_file_commit_time': commit['committed_date'],
        'upstream_commit_url': commit['web_url'],
        'retrieved_at': datetime.datetime.now(datetime.timezone.utc).isoformat(),
        'upstream_sha256': hashlib.sha256(content).hexdigest(),
        'upstream_rows': len(rows), 'filter': 'RetractionNature == Retraction; reinstated DOIs dropped',
        **counts, 'incremental_metered_api_cost_usd': 0}
    pathlib.Path(str(out) + '.provenance.json').write_text(json.dumps(provenance, indent=2) + '\n')
    print(json.dumps(provenance, indent=2))


if __name__ == '__main__':
    main()
