#!/usr/bin/env python3
"""Offline tests for check_protection.py: the API is replaced by canned responses."""
import io
import json
import pathlib
import sys
import tempfile
import unittest
import urllib.error

ROOT = pathlib.Path(__file__).resolve().parent.parent  # protection/
sys.path.insert(0, str(ROOT))

import check_protection as cp  # noqa: E402

cp.PAUSE_BETWEEN_BATCHES = 0


def fake_fetch(responses):
    """Return a fetch() that answers from `responses` in order and records params."""
    calls = []

    def fetch(params):
        calls.append(params)
        return responses[len(calls) - 1]

    fetch.calls = calls
    return fetch


def entry(page_id='', title=''):
    return {'input_page_id': page_id, 'input_title': title}


class Check(unittest.TestCase):
    def test_page_ids_protected_unprotected_missing(self):
        fetch = fake_fetch([{'query': {'pages': [
            {'pageid': 1, 'title': 'Semi', 'protection': [
                {'type': 'edit', 'level': 'autoconfirmed', 'expiry': 'infinity'},
                {'type': 'move', 'level': 'sysop', 'expiry': 'infinity'}]},
            {'pageid': 2, 'title': 'Open', 'protection': []},
            {'pageid': 3, 'missing': True},
        ]}}])
        rows = cp.check([entry('2'), entry('1'), entry('3', 'Gone')], fetch)

        self.assertEqual([r['check_status'] for r in rows], ['ok', 'ok', 'missing'])
        open_, semi, missing = rows
        self.assertEqual((open_['new_accounts_can_edit'], open_['who_can_edit']), ('yes', 'Anyone'))
        self.assertEqual((semi['edit_level'], semi['move_level']), ('autoconfirmed', 'sysop'))
        self.assertEqual(semi['new_accounts_can_edit'], 'no')
        self.assertEqual((missing['page_id'], missing['title'], missing['note']), ('3', 'Gone', ''))
        self.assertEqual(fetch.calls[0]['pageids'], '2|1|3')
        self.assertEqual(list(rows[0]), cp.FIELDNAMES)

    def test_titles_follow_normalisation_and_redirects(self):
        fetch = fake_fetch([{'query': {
            'normalized': [{'from': 'stroop effect', 'to': 'Stroop effect'}],
            'redirects': [{'from': 'Stroop effect', 'to': 'Stroop test'}],
            'pages': [{'pageid': 9, 'title': 'Stroop test', 'protection': [
                {'type': 'edit', 'level': 'extendedconfirmed', 'expiry': '2027-01-01T00:00:00Z'}]}],
        }}])
        [row] = cp.check([entry(title='stroop effect')], fetch)
        self.assertEqual((row['title'], row['page_id']), ('Stroop test', '9'))
        self.assertEqual(row['edit_level'], 'extendedconfirmed')
        self.assertEqual(row['note'], 'input title: stroop effect; redirected from Stroop effect')
        self.assertEqual(fetch.calls[0]['redirects'], 1)

    def test_renamed_article_keeps_input_title_in_note(self):
        fetch = fake_fetch([{'query': {'pages': [
            {'pageid': 4, 'title': 'New name', 'protection': []},
            {'pageid': 5, 'title': 'Same', 'protection': []}]}}])
        renamed, same = cp.check([entry('4', 'Old name'), entry('5', 'Same')], fetch)
        self.assertEqual((renamed['title'], renamed['note']), ('New name', 'input title: Old name'))
        self.assertEqual(same['note'], '')

    def test_invalid_title_is_not_reported_as_unprotected(self):
        fetch = fake_fetch([{'query': {'pages': [
            {'title': 'Bad<title>', 'invalid': True, 'invalidreason': 'contains <'}]}}])
        [row] = cp.check([entry(title='Bad<title>')], fetch)
        self.assertEqual(row['check_status'], 'invalid')
        self.assertEqual(row['new_accounts_can_edit'], '')

    def test_duplicates_keep_one_row_each_and_one_query(self):
        fetch = fake_fetch([{'query': {'pages': [{'pageid': 5, 'title': 'X', 'protection': []}]}}])
        rows = cp.check([entry('5'), entry('5')], fetch)
        self.assertEqual(len(rows), 2)
        self.assertEqual(fetch.calls[0]['pageids'], '5')

    def test_batches_of_50(self):
        ids = [str(i) for i in range(1, 121)]
        fetch = fake_fetch([{'query': {'pages': [{'pageid': int(i), 'title': i} for i in chunk]}}
                            for chunk in (ids[:50], ids[50:100], ids[100:])])
        rows = cp.check([entry(i) for i in ids], fetch)
        self.assertEqual(len(fetch.calls), 3)
        self.assertTrue(all(r['check_status'] == 'ok' for r in rows))

    def test_failure_marks_rows_as_error_but_keeps_others(self):
        def fetch(params):
            if 'pageids' in params:
                raise RuntimeError('boom')
            return {'query': {'pages': [{'pageid': 7, 'title': 'Fine', 'protection': []}]}}

        failed, fine = cp.check([entry('8', 'Any'), entry(title='Fine')], fetch)
        self.assertEqual((failed['page_id'], failed['title'], failed['check_status']), ('8', 'Any', 'error'))
        self.assertEqual(failed['note'], 'boom')
        self.assertEqual(fine['check_status'], 'ok')


