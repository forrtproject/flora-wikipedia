#!/usr/bin/env python3
"""Copy the built site to a staging directory for the shared review deployment.

Rewrites "private" wording to "shared for review" and checks that no draft
wording or local archive is included. Fails if any expected text has moved,
so the staged copy never silently keeps the private wording.

    python3 editing-support/stage_public.py ../flora-wikipedia-edit-prototype-20261006 STAGING_DIR [--wip]

--wip adds an inline Alpha version badge next to the page title (used for the FORRT GitHub Pages copy).
"""
import argparse
import pathlib
import re
import shutil
import sys

HDR = ('private alpha version', 'alpha version')
REWRITES = {
    'index.html': [(' (private prototype).', '.'),
                   ('(private prototype)', '(alpha version)')],
    'guide.html': [HDR, ('These review cards are private research material', 'These review cards are shared for review,')],
    'about.html': [HDR, ('These cards are private research material,', 'These cards are shared for review,')],
}
WIP_BADGE = ' <span class="wip-pill" role="note">Alpha version</span>'


def main(src, dst, wip=False):
    src, dst = pathlib.Path(src).resolve(), pathlib.Path(dst).resolve()
    if dst.exists():
        shutil.rmtree(dst)
    shutil.copytree(src, dst)
    for name, subs in REWRITES.items():
        p = dst / name
        s = p.read_text()
        for old, new in subs:
            if old in s:
                s = s.replace(old, new)
            else:
                # Pandoc wraps HTML lines at ~72 columns; match across line breaks while still failing if absent.
                pat = r'\s+'.join(re.escape(tok) for tok in old.split())
                s, n = re.subn(pat, lambda _: new, s)
                if not n:
                    sys.exit(f'{name}: expected text not found: {old!r}')
        p.write_text(s)
    if wip:
        for p in [dst / 'index.html', dst / 'guide.html', dst / 'about.html']:
            s = p.read_text()
            if '<!--WIP_BADGE-->' not in s:
                sys.exit(f'{p.name}: expected <!--WIP_BADGE--> marker not found')
            p.write_text(s.replace('<!--WIP_BADGE-->', WIP_BADGE, 1))
        (dst / '.nojekyll').write_text('')
    leftovers = [str(p.relative_to(dst)) for p in dst.rglob('*') if p.suffix in ('.html', '.md', '.txt')
                 and 'private' in p.read_text().lower()]
    if leftovers:
        sys.exit(f'"private" still appears in: {leftovers}')
    if '"wording":' in (dst / 'data' / 'suggestions.json').read_text() or list(dst.rglob('drafts-all-routes.zip')):
        sys.exit('draft wording found in the staged copy')
    print(dst)


if __name__ == '__main__':
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('src')
    ap.add_argument('dst')
    ap.add_argument('--wip', action='store_true')
    a = ap.parse_args()
    main(a.src, a.dst, a.wip)
