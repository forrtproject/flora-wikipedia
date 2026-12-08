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

// Deleting your own review (issue #10): only the caller's record goes; nothing to delete gives false.
await one(`select save_review($1, '789', '{"items": {"z": "edit"}, "outcome": "done"}') r`, [c.reviewer_id]);
assert.equal(await one("select delete_review($1, '789') r", [c.reviewer_id]), true);
assert.equal(await one("select delete_review($1, '789') r", [c.reviewer_id]), false);
assert.equal(await one("select delete_review('BS#1312', '456') r"), false);  // C's review of 456 is not BS's to delete
await fails("select delete_review('ZZ#0000', '123')", /unknown reviewer/);
const board2 = await one('select board() r');
assert.equal(board2.reviews.length, 3);
assert.ok(board2.reviews.some(r => r.page_id === '456'));
assert.ok(!board2.reviews.some(r => r.page_id === '789'));

// "Doesn't seem right" reports (issue #24): anonymous or signed in, validated, listed without reviewer IDs.
const f1 = await one("select flag_ai('123', 'abc123', 'suggestion', 'AI text', ' too strong ', 'b1') r");
const f2 = await one("select flag_ai('123', 'abc123', 'check:2', repeat('x', 5000), '', 'b1', 'bs#1312') r");
assert.ok(Number(f2) > Number(f1));
await fails("select flag_ai('999999', 'abc123', 'match', 't')", /unknown page/);
await fails("select flag_ai('123', 'abc123', 'match', 't', '', '', 'ZZ#0000')", /unknown reviewer/);
await fails("select flag_ai('123', 'abc 123', 'match', 't')", /check constraint/);
await fails("select flag_ai('123', 'abc123', 'Match; drop', 't')", /check constraint/);
const flags = await one('select ai_flag_list() r');
assert.equal(flags.length, 2);
assert.equal(flags[0].comment, 'too strong');
assert.equal(flags[0].initials, null);
assert.equal(flags[1].initials, 'BS');
assert.equal(flags[1].ai_text.length, 4000);
assert.ok(!JSON.stringify(flags).includes('#'), 'ai_flag_list() must not reveal reviewer IDs');
console.log('schema.sql: all checks passed');
