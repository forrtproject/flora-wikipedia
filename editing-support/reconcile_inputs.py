#!/usr/bin/env python3
"""Prepare blinded reconciliation inputs: two independent drafts per page, in random order.

For each page, copies both routes' item drafts (not their meta files, which name the model) to
drafts/OUT_ROUTE/inputs/page_<PAGE>/draft_1|draft_2/ and writes the reconciliation prompt
drafts/OUT_ROUTE/page_<PAGE>.reconcile.txt from reconcile_brief.md. Which route became Draft 1 is
recorded outside the drafts folder, in reconcile_keys/<OUT_ROUTE>.json, so the reconciler cannot see it.

Usage: reconcile_inputs.py ROUTE_A ROUTE_B OUT_ROUTE PAGEID ...
"""
import hashlib
import json
import shutil
import sys

from common import RUN, dump_json
from make_prompt import HERE, page_prompt


def main(route_a, route_b, out_route, pages):
    out = RUN / 'drafts' / out_route
    keys_path = RUN / 'reconcile_keys' / f'{out_route}.json'
    keys = json.loads(keys_path.read_text()) if keys_path.exists() else {}
    template = (HERE / 'reconcile_brief.md').read_text()
    for page in pages:
        _, items = page_prompt(page, out, 'evidence_v6')
        # Order is fixed per page (rerun-safe) but not predictable from the route names.
        flip = int(hashlib.sha256(f'{out_route}:{page}'.encode()).hexdigest(), 16) % 2
        order = [route_b, route_a] if flip else [route_a, route_b]
        lines = []
        for item in items:
            paths = []
            for n, route in enumerate(order, 1):
                src = RUN / 'drafts' / route / f'{item}.json'
                if not src.exists():
                    raise SystemExit(f'missing draft {src}')
                dst = out / 'inputs' / f'page_{page}' / f'draft_{n}' / f'{item}.json'
                dst.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(src, dst)
                paths.append(dst)
            lines.append(f'  - item `{item}`: Draft 1 `{paths[0]}`; Draft 2 `{paths[1]}`')
        prompt_path = RUN / 'drafts' / route_a / f'page_{page}.prompt.txt'
        text = template.format(prompt_path=prompt_path, draft_list='\n'.join(lines), out_dir=out,
                               out_dir_rel=out.relative_to(HERE), route=out_route)
        (out / f'page_{page}.reconcile.txt').write_text(text + f'\nPage ID {page}. Write {len(items)} item file(s).\n')
        keys[str(page)] = {'draft_1': order[0], 'draft_2': order[1], 'items': items}
    dump_json(keys_path, keys)
    print(f'{len(pages)} page(s) prepared in {out}')


if __name__ == '__main__':
    if len(sys.argv) < 5:
        raise SystemExit(__doc__)
    main(sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4:])
