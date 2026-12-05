#!/usr/bin/env python3
"""Store a source's supplementary information as text for drafting agents and the validator.

Usage: add_supplement.py DOI FILE [URL]
FILE is a PDF or an already extracted .txt. The text goes to RUN/cache/supplement/<doi slug>.txt;
evidence.py lists it in the packet and validate.py accepts quotes from it. Rebuild the affected
packets afterwards (evidence.py --only CARD..., then blind_packets.py).
"""
import re
import subprocess
import sys
import unicodedata
from pathlib import Path

from common import RUN
from evidence import slug


def clean(text):
    # pdftotext output of some supplements wraps every word in bidi controls (U+202D/U+202C) and private-use glyphs
    text = ''.join(ch for ch in text if unicodedata.category(ch) not in ('Cf', 'Co'))
    return re.sub(r'[ \t]+\n', '\n', text)


def main():
    doi, src = sys.argv[1].lower(), Path(sys.argv[2])
    url = sys.argv[3] if len(sys.argv) > 3 else ''
    text = src.read_text(errors='replace') if src.suffix == '.txt' else \
        subprocess.run(['pdftotext', '-layout', str(src), '-'], capture_output=True, text=True, check=True).stdout
    text = clean(text)
    if len(text) < 3000:
        raise SystemExit(f'only {len(text)} characters: scanned or empty?')
    out = RUN / 'cache' / 'supplement' / f'{slug(doi)}.txt'
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(f'[Supplementary information for doi:{doi}{" from " + url if url else ""}]\n\n' + text)
    print(out, len(text))


if __name__ == '__main__':
    main()
