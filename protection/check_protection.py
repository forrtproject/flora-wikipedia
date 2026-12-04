#!/usr/bin/env python3
"""Check the current page protection of Wikipedia articles and write it to a CSV.

New accounts at an edit-a-thon cannot edit protected articles directly; they have to
request changes on the talk page. This tool reports, for each article, whether that is
the case. It only reads from the MediaWiki API and edits nothing.

Input: the review-card list (editing-support/supabase/pages.sql, the default), a CSV
with a `page_id` and/or `title` column (page ID wins), or a .txt file with one title
per line (# starts a comment).

    python3 protection/check_protection.py
    python3 protection/check_protection.py titles.txt --lang es -o /tmp/protection-es.csv

See protection/README.md for how to read the output.
"""

import argparse
import csv
import json
import pathlib
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone

ROOT = pathlib.Path(__file__).resolve().parent  # protection/
DEFAULT_INPUT = ROOT.parent / 'editing-support/supabase/pages.sql'
DEFAULT_OUTPUT = ROOT / 'output/protection-cards-en.csv'
USER_AGENT = ('FLoRA-Wikipedia-Protection-Checker/0.2 '
              '(research tool; https://github.com/forrtproject/flora-wikipedia)')
BATCH_SIZE = 50  # MediaWiki limit for titles/pageids per request without bot rights
PAUSE_BETWEEN_BATCHES = 1.0  # seconds
MAX_ATTEMPTS = 5

# Lowest to highest. Unknown levels sort as strictest so they are never hidden.
LEVEL_RANK = {'autoconfirmed': 1, 'extendedconfirmed': 2, 'templateeditor': 3, 'sysop': 4}
WHO_CAN_EDIT = {
    '': 'Anyone',
    'autoconfirmed': 'Autoconfirmed accounts (4 days + 10 edits on en.wikipedia)',
    'extendedconfirmed': 'Extended-confirmed accounts (30 days + 500 edits)',
    'templateeditor': 'Template editors and administrators',
    'sysop': 'Administrators only',
}

FIELDNAMES = [
    'page_id', 'title', 'check_status',
    'edit_level', 'edit_expiry', 'move_level', 'move_expiry',
    'pending_changes_level', 'pending_changes_expiry',
    'who_can_edit', 'new_accounts_can_edit', 'note', 'checked_at',
]


# --- Input -----------------------------------------------------------------------


def read_entries(path):
    """Return a list of {'input_page_id', 'input_title'} dicts, in file order."""
    path = pathlib.Path(path)
    if not path.exists():
        raise FileNotFoundError(f'{path} not found.')
    suffix = path.suffix.lower()

    if suffix == '.sql':  # pages.sql: insert into pages (page_id, title) values ('1', 'T'), ...
        rows = re.findall(r"\(\s*'(\d+)'\s*,\s*'((?:[^']|'')*)'\s*\)", path.read_text(encoding='utf-8'))
        return [{'input_page_id': pid, 'input_title': title.replace("''", "'")} for pid, title in rows]

    if suffix == '.txt':
        with path.open(encoding='utf-8') as f:
            return [{'input_page_id': '', 'input_title': line.strip()}
                    for line in f if line.strip() and not line.lstrip().startswith('#')]

    with path.open(encoding='utf-8-sig', newline='') as f:
        reader = csv.DictReader(f)
        columns = set(reader.fieldnames or [])
        if not columns & {'page_id', 'title'}:
            raise ValueError(f"{path} needs a 'page_id' or 'title' column; found {sorted(columns)}.")
        entries = []
        for row in reader:
            page_id = (row.get('page_id') or '').strip()
            title = (row.get('title') or '').strip()
            if page_id and not page_id.isdigit():
                raise ValueError(f'Invalid page_id {page_id!r} in {path}.')
            if page_id or title:
                entries.append({'input_page_id': page_id, 'input_title': title})
        return entries


# --- API access ------------------------------------------------------------------


class RetryableError(Exception):
    pass