class Protection(unittest.TestCase):
    def test_strictest_level_wins_and_cascade_is_noted(self):
        cols = cp.protection_columns({'protection': [
            {'type': 'edit', 'level': 'autoconfirmed', 'expiry': 'infinity'},
            {'type': 'edit', 'level': 'sysop', 'expiry': 'infinity', 'source': 'Main Page'}]})
        self.assertEqual(cols['edit_level'], 'sysop')
        self.assertIn('Main Page', cols['note'])

    def test_pending_changes_on_english_wikipedia(self):
        cols = cp.protection_columns({'protection': [], 'flagged': {
            'stable_revid': 10, 'level': 0, 'protection_level': 'autoconfirmed',
            'protection_expiry': 'infinity'}})
        self.assertEqual((cols['pending_changes_level'], cols['pending_changes_expiry']),
                         ('autoconfirmed', 'infinity'))
        self.assertEqual(cols['new_accounts_can_edit'], 'yes, held for review')
        self.assertEqual(cols['note'], '')

    def test_flagged_revisions_wiki_wide(self):
        page = {'protection': [], 'flagged': {'stable_revid': 5, 'level': 0}}
        cols = cp.protection_columns(page)
        self.assertEqual(cols['pending_changes_level'], '')
        self.assertEqual(cols['new_accounts_can_edit'], 'yes, held for review')
        self.assertIn('flagged revisions', cols['note'])
        page['protection'] = [{'type': 'edit', 'level': 'autoconfirmed', 'expiry': 'infinity'}]
        self.assertEqual(cp.protection_columns(page)['new_accounts_can_edit'], 'no')


class Fetch(unittest.TestCase):
    def setUp(self):
        self.sleep, cp.time.sleep = cp.time.sleep, lambda s: None

    def tearDown(self):
        cp.time.sleep = self.sleep

    @staticmethod
    def response(data, headers=None):
        body = io.BytesIO(json.dumps(data).encode())
        body.headers = headers or {}
        return body

    def test_retries_maxlag_and_http_503(self):
        answers = [
            self.response({'error': {'code': 'maxlag', 'info': 'lagged'}}, {'Retry-After': '1'}),
            urllib.error.HTTPError('u', 503, 'busy', {'Retry-After': '1'}, None),
            self.response({'query': {'pages': []}}),
        ]
        seen = []

        def urlopen(request, timeout):
            seen.append(request)
            answer = answers.pop(0)
            if isinstance(answer, Exception):
                raise answer
            return answer

        fetch = cp.make_fetch('en', urlopen=urlopen)
        self.assertEqual(fetch({'titles': 'X'}), {'query': {'pages': []}})
        self.assertEqual(answers, [])
        self.assertIn('flora-wikipedia', seen[0].get_header('User-agent'))

    def test_other_api_errors_are_not_retried(self):
        def urlopen(request, timeout):
            return self.response({'error': {'code': 'badvalue', 'info': 'nope'}})

        with self.assertRaisesRegex(RuntimeError, 'badvalue'):
            cp.make_fetch('en', urlopen=urlopen)({'titles': 'X'})


class Input(unittest.TestCase):
    def test_csv_txt_and_pages_sql(self):
        with tempfile.TemporaryDirectory() as td:
            td = pathlib.Path(td)
            (td / 'in.csv').write_text('page_id,title\n123,Foo\n,Bar\n', encoding='utf-8')
            self.assertEqual(cp.read_entries(td / 'in.csv'), [entry('123', 'Foo'), entry(title='Bar')])

            (td / 'in.txt').write_text('# comment\nFoo\n\nBar\n', encoding='utf-8')
            self.assertEqual(cp.read_entries(td / 'in.txt'), [entry(title='Foo'), entry(title='Bar')])

            (td / 'pages.sql').write_text(
                "insert into pages (page_id, title) values\n  ('5363', 'Video game'),\n"
                "  ('7', 'Hawthorne''s effect');\n", encoding='utf-8')
            self.assertEqual(cp.read_entries(td / 'pages.sql'),
                             [entry('5363', 'Video game'), entry('7', "Hawthorne's effect")])

    def test_default_input_is_the_card_list(self):
        entries = cp.read_entries(cp.DEFAULT_INPUT)
        self.assertGreater(len(entries), 0)
        self.assertTrue(all(e['input_page_id'].isdigit() and e['input_title'] for e in entries))


if __name__ == '__main__':
    unittest.main()
