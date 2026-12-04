#!/usr/bin/env python3
"""Drive one batch of the full coding run (brief v6.1): finish a batch's articles before starting the next.

Steps for batch N (each restartable; drafting itself is done by Opus sub-agents the orchestrating session starts):
  prepare N     evidence packets, free full texts and review checks, blinded drafting copies, Opus prompts
                (drafts/bN_opus/page_<id>.prompt.txt)
  assign N      point the batch's cards at their Opus drafts in route_assignment.json
  status N      what is drafted and validated, and how many close calls were flagged
One Opus run per article (docs/one-vs-three-run-test.md: second runs and reconciliation changed no outcome).

Usage: batch.py STEP N
"""
import json
import subprocess
import sys

from common import PACKETS, ROOT, RUN, dump_json, load_json
from make_prompt import page_prompt
from validate import check

MODEL = 'Claude Opus 5.5 (claude-opus-5-5) via Claude Code sub-agents, brief v6.1'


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


def assign(n):
    path = RUN / 'route_assignment.json'
    a = load_json(path, {'default': None, 'cards': {}, 'models': {}})
    for cards in cards_on(s['pageid'] for s in pages(n)).values():
        for c in cards:
            if (RUN / 'drafts' / f'b{n}_opus' / f'{c}.json').exists():
                a['cards'][c] = f'b{n}_opus'
    a.setdefault('models', {})[f'b{n}_opus'] = MODEL
    a['second_run'] = None
    dump_json(path, a)
    status(n)


def status(n):
    by_page = cards_on(s['pageid'] for s in pages(n))
    done = bad = flagged = 0
    for cards in by_page.values():
        for c in cards:
            d = load_json(RUN / 'drafts' / f'b{n}_opus' / f'{c}.json')
            if d:
                done += 1
                bad += bool(check(d, load_json(RUN / 'evidence' / c / 'packet.json'))[0])
                flagged += bool((d.get('close_call') or {}).get('flagged'))
    print(json.dumps(dict(pages=len(pages(n)), pages_with_packets=len(by_page), cards=sum(map(len, by_page.values())),
                          drafted=done, with_errors=bad, close_calls=flagged), indent=1))


if __name__ == '__main__':
    if len(sys.argv) != 3 or sys.argv[1] not in ('prepare', 'assign', 'status'):
        raise SystemExit(__doc__)
    globals()[sys.argv[1]](int(sys.argv[2]))
