# Shared review storage (Supabase)

The review-card site saves reviews in each reviewer's browser. With a Supabase project, saved reviews are also
shared: the list shows which articles are under review, are waiting for a second pass or are done, and a reviewer can sign
in on another device. Without the project the site works as before (browser only). To try the shared features
without a project, open the site with `?store=demo`: a pretend backend in the browser, with made-up reviewers.

## Set-up (about 10 minutes, free plan)

1. Sign in at <https://supabase.com> and create a project on the free plan (for example
   `flora-wikipedia-reviews`, region close to the reviewers). Keep the database password in a password manager;
   the site does not need it.
2. Open **SQL Editor → New query**, paste the whole of [`schema.sql`](schema.sql) and click **Run**. Running it
   again later is safe: it replaces the functions and keeps the rows. Then do the same with
   [`pages.sql`](pages.sql), the list of cards the store accepts. When the set of cards changes, regenerate it with
   `python3 editing-support/supabase/make_pages_sql.py` and run it again.
3. Open **Project Settings → API Keys** (older dashboards: **Settings → API**) and copy
   - the **Project URL** (`https://<project-ref>.supabase.co`), and
   - the **publishable** key (`sb_publishable_…`) or, on older projects, the **anon public** key (`eyJ…`).

   Never use the **secret** or **service_role** key: it bypasses all access rules.
4. Save both in a private file outside the repository, readable only by you:

   ```sh
   mkdir -p ~/.config/flora-wikipedia
   printf 'FLORA_SUPABASE_URL=%s\nFLORA_SUPABASE_ANON_KEY=%s\n' 'https://<project-ref>.supabase.co' '<publishable key>' \
     > ~/.config/flora-wikipedia/supabase.env
   chmod 600 ~/.config/flora-wikipedia/supabase.env
   ```

   The environment variables of the same names override the file.
5. Rebuild the site (`bash editing-support/build.sh`). The build writes `config.js` next to `index.html`; without
   the values it writes a browser-only `config.js`. Open the site: "Your reviews" now offers "Your reviewer ID".

The publishable/anon key is public by design: every visitor's browser receives it, so a published copy of the site
(for example the `gh-pages` branch) contains it. It is kept out of the source repository so a project can be
replaced without a commit, and because it grants only what `schema.sql` allows.

## What the schema allows

Row-level security is on for all tables and the public key has no table rights. Everything goes through a few
functions that check their input:

| Function | Who | What |
|---|---|---|
| `register_reviewer(initials, email?, number?)` | anyone | creates an ID such as `BS#1312` (chosen or random digits) |
| `sign_in(id)` | anyone | returns initials and a random public ID, or nothing |
| `save_review(id, page_id, record)` | holder of an ID | one record per reviewer and card; `record.outcome` is absent, `done` or `review`; ends their "under review" mark |
| `delete_review(id, page_id)` | holder of an ID | removes that reviewer's saved review for the card (returns whether a row was removed) |
| `flag_ai_interpretation(page_id, section_key, note?, id?)` | anyone | logs an inline "This doesn't seem right" flag on an AI interpretation block (`id` optional; stored as `null` when omitted) |
| `set_claim(id, page_id, on)` | holder of an ID | "I'm reviewing this now", shown for 24 hours |
| `board()` | anyone | all reviews and current claims, with initials and public IDs only |
| `my_reviews(id)` | holder of an ID | that reviewer's records, to restore them in a new browser |

Every function accepts only the cards listed in `pages`. Limits: at most 300 reviewer IDs, 20 kB per review record, and 5,000 AI flags of up to 500 characters per note (`_limits()` in `schema.sql`). Emails are stored only in
`reviewers.email`, visible to project owners in the dashboard and never returned by the functions.

Rules computed in the site (`groupState` in `site/app.js`): each save ends as "done" or "second pass"
(`record.outcome`: `done` or `review`), chosen by the reviewer; a save in which no publication has a final decision ("edited", "talk
page" or "no change needed") has no outcome. A card's state is the outcome of its most recent save that has one, so
anyone, including the person who asked, can follow a second-pass request with a save marked done, and a done card
returns to "second pass" when someone disagrees. Without such a save the card is "under review" while someone
has claimed it and otherwise open.

Re-running `schema.sql` on a project set up before outcomes existed removes the retired two-person audit
(`audits`, `save_audit`, `reviews.decided_at`). The site works before and after that step.

In the browser, records are kept per reviewer ID. Reviews saved without an ID (or from before shared storage) are
shared only when someone signed in clicks "Share as …" under "Your reviews".

## Running the project

- **Export everything**: in the SQL editor,
  `select r.initials, v.page_id, v.record, v.updated_at from reviews v join reviewers r using (reviewer_id);`
  (or the table editor's CSV export). Each reviewer can still export their own CSV/JSON from the site.
- **Export AI flags**:
  `select page_id, section_key, note, reviewer_id, created_at from ai_flags order by created_at desc;`
- **Forgotten ID**: look up the initials (and email, if given) in the `reviewers` table and send the ID.
- **Remove someone's data**: `delete from reviewers where reviewer_id = 'BS#1312';` (their reviews and claims
  go with it, and any AI flags they left have `reviewer_id` cleared to `null`).
- **Free-plan pause**: Supabase pauses free projects after a period without activity; restore it from the dashboard.
  The site keeps saving to the browser meanwhile and sends queued reviews once the project answers again.

## Testing the schema

`test_schema.mjs` runs `schema.sql` on an in-memory Postgres (PGlite) as the anon role and checks the access rules:

```sh
cd editing-support/supabase && npm i --no-save @electric-sql/pglite && node test_schema.mjs
```

`editing-support/tests/test_shared_store.py` runs it as part of pytest when PGlite is installed there.
