# Protection check: can new accounts edit these articles?

Edit-a-thon participants usually have new accounts. These accounts cannot edit
protected articles directly and have to propose changes on the article's talk page
instead. This folder checks the current page protection of the review-card articles
and writes it to a table. It only reads from the MediaWiki API and edits nothing.


## Commands

Run from the repository root. They need Python 3.10 or later and no extra packages.

```sh
# Regenerate the table from the review-card list (editing-support/supabase/pages.sql)
python3 protection/check_protection.py
# Any other list: a CSV with page_id and/or title columns, or a .txt with one title per line
python3 protection/check_protection.py titles.txt --lang es -o /tmp/protection-es.csv
# Offline tests
python3 -m unittest discover -s protection/tests -p 'test_*.py'
```

A row with a page ID is looked up by ID. Titles follow normalisation and redirects;
page IDs do not, and a page ID that belongs to a redirect is flagged with
`check_status=redirect`. Requests are batched (50 articles per request), paced, and
retried on HTTP 429/5xx and on the API's maxlag and rate-limit errors. If a request
still fails, the affected rows are marked `check_status=error`, the table is written
anyway, and the exit code is 1.

## Result

Protection changes over time, so the table is valid only at its `checked_at` time.
The most important column for the edit-a-thons is `new_accounts_can_edit`.

| Value | Meaning | What a new account does |
|---|---|---|
| `yes` | No edit protection | Edit the article directly |
| `yes, held for review` | Pending changes or flagged revisions: the edit is saved but is not shown to readers until a reviewer accepts it | Edit directly and expect a delay |
| `no` | Edit protection | Propose the change on the article's talk page with an edit request |

`no` for semi-protection (`edit_level` `autoconfirmed`) lasts only until the account is
4 days old with 10 edits. Organisers can also ask for participants' accounts to be given
the *confirmed* right at
[Wikipedia:Requests for permissions/Confirmed](https://en.wikipedia.org/wiki/Wikipedia:Requests_for_permissions/Confirmed),
which lets them edit semi-protected articles straight away.

**Columns:**

| Column | Meaning |
|---|---|
| `page_id`, `title` | The page that was checked, after redirects. For missing pages and errors, the input |
| `check_status` | Whether the check worked (see below) |
| `edit_level`, `edit_expiry` | Edit protection: who can change the article's text. Empty means none |
| `move_level`, `move_expiry` | Move protection: who can rename the article. Does not affect editing |
| `pending_changes_level`, `pending_changes_expiry` | Pending-changes protection: anyone can edit, but edits by accounts below this level wait for review |
| `who_can_edit` | `edit_level` in plain language |
| `new_accounts_can_edit` | `yes`, `yes, held for review` or `no` (see above) |
| `note` | The input title when it differs from `title` (renamed article, redirect), cascading protection, error messages |
| `checked_at` | UTC time of the check |

**Protection levels**, from least to most restrictive:

| Level | Who passes it (English Wikipedia) |
|---|---|
| *(empty)* | No protection: anyone, including people without an account |
| `autoconfirmed` | Accounts at least 4 days old with at least 10 edits ("semi-protection") |
| `extendedconfirmed` | Accounts at least 30 days old with at least 500 edits |
| `templateeditor` | Holders of the template-editor permission, and administrators |
| `sysop` | Administrators only ("full protection") |

Thresholds differ between language editions: check the local protection policy before
using another wiki's results.

**Expiry** (`*_expiry`) is either `infinity` (indefinite) or the UTC date when the
protection ends.

**Check status** (`check_status`) says whether the check worked, and so whether the
protection columns can be trusted for that row:

| Value | Meaning |
|---|---|
| `ok` | The article was found; the protection columns describe it |
| `redirect` | The page ID belongs to a redirect, not an article; the protection shown is the redirect's own |
| `missing` | No page with this ID or title exists |
| `invalid` | The title contains characters Wikipedia does not allow |
| `unresolved` | The API returned nothing for this title (for example, a link to another wiki) |
| `error` | The request failed; the reason is in `note`. Run the tool again |

## Notes

- Current protection only, not its history.
- Pending changes depend on the FlaggedRevs extension, which differs by wiki. English
  Wikipedia uses it only on pages with pending-changes protection. German Wikipedia
  reviews edits by new accounts on every page (noted in `note`). Spanish Wikipedia does
  not have it, so the pending-changes columns stay empty there.
- `who_can_edit` describes English Wikipedia's thresholds.
