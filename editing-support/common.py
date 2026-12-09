"""Shared paths and helpers for the English edit-suggestion prototype.

The prototype reads the frozen full English audit and its claim-review packets.
It never writes to those namespaces, to Wikipedia, or to Wikidata.
"""
import csv
import functools
import hashlib
import json
import os
import pathlib
import re
import time
import urllib.parse
import urllib.request

ROOT = pathlib.Path(__file__).resolve().parent  # editing-support/
SEARCH = ROOT.parent / 'search'
# A data refresh is a new audit run, packet set and prototype run directory; these variables select one.
AUDIT = pathlib.Path(os.environ.get('FLORA_AUDIT', SEARCH / 'runs/english-full-20261204/en'))
WIKITEXT = AUDIT / 'cache/wikitext/en'
PACKETS = pathlib.Path(os.environ.get('FLORA_PACKETS', SEARCH / 'runs/editathon-review-20261204/packets.json'))
RUN = pathlib.Path(os.environ.get('FLORA_RUN', ROOT / 'runs/edit-prototype-en-20261204'))
# Retraction Watch lookup written by the search retraction audit (search/R/11_retractions.R); absent for older runs.
RETRACTIONS = pathlib.Path(os.environ.get('FLORA_RETRACTIONS',
                                          SEARCH / 'runs/english-retractions-20261209/en/output/retraction_index.csv'))
UA = 'FLoRA-Wikipedia-Edit-Prototype/0.1 (private research prototype; https://github.com/forrtproject/flora-wikipedia)'

LIST_SECTIONS = {'further reading', 'references', 'selected publications', 'bibliography',
                 'publications', 'sources', 'articles', 'external links', 'works', 'selected works',
                 'notes', 'literature', 'selected bibliography', 'books', 'papers'}
HEALTH_TERMS = re.compile(r'disorder|disease|therap|clinical|medic|psychiatr|depress|anxiety|autis|drug|'
                          r'symptom|patient|treatment|cancer|diet|obesity|health|placebo|vaccin|surgery|'
                          r'pharma|syndrome|schizo|dementia|alzheimer|nutrition|mental illness', re.I)


def sha(text, n=20):
    return hashlib.sha256(text.encode()).hexdigest()[:n]


def load_json(path, default=None):
    path = pathlib.Path(path)
    return json.loads(path.read_text()) if path.exists() else default


BOYCE = '10.1098/rsos.231240'  # Boyce, Mathur & Frank 2023: 176 pooled student replications
OSC = '10.1126/science.aac4716'  # Open Science Collaboration 2015, Reproducibility Project: Psychology
BOYCE_POWER = RUN / 'cache' / 'boyce_osf' / 'power.json'  # written by boyce_power.py


def load_packets():
    """The claim-review packets, with Boyce et al. 2023 kept only as a replication of originals for which a
    pooled student replication had at least 80% power to detect the original effect (boyce_power.py).
    A packet left without replications is dropped. Without power.json (e.g. older runs) nothing is filtered."""
    packets = json.loads(PACKETS.read_text())
    power = load_json(BOYCE_POWER)
    if power is None:
        return packets
    out = []
    for p in packets:
        if not any(r['credible'] for r in power.get(p['original_doi'].lower(), [])):
            p = dict(p, pairs=[q for q in p['pairs'] if q['doi_r_norm'].lower() != BOYCE])
        if p['pairs']:
            out.append(p)
    return out


def dump_json(path, obj):
    path = pathlib.Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + '.tmp')
    tmp.write_text(json.dumps(obj, ensure_ascii=False, indent=2) + '\n')
    tmp.rename(path)


def wikitext(pageid):
    return (WIKITEXT / f'{pageid}.txt').read_text(encoding='utf-8')


def wikitext_meta(pageid):
    return json.loads((WIKITEXT / f'{pageid}.txt.json').read_text())


def categories(text):
    return re.findall(r'\[\[\s*Category\s*:\s*([^\]|]+)', text, re.I)


def is_biography(text):
    cats = ' '.join(categories(text)).lower()
    return bool(re.search(r'\b(\d{3,4}s? births|living people|\d{4} deaths)\b', cats)) or \
        bool(re.search(r'\{\{\s*infobox (scientist|person|academic|philosopher|economist)', text, re.I))


def is_living(text):
    return any(c.strip().lower() == 'living people' for c in categories(text))


class Throttle:
    """Serial pacing for free services (default one request per second)."""

    def __init__(self, interval=1.0):
        self.interval, self.last = interval, 0.0

    def wait(self):
        delta = time.monotonic() - self.last
        if delta < self.interval:
            time.sleep(self.interval - delta)
        self.last = time.monotonic()


_THROTTLES = {}


