// Checks schema.sql on an in-memory Postgres (PGlite) as Supabase's anon role.
// Run from editing-support/supabase:  npm i --no-save @electric-sql/pglite && node test_schema.mjs
// (node_modules and package files here are gitignored)
import { PGlite } from '@electric-sql/pglite';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const sql = fs.readFileSync(fileURLToPath(new URL('schema.sql', import.meta.url)), 'utf8');
const db = new PGlite();
await db.exec('create role anon nologin; create role authenticated nologin; grant usage on schema public to anon, authenticated;');
await db.exec(sql);
await db.exec(sql);  // re-running the setup keeps working
await db.exec("insert into pages (page_id) values ('123'), ('456'), ('789')");
await db.exec('set role anon');
const one = async (q, p) => (await db.query(q, p)).rows[0]?.r;
const fails = async (q, re, p) => assert.rejects(db.query(q, p), re, q);

// Tables are closed to the public key; only the functions are open.
for (const t of ['pages', 'reviewers', 'reviews', 'claims', 'ai_flags']) await fails(`select * from ${t}`, /permission denied/);
await fails("insert into reviewers (reviewer_id, initials) values ('X#0001', 'X')", /permission denied/);
await fails("delete from reviews where page_id = '123'", /permission denied/);
await fails("insert into ai_flags (page_id, section_key) values ('123', 'card:suggestion')", /permission denied/);
await fails("select _who('x')", /permission denied/);
await fails("select _page('123')", /permission denied/);

const a = await one("select register_reviewer('b.s.', 'a@example.org', 1312) r");
assert.equal(a.reviewer_id, 'BS#1312');
await fails("select register_reviewer('BS', null, 1312)", /taken/);
await fails("select register_reviewer('12', null)", /initials/);
const b = await one("select register_reviewer('cd') r"), c = await one("select register_reviewer('ef') r");
assert.match(b.reviewer_id, /^CD#\d{4}$/);
assert.equal((await one("select sign_in(' bs#1312 ') r")).public_id, a.public_id);
assert.equal(await one("select sign_in('BS#1313') r"), null);

await one(`select save_review('BS#1312', '123', '{"items": {"x": "edit"}, "notes": "n", "reviewer": "ZZ"}') r`);
await fails(`select save_review('BS#1312', '123', '{"items": {"x": "hack"}}')`, /unknown decision/);
await fails(`select save_review('BS#1312', '12a', '{"items": {}}')`, /unknown page/);
await fails(`select save_review('BS#1312', '999999', '{"items": {}}')`, /unknown page/);  // not a card on the site
await fails("select set_claim('BS#1312', '999999', true)", /unknown page/);
await fails(`select save_review('BS#1312', '123', '{"items": {"x": "edit"}, "outcome": "finished"}')`, /outcome/);
await fails(`select save_review('ZZ#0000', '123', '{"items": {}}')`, /unknown reviewer/);
await fails(`select save_review('BS#1312', '123', jsonb_build_object('notes', repeat(md5(random()::text), 2000)))`, /too large/);

await one('select set_claim($1, $2, true) r', [c.reviewer_id, '123']);
await one('select set_claim($1, $2, true) r', [c.reviewer_id, '456']);
await one(`select save_review($1, '456', '{"items": {"y": "no_change"}}') r`, [c.reviewer_id]);  // saving ends the claim
await one(`select save_review('BS#1312', '123', '{"items": {"x": "edit"}, "notes": "n", "outcome": "review"}') r`);
await one(`select save_review($1, '123', '{"items": {"x": "edit"}, "outcome": "done"}') r`, [b.reviewer_id]);
await fails("select save_audit('BS#1312', '123', true)", /does not exist/);  // the retired audit is gone

const board = await one('select board() r');
assert.equal(board.reviews.length, 3);
assert.equal(board.reviews.find(r => r.page_id === '123').record.reviewer, 'BS');  // initials come from the server
assert.deepEqual(board.claims.map(x => x.page_id), ['123']);
assert.equal(board.audits, undefined);
assert.equal(board.reviews.find(r => r.page_id === '123' && r.initials === 'BS').record.outcome, 'review');
assert.ok(!JSON.stringify(board).includes('#'), 'board() must not reveal reviewer IDs');
assert.ok(!JSON.stringify(board).includes('example.org'), 'board() must not reveal emails');
assert.equal((await one("select my_reviews('BS#1312') r")).length, 1);

// delete_review (#10): removes only the caller's saved review for the page; leaves other reviewers' rows intact.
await fails("select delete_review('ZZ#0000', '123')", /unknown reviewer/);
await fails("select delete_review('BS#1312', '999999')", /unknown page/);
assert.equal(await one("select delete_review('BS#1312', '123') r"), true);
assert.equal(await one("select delete_review('BS#1312', '123') r"), false);  // idempotent when already absent
assert.equal((await one("select my_reviews('BS#1312') r")).length, 0);
const boardAfterDelete = await one('select board() r');
assert.equal(boardAfterDelete.reviews.length, 2);
assert.equal(boardAfterDelete.reviews.filter(r => r.page_id === '123').length, 1);  // b's review on 123 remains
assert.equal(boardAfterDelete.reviews.find(r => r.page_id === '123').public_id, b.public_id);

// flag_ai_interpretation (#24): works without sign-in or with an optional valid reviewer ID; enforces validation.
const tAnon = await one("select flag_ai_interpretation('123', 'card1:match', 'Misreads the control group') r");
assert.ok(tAnon);
const tSigned = await one("select flag_ai_interpretation('123', 'card1:evidence:10.1234/abc.1', null, ' bs#1312 ') r");
assert.ok(tSigned);
const tBlankNote = await one("select flag_ai_interpretation('456', 'card2:suggestion', '   ', null) r");
assert.ok(tBlankNote);
await fails("select flag_ai_interpretation('999999', 'card1:match', null, null)", /unknown page/);
await fails("select flag_ai_interpretation('123', '', null, null)", /invalid section key/);
await fails("select flag_ai_interpretation('123', 'bad key with spaces', null, null)", /invalid section key/);
await fails("select flag_ai_interpretation('123', repeat('a', 121), null, null)", /invalid section key/);
await fails("select flag_ai_interpretation('123', 'card1:match', repeat('x', 501), null)", /note too long/);
await fails("select flag_ai_interpretation('123', 'card1:match', 'hi', 'ZZ#0000')", /unknown reviewer/);

// Check stored ai_flags rows as owner (reset role) and confirm board() does not leak reviewer_ids.
await db.exec('reset role');
const flagRows = (await db.query('select page_id, section_key, note, reviewer_id from ai_flags order by id')).rows;
assert.deepEqual(flagRows, [
  { page_id: '123', section_key: 'card1:match', note: 'Misreads the control group', reviewer_id: null },
  { page_id: '123', section_key: 'card1:evidence:10.1234/abc.1', note: null, reviewer_id: 'BS#1312' },
  { page_id: '456', section_key: 'card2:suggestion', note: null, reviewer_id: null },
]);
console.log('schema.sql: all checks passed');
