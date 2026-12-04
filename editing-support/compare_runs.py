#!/usr/bin/env python3
"""Compare brief-v6 drafts of the same items across routes (e.g. one run vs a reconciled joint run).

For each item: the card class (edit / optional / none), the no-change tier, the action, each
replication's coded fields, validation results, and (for a reconciled route) the reconciler's own
list of differences, with Draft 1/2 mapped back to routes. Writes JSON for a report.

Usage: compare_runs.py OUT_JSON RECON_ROUTE ROUTE ...   (routes in display order; RECON_ROUTE may be '-')
"""
import json
import sys

from build_site import draft_tier, strength_class
from common import RUN, dump_json
from validate import check

REP_FIELDS = ['method', 'tested_result', 'bears_on_article_claim', 'result_vs_article_claim', 'already_on_page',
              'report_accurate']


def summary(d, pk):
    errs, warns = check(d, pk)
    return dict(
        cls=strength_class(d), tier=draft_tier(d), strength=d.get('edit_strength'), action=d['proposed_action'],
        basis=d.get('no_change_basis'), scope=d['article_scope'], function=d['citation_function'],
        article_use=d.get('article_use'), rationale=d['rationale'], assessment=d['assessment'],
        reps=[{k: r.get(k) for k in ['doi'] + REP_FIELDS} for r in d['replications_assessed']],
        n_content_points=len(d.get('content_points') or []), n_alternatives=len(d.get('alternatives') or []),
        errors=errs, warnings=warns)


def main(out, recon, routes):
    keys = json.loads((RUN / 'reconcile_keys' / f'{recon}.json').read_text()) if recon != '-' else {}
    rows = []
    for page, k in sorted(keys.items()):
        for item in k['items']:
            pk = json.loads((RUN / 'evidence' / item / 'packet.json').read_text())
            row = dict(page=page, title=pk['page']['title'], item=item, study=pk['original']['flora_title'], runs={})
            for route in routes:
                p = RUN / 'drafts' / route / f'{item}.json'
                if p.exists():
                    row['runs'][route] = summary(json.loads(p.read_text()), pk)
            meta = RUN / 'drafts' / recon / f'{item}.meta.json'
            if meta.exists():
                rec = json.loads(meta.read_text()).get('reconciliation', [])
                name = {'draft_1': k['draft_1'], 'draft_2': k['draft_2']}
                row['reconciliation'] = [{**r, 'chosen_route': name.get(str(r.get('chosen', '')).strip(), r.get('chosen'))}
                                         for r in rec]
            rows.append(row)
    dump_json(out, rows)
    for r in rows:
        cells = ' | '.join(f"{rt}: {v['cls']}/{v['tier'] or v['strength']}" for rt, v in r['runs'].items())
        print(f"{r['title'][:28]:28} {r['study'][:34]:34} {cells}")


if __name__ == '__main__':
    if len(sys.argv) < 4:
        raise SystemExit(__doc__)
    main(sys.argv[1], sys.argv[2], sys.argv[3:])