def http_get(url, params=None, host_interval=1.0, accept='application/json', retries=4,
             max_seconds=90, max_bytes=40_000_000):
    """GET with per-host pacing and polite retry on 429/5xx; returns bytes."""
    if params:
        url = url + ('&' if '?' in url else '?') + urllib.parse.urlencode(params)
    host = urllib.parse.urlparse(url).netloc
    throttle = _THROTTLES.setdefault(host, Throttle(host_interval))
    for attempt in range(retries):
        throttle.wait()
        headers = {'User-Agent': UA, 'Accept': accept}
        if host == 'api.openalex.org' and os.environ.get('OPENALEX_API_KEY'):  # own free budget; header keeps it out of logs
            headers['Authorization'] = 'Bearer ' + os.environ['OPENALEX_API_KEY']
        req = urllib.request.Request(url, headers=headers)
        try:
            deadline = time.monotonic() + max_seconds
            with urllib.request.urlopen(req, timeout=30) as r:
                chunks, size = [], 0
                while True:
                    chunk = r.read(65536)
                    if not chunk:
                        return b''.join(chunks)
                    chunks.append(chunk)
                    size += len(chunk)
                    if time.monotonic() > deadline or size > max_bytes:
                        raise TimeoutError(f'download exceeded {max_seconds}s or {max_bytes} bytes')
        except urllib.error.HTTPError as e:
            wait = float(e.headers.get('Retry-After') or 2 ** (attempt + 1))
            if e.code in (429, 500, 502, 503, 504) and attempt < retries - 1 and wait <= 120:
                time.sleep(wait)  # a longer wait (e.g. a spent daily budget) fails now instead of stalling the run
                continue
            raise
        except TimeoutError:
            raise
        except urllib.error.URLError:
            if attempt < retries - 1:
                time.sleep(2 ** (attempt + 1))
                continue
            raise


@functools.lru_cache(maxsize=None)
def retraction_index():
    """Retracted DOIs (Retraction Watch via Crossref) -> record; empty when the lookup file is absent."""
    if not RETRACTIONS.exists():
        return {}
    with RETRACTIONS.open(newline='', encoding='utf-8') as f:
        return {r['doi'].lower(): r for r in csv.DictReader(f)}


DOI_IN_TEXT = re.compile(r'10\.\d{4,9}/[^\s|}\]<>"\'\\]+')
RETRACTED_TEMPLATE = re.compile(r'\{\{\s*(retracted|retraction)\b', re.I)


def norm_doi(d):
    return urllib.parse.unquote(d).lower().rstrip('.,;:)]}\'"')


def _iso(mdy):
    """Retraction Watch's '3/14/2019 0:00' as '2019-03-14'."""
    m = re.match(r'(\d{1,2})/(\d{1,2})/(\d{4})', mdy or '')
    return f'{m[3]}-{int(m[1]):02d}-{int(m[2]):02d}' if m else (mdy or '')


def retractions_on_page(text, flora_dois=()):
    """Retracted papers cited in a page's wikitext (and FLoRA DOIs of its cards), with whether the page marks each.

    `marked_on_citation`: a {{Retracted}}-family template follows the DOI in the same reference or list line, or the
    notice DOI occurs on the page. This is a screening signal; it does not show whether the text still relies on it."""
    index = retraction_index()
    if not index:
        return []
    flora = {d.lower() for d in flora_dois}
    cited = {}
    for m in DOI_IN_TEXT.finditer(text):
        cited.setdefault(norm_doi(m.group()), []).append(m.start())
    out = []
    for doi in sorted(set(cited) | flora, key=lambda d: (d not in flora, d)):
        r = index.get(doi)
        if not r:
            continue
        notices = [n for n in (r.get('notice_dois') or '').split('; ') if n]
        windows = []
        for pos in cited.get(doi, []):
            end = min([i for i in (text.find('</ref>', pos), text.find('\n', pos)) if i >= 0] or [len(text)])
            windows.append(text[pos:end])
        out.append(dict(
            doi=doi, title=r.get('title_o') or '', authors=r.get('author_o') or '', journal=r.get('journal_o') or '',
            year=r.get('year_o') or '', retraction_date=_iso(r.get('retraction_date')),
            notice_dois=notices, reasons=[x.lstrip('+') for x in (r.get('retraction_reason') or '').split(';') if x],
            reason_group=r.get('reason_group') or '', kind=r.get('kind') or '',
            role='flora' if doi in flora else 'other', cited_on_page=doi in cited,
            marked_on_citation=any(RETRACTED_TEMPLATE.search(w) for w in windows) or any(n in cited for n in notices)))
    return out


def retraction_record_text(r):
    """Plain text of a Retraction Watch record, used as the packet's source text for the paper and its notice."""
    return (f"Retraction Watch record: {r['title']} ({r['journal']}, {r['year']}), doi:{r['doi']}, retracted "
            f"{r['retraction_date']}; retraction notice: {', '.join('doi:' + n for n in r['notice_dois']) or 'no DOI'}; "
            f"reasons: {'; '.join(r['reasons'])}.")