def make_fetch(lang, urlopen=urllib.request.urlopen):
    """Return fetch(params) -> parsed JSON, with polite retries.

    Retries HTTP 429/5xx, network errors and the API's maxlag/ratelimited errors,
    honouring Retry-After. This is the only function that touches the network.
    """
    api_url = f'https://{lang}.wikipedia.org/w/api.php'

    def fetch(params):
        params = {'action': 'query', 'format': 'json', 'formatversion': 2, 'maxlag': 5, **params}
        url = api_url + '?' + urllib.parse.urlencode(params)
        request = urllib.request.Request(url, headers={'User-Agent': USER_AGENT})
        for attempt in range(1, MAX_ATTEMPTS + 1):
            retry_after = 2 ** attempt
            try:
                try:
                    with urlopen(request, timeout=30) as response:
                        retry_after = float(response.headers.get('Retry-After') or retry_after)
                        data = json.load(response)
                except urllib.error.HTTPError as exc:
                    if exc.code in (429, 500, 502, 503, 504):
                        retry_after = float(exc.headers.get('Retry-After') or retry_after)
                        raise RetryableError(f'HTTP {exc.code}') from exc
                    raise
                error = data.get('error')
                if error:
                    if error.get('code') in ('maxlag', 'ratelimited'):
                        raise RetryableError(f"API {error['code']}")
                    raise RuntimeError(f"API error {error.get('code')}: {error.get('info')}")
                return data
            except (RetryableError, urllib.error.URLError, TimeoutError) as exc:
                if isinstance(exc, urllib.error.HTTPError):  # non-retryable HTTP status
                    raise
                if attempt == MAX_ATTEMPTS:
                    raise RuntimeError(f'Gave up after {MAX_ATTEMPTS} attempts: {exc}') from exc
                print(f'  {exc}; retrying in {retry_after:.0f}s...', file=sys.stderr)
                time.sleep(retry_after)

    return fetch


# --- Interpreting the response ---------------------------------------------------


def protection_columns(page):
    """Turn a page's protection data into flat columns (strictest entry per action)."""
    strictest = {}
    for p in page.get('protection', []):
        action, level = p.get('type'), p.get('level', '')
        current = strictest.get(action)
        if current is None or LEVEL_RANK.get(level, 99) > LEVEL_RANK.get(current['level'], 99):
            strictest[action] = p

    edit = strictest.get('edit', {})
    move = strictest.get('move', {})
    edit_level = edit.get('level', '')
    notes = [f"edit protection cascades from {edit['source']}"] if edit.get('source') else []

    # Pending changes (FlaggedRevs). Absent on wikis without the extension (e.g. es).
    # en: 'flagged' appears only on pages with pending-changes protection, which sets
    # protection_level. de and others: every reviewed page has 'flagged', because the
    # wiki holds edits by new accounts for review by default.
    flagged = page.get('flagged')
    pending_level = (flagged or {}).get('protection_level', '')
    if flagged is not None and not pending_level:
        notes.append('wiki reviews edits by new accounts on this page (flagged revisions)')

    if edit_level:
        new_accounts = 'no'
    elif flagged is not None:
        new_accounts = 'yes, held for review'
    else:
        new_accounts = 'yes'

    return {
        'edit_level': edit_level,
        'edit_expiry': edit.get('expiry', ''),
        'move_level': move.get('level', ''),
        'move_expiry': move.get('expiry', ''),
        'pending_changes_level': pending_level,
        'pending_changes_expiry': (flagged or {}).get('protection_expiry', ''),
        'who_can_edit': WHO_CAN_EDIT.get(edit_level, edit_level),
        'new_accounts_can_edit': new_accounts,
        'note': '; '.join(notes),
    }


def page_result(page):
    """Columns for one page object from the API (formatversion=2)."""
    base = {'page_id': str(page.get('pageid', '')), 'title': page.get('title', '')}
    if page.get('invalid'):
        return {**base, 'check_status': 'invalid', 'note': page.get('invalidreason', '')}
    if page.get('missing'):
        return {**base, 'check_status': 'missing'}
    result = {**base, 'check_status': 'ok', **protection_columns(page)}
    if page.get('redirect'):
        result['check_status'] = 'redirect'
        result['note'] = "page ID is a redirect; protection shown is the redirect's own"
    return result


def batches(items):
    unique = list(dict.fromkeys(items))  # drop duplicates, keep order
    for start in range(0, len(unique), BATCH_SIZE):
        if start:
            time.sleep(PAUSE_BETWEEN_BATCHES)
        yield unique[start:start + BATCH_SIZE]


def check_page_ids(page_ids, fetch):
    """Return {page_id: result columns}."""
    results = {}
    for batch in batches(page_ids):
        data = fetch({'prop': 'info|flagged', 'inprop': 'protection', 'pageids': '|'.join(batch)})
        for page in data['query']['pages']:
            results[str(page['pageid'])] = page_result(page)
    return results


