#!/usr/bin/env python3
"""Drive one batch of the full coding run (brief v6.1): finish a batch's articles before starting the next.

Steps for batch N (each restartable; drafting itself is done by agents the orchestrating session starts):
  prepare N     evidence packets, free full texts and review checks, blinded drafting copies, Opus prompts
                (drafts/bN_opus/page_<id>.prompt.txt)
  escalate N    after the Opus drafts: pages where Opus requested a second look (list and bibliography pages
                excepted) get Sol prompts (drafts/bN_sol/)
  reconcile N   after the Sol drafts: blinded reconciliation inputs for Neon (drafts/bN_recon/)
  assign N      point the batch's cards at the reconciled draft where there is one, else the Opus draft
  status N      what is drafted, validated, escalated and reconciled

Usage: batch.py STEP N
"""
import json
import subprocess
import sys

from common import PACKETS, ROOT, RUN, dump_json, load_json
from make_prompt import page_prompt
from validate import check

MODELS = {'opus': 'Claude Opus 5.5 (claude-opus-5-5) via Claude Code sub-agents, brief v6.1',
          'recon': 'Claude Opus 5.5 and gpt-6.2-sol coded independently; Gemini 4 Neon reconciled (brief v6.1)'}


def pages(n):
    return [s for s in load_json(RUN / 'selection.json')['pages'] if s['batch'] == n]


def cards_on(pageids):
    pageids = {str(p) for p in pageids}
    out = {}
    for d in sorted((RUN / 'evidence').iterdir()):
        pk = load_json(d / 'packet.json')
        if pk and str(pk['page']['pageid']) in pageids:
            out.setdefault(str(pk['page']['pageid']), []).append(d.name)
    return out


def run(*cmd):
    print('$', ' '.join(map(str, cmd)), flush=True)
    subprocess.run([sys.executable, *map(str, cmd)], cwd=ROOT, check=True)


def prepare(n):
    sel = pages(n)
    packets = {p['packet_id']: p for p in json.loads(PACKETS.read_text())}
    by_page = {}
    for p in packets.values():
        if p['language'] == 'en':
            by_page.setdefault(str(p['pageid']), []).append(p['packet_id'])
    cards = [c for s in sel for c in by_page[str(s['pageid'])]]
    run('evidence.py', '--only', *cards)
    run('check_reviews.py', *cards)  # free full texts for the packets' own sources, then review checks
    run('evidence.py', '--only', *cards)  # fold the new texts and review checks into the packets
    run('blind_packets.py', 'evidence_v6', *cards)
    out = RUN / 'drafts' / f'b{n}_opus'
    out.mkdir(parents=True, exist_ok=True)
    for s in sel:
        text, _ = page_prompt(s['pageid'], out, 'evidence_v6')
        (out / f"page_{s['pageid']}.prompt.txt").write_text(text)
    print(f'batch {n}: {len(sel)} pages, {len(cards)} cards; prompts in {out}')
    print('pages:', ' '.join(str(s['pageid']) for s in sel))


def drafts(route, cards):
    return {c: load_json(RUN / 'drafts' / route / f'{c}.json') for c in cards}


def escalate(n):
    by_page = cards_on(s['pageid'] for s in pages(n))
    todo, skipped = [], []
    for pid, cards in by_page.items():
        ds = drafts(f'b{n}_opus', cards)
        if not all(ds.values()):
            continue
        if any((d.get('second_look') or {}).get('requested') for d in ds.values()):
            (skipped if all(d['article_scope'] == 'list_or_bibliography' for d in ds.values()) else todo).append(pid)
    out = RUN / 'drafts' / f'b{n}_sol'
    out.mkdir(parents=True, exist_ok=True)
    for pid in todo:
        text, _ = page_prompt(pid, out, 'evidence_v6')
        (out / f'page_{pid}.prompt.txt').write_text(text)
    dump_json(RUN / 'drafts' / f'b{n}_sol' / 'escalated.json', dict(pages=todo, list_pages_not_escalated=skipped))
    print(f'batch {n}: {len(todo)} page(s) escalated, {len(skipped)} list page(s) not escalated')
    print('pages:', ' '.join(todo))


def reconcile(n):
    todo = load_json(RUN / 'drafts' / f'b{n}_sol' / 'escalated.json', {'pages': []})['pages']
    if todo:
        run('reconcile_inputs.py', f'b{n}_opus', f'b{n}_sol', f'b{n}_recon', *todo)


def assign(n):
    path = RUN / 'route_assignment.json'
    a = load_json(path, {'default': None, 'cards': {}, 'models': {}})
    for pid, cards in cards_on(s['pageid'] for s in pages(n)).items():
        recon = all((RUN / 'drafts' / f'b{n}_recon' / f'{c}.json').exists() for c in cards)
        for c in cards:
            route = f'b{n}_recon' if recon else f'b{n}_opus'
            if (RUN / 'drafts' / route / f'{c}.json').exists():
                a['cards'][c] = route
    a.setdefault('models', {}).update({f'b{n}_opus': MODELS['opus'], f'b{n}_recon': MODELS['recon']})
    a['second_run'] = None
    dump_json(path, a)
    status(n)


def status(n):
    by_page = cards_on(s['pageid'] for s in pages(n))
    esc = load_json(RUN / 'drafts' / f'b{n}_sol' / 'escalated.json', {'pages': []})['pages']
    rows = {'pages': len(pages(n)), 'pages_with_packets': len(by_page), 'cards': sum(map(len, by_page.values()))}
    for step in ('opus', 'sol', 'recon'):
        done = bad = 0
        for pid, cards in by_page.items():
            for c in cards:
                d = load_json(RUN / 'drafts' / f'b{n}_{step}' / f'{c}.json')
                if d:
                    done += 1
                    bad += bool(check(d, load_json(RUN / 'evidence' / c / 'packet.json'))[0])
        rows[step] = dict(drafted=done, with_errors=bad)
    rows['escalated_pages'] = len(esc)
    print(json.dumps(rows, indent=1))


if __name__ == '__main__':
    if len(sys.argv) != 3 or sys.argv[1] not in ('prepare', 'escalate', 'reconcile', 'assign', 'status'):
        raise SystemExit(__doc__)
    globals()[sys.argv[1]](int(sys.argv[2]))
