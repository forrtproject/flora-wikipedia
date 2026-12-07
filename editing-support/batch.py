#!/usr/bin/env python3
"""Drive one batch of the full coding run (brief v6.1): finish a batch's articles before starting the next.

Steps for batch N (each restartable; drafting itself is done by Opus sub-agents the orchestrating session starts):
  prepare N [--cached-only]
                evidence packets, free full texts and review checks, blinded drafting copies, Opus prompts
                (drafts/bN_opus/page_<id>.prompt.txt); --cached-only skips pages that still need OpenAlex
  fallback N PAGE...
                prompts for pages Opus's safeguards refused, in drafts/bN_neon/ (coded by Gemini 4 Neon)
  assign N      point the batch's cards at their drafts in route_assignment.json (Opus, else the fallback)
  status N      what is drafted and validated, and how many close calls were flagged
One Opus run per article (docs/one-vs-three-run-test.md: second runs and reconciliation changed no outcome).

Usage: batch.py STEP N
"""
import json
import subprocess
import sys

from common import ROOT, RUN, dump_json, load_json, load_packets
from evidence import slug
from make_prompt import page_prompt
from validate import check

MODEL = 'Claude Opus 5.5 (claude-opus-5-5) via Claude Code sub-agents, brief v6.1'
# Pages Opus's safeguards refuse (e.g. the [bio] flag on cancer-biology articles) are coded by Gemini 4 Neon instead.
FALLBACK = ('neon', 'Gemini 4 Neon (gemini-4-neon, thought level high) via Antigravity, brief v6.1')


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


def cached(packet):
    """True if the packet's source records and review search are already cached (no OpenAlex calls needed)."""
    o = packet['original_doi'].lower()
    return all((RUN / 'cache' / 'sources' / f'{slug(d)}.json').exists()
               for d in [o] + [q['doi_r_norm'] for q in packet['pairs']]) and \
        (RUN / 'cache' / 'secondary' / f'{slug(o)}.json').exists()


def prepare(n, cached_only=False):
    by_page = {}
    for p in load_packets():
        if p['language'] == 'en':
            by_page.setdefault(str(p['pageid']), []).append(p)
    sel = [s for s in pages(n) if str(s['pageid']) in by_page]  # pages whose only replication was filtered out have no cards
    if cached_only:  # e.g. while the OpenAlex daily budget is spent
        later = [s for s in sel if not all(map(cached, by_page[str(s['pageid'])]))]
        sel = [s for s in sel if s not in later]
        print(f'held back until their OpenAlex lookups are cached: {len(later)} pages:',
              ' '.join(str(s['pageid']) for s in later))
    cards = [p['packet_id'] for s in sel for p in by_page[str(s['pageid'])]]
    run('evidence.py', '--only', *cards)
    run('check_reviews.py', *cards)  # free full texts for the packets' own sources, then review checks
    run('evidence.py', '--only', *cards)  # fold the new texts and review checks into the packets
    failed = [c for c in cards if any('error' in l for l in load_json(RUN / 'evidence' / c / 'packet.json')['secondary_leads'])]
    if failed:  # never draft from a packet whose review search failed (e.g. a spent OpenAlex budget)
        raise SystemExit(f'review search failed for {len(failed)} cards, rerun later: {" ".join(failed)}')
    run('blind_packets.py', 'evidence_v6', *cards)
    out = RUN / 'drafts' / f'b{n}_opus'
    out.mkdir(parents=True, exist_ok=True)
    for s in sel:
        text, _ = page_prompt(s['pageid'], out, 'evidence_v6')
        (out / f"page_{s['pageid']}.prompt.txt").write_text(text)
    print(f'batch {n}: {len(sel)} pages, {len(cards)} cards; prompts in {out}')
    print('pages:', ' '.join(str(s['pageid']) for s in sel))


def fallback(n, page_ids):
    out = RUN / 'drafts' / f'b{n}_{FALLBACK[0]}'
    out.mkdir(parents=True, exist_ok=True)
    for p in page_ids:
        text, _ = page_prompt(p, out, 'evidence_v6')
        (out / f'page_{p}.prompt.txt').write_text(text)
    print(f'fallback prompts in {out} for pages:', ' '.join(page_ids))


def assign(n):
    path = RUN / 'route_assignment.json'
    a = load_json(path, {'default': None, 'cards': {}, 'models': {}})
    routes = {f'b{n}_opus': MODEL, f'b{n}_{FALLBACK[0]}': FALLBACK[1]}
    for cards in cards_on(s['pageid'] for s in pages(n)).values():
        for c in cards:
            for route in routes:
                if (RUN / 'drafts' / route / f'{c}.json').exists():
                    a['cards'][c] = route
                    a.setdefault('models', {})[route] = routes[route]
                    break
    a['second_run'] = None
    dump_json(path, a)
    status(n)


def status(n):
    by_page = cards_on(s['pageid'] for s in pages(n))
    done = bad = flagged = 0
    for cards in by_page.values():
        for c in cards:
            d = load_json(RUN / 'drafts' / f'b{n}_opus' / f'{c}.json') or \
                load_json(RUN / 'drafts' / f'b{n}_{FALLBACK[0]}' / f'{c}.json')
            if d:
                done += 1
                bad += bool(check(d, load_json(RUN / 'evidence' / c / 'packet.json'))[0])
                flagged += bool((d.get('close_call') or {}).get('flagged'))
    print(json.dumps(dict(pages=len(pages(n)), pages_with_packets=len(by_page), cards=sum(map(len, by_page.values())),
                          drafted=done, with_errors=bad, close_calls=flagged), indent=1))


if __name__ == '__main__':
    args = [a for a in sys.argv[1:] if a != '--cached-only']
    if args[:1] == ['fallback'] and len(args) > 2:
        fallback(int(args[1]), args[2:])
    elif len(args) != 2 or args[0] not in ('prepare', 'assign', 'status'):
        raise SystemExit(__doc__)
    elif args[0] == 'prepare':
        prepare(int(args[1]), '--cached-only' in sys.argv)
    else:
        globals()[args[0]](int(args[1]))