def check_titles(titles, fetch):
    """Return {input title: result columns}, following normalisation and redirects."""
    results = {}
    for batch in batches(titles):
        data = fetch({'prop': 'info|flagged', 'inprop': 'protection', 'redirects': 1,
                      'titles': '|'.join(batch)})
        query = data['query']
        normalized = {n['from']: n['to'] for n in query.get('normalized', [])}
        redirects = {r['from']: r['to'] for r in query.get('redirects', [])}
        pages = {p['title']: p for p in query.get('pages', [])}

        for title in batch:
            final, hops = normalized.get(title, title), []
            while final in redirects and len(hops) < 10:
                hops.append(final)
                final = redirects[final]
            page = pages.get(final)
            if page is None:
                results[title] = {'check_status': 'unresolved',
                                  'note': 'not returned by the API (interwiki?)'}
                continue
            result = page_result(page)
            if hops:
                result['note'] = '; '.join(filter(None, [f'redirected from {hops[0]}', result.get('note')]))
            results[title] = result
    return results


def check(entries, fetch):
    """Return one output row per entry, in input order (duplicates included)."""
    checked_at = datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
    page_ids = [e['input_page_id'] for e in entries if e['input_page_id']]
    titles = [e['input_title'] for e in entries if not e['input_page_id']]

    by_id, by_title, failures = {}, {}, {}
    for kind, keys, checker, store in (('page IDs', page_ids, check_page_ids, by_id),
                                       ('titles', titles, check_titles, by_title)):
        if not keys:
            continue
        print(f'Checking {len(set(keys))} {kind}...')
        try:
            store.update(checker(keys, fetch))
        except Exception as exc:  # keep what we have and report the rest as errors
            print(f'  Error while checking {kind}: {exc}', file=sys.stderr)
            failures[kind] = str(exc)

    rows = []
    for e in entries:
        if e['input_page_id']:
            result = by_id.get(e['input_page_id']) or error_row(failures.get('page IDs'))
        else:
            result = by_title.get(e['input_title']) or error_row(failures.get('titles'))
        row = dict.fromkeys(FIELDNAMES, '')
        row.update(result)
        # Missing pages and failed requests have no ID or title from the API: show the input.
        row['page_id'] = row['page_id'] or e['input_page_id']
        row['title'] = row['title'] or e['input_title']
        # Keep the input title when it differs (renamed article, normalisation, redirect).
        given = e['input_title']
        if given and given != row['title'] and f'redirected from {given}' not in row['note']:
            row['note'] = '; '.join(filter(None, [f'input title: {given}', row['note']]))
        row['checked_at'] = checked_at
        rows.append(row)
    return rows


def error_row(message):
    return {'check_status': 'error', 'note': message or 'no result returned'}


# --- Output ----------------------------------------------------------------------


def write_csv(rows, path):
    path = pathlib.Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open('w', newline='', encoding='utf-8-sig') as f:  # -sig: opens cleanly in Excel
        writer = csv.DictWriter(f, fieldnames=FIELDNAMES)
        writer.writeheader()
        writer.writerows(rows)


def summarize(rows):
    counts = {}
    for row in rows:
        if row['check_status'] not in ('ok', 'redirect'):
            key = row['check_status']
        elif row['edit_level']:
            key = 'protected (edit)'
        elif row['pending_changes_level']:
            key = 'pending changes'
        else:
            key = 'not edit-protected'
        counts[key] = counts.get(key, 0) + 1
    return counts


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    parser.add_argument('input', nargs='?', default=DEFAULT_INPUT,
                        help='pages.sql, a CSV with page_id and/or title columns, or a .txt of titles '
                             '(default: the review-card list)')
    parser.add_argument('--lang', default='en', help='Wikipedia language code (default: en)')
    parser.add_argument('-o', '--output', default=DEFAULT_OUTPUT,
                        help=f'output CSV (default: {DEFAULT_OUTPUT.relative_to(ROOT.parent)})')
    args = parser.parse_args(argv)

    entries = read_entries(args.input)
    if not entries:
        print(f'No articles found in {args.input}.')
        return 1

    print(f'{len(entries)} input row(s), {args.lang}.wikipedia.org')
    rows = check(entries, make_fetch(args.lang))
    write_csv(rows, args.output)

    print('\nArticles by result:')
    for status, n in sorted(summarize(rows).items()):
        print(f'  {status}: {n}')
    print(f'CSV saved to {pathlib.Path(args.output).resolve()}')
    return 1 if any(row['check_status'] == 'error' for row in rows) else 0


if __name__ == '__main__':
    sys.exit(main())
