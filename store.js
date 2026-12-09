'use strict';
// Storage adapter for reviews (issue #10). Two modes:
// - local (default): reviews live only in this browser, as before.
// - shared: config.js sets window.FLORA_STORE = {url, anonKey} for a Supabase project set up with
//   editing-support/supabase/schema.sql. Reviews are still written to this browser first (draft, fallback,
//   export) and then sent to the shared store; anything not yet sent is retried.
// ?store=demo runs the shared mode against a pretend backend kept in this browser, with a few seeded
// reviews from made-up reviewers, so the shared features can be tried without a project.
const Store = (() => {
  const cfg = window.FLORA_STORE || {};
  const params = new URLSearchParams(location.search), demo = params.get('store') === 'demo';
  // Only the main card set is shared: the trial sets (?cards=new|compare) reuse page IDs with other cards.
  const shared = (demo || !!(cfg.url && cfg.anonKey)) && (params.get('cards') || 'current') === 'current';
  const PFX = demo ? 'flora-demo:' : 'flora-en-edit-proto:';
  const ME_KEY = PFX + 'me';
  const get = k => { try { return localStorage.getItem(k); } catch { return null; } };
  const set = (k, v) => { try { v === null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch { /* not stored */ } };
  const getJSON = (k, d) => { try { return JSON.parse(get(k)) ?? d; } catch { return d; } };

  let board = {reviews: [], claims: []}, boardJSON = '', version = 0, online = null, lastError = '';

  async function rpc(name, args = {}) {
    if (demo) return Demo.call(name, args);
    const headers = {apikey: cfg.anonKey, 'Content-Type': 'application/json'};
    if (/^eyJ/.test(cfg.anonKey)) headers.Authorization = 'Bearer ' + cfg.anonKey;  // legacy JWT-style anon key
    const r = await fetch(`${cfg.url.replace(/\/$/, '')}/rest/v1/rpc/${name}`, {method: 'POST', headers, body: JSON.stringify(args),
      signal: AbortSignal.timeout?.(15000)});  // a paused project answers slowly or not at all
    const body = await r.json().catch(() => null);
    if (!r.ok) throw new Error(body?.message || `${r.status} ${r.statusText}`);
    return body;
  }
  // Wraps a call so a lost connection is recorded rather than thrown at the reader.
  async function attempt(fn) {
    try { const v = await fn(); online = true; lastError = ''; return {ok: true, v}; }
    catch (e) {
      online = false;
      lastError = e instanceof TypeError || e?.name === 'TimeoutError' ? 'no connection to the shared store' : String(e.message || e);
      return {ok: false, error: lastError};
    }
  }

  const me = () => shared ? getJSON(ME_KEY, null) : null;
  // Where this browser keeps records: one namespace per reviewer ID, so signing in as someone else never
  // sends the previous person's reviews under the new ID. Records saved without an ID (and everything from
  // local-only mode) stay in the plain namespace until their owner chooses to share them (adopt()).
  const nsFor = who => PFX + (who ? `u:${who.public_id}:` : '');
  const ns = () => nsFor(me());
  // The send queue, per reviewer: {page_id: updated_at of the version still to send}.
  const pendingKey = () => me() ? PFX + `u:${me().public_id}:unsynced` : null;
  const queued = () => { const k = pendingKey(), v = k ? getJSON(k, {}) : {}; return Array.isArray(v) ? {} : v; };
  const setQueued = q => { const k = pendingKey(); if (k) set(k, Object.keys(q).length ? JSON.stringify(q) : null); };
  const pending = () => Object.keys(queued());

  async function refresh() {
    if (!shared) return false;
    const r = await attempt(() => rpc('board'));
    if (r.ok) { const j = JSON.stringify(r.v); if (j !== boardJSON) { board = r.v; boardJSON = j; version++; } }
    return r.ok;
  }
  // Send a page's saved record. Sends for a page run one at a time across all tabs of this site (Web Locks;
  // a per-tab chain where those are missing), and each send reads the latest saved version from this
  // browser, so an older version can never overwrite a newer one. The queue entry is cleared only if no
  // newer version was saved meanwhile.
  const chains = {};
  const queue = (pageId, rec) => { if (me()) setQueued({...queued(), [pageId]: rec?.updated_at || ''}); };
  const serial = (key, fn) => navigator.locks?.request ? navigator.locks.request(key, fn)
    : (chains[key] = (chains[key] || Promise.resolve()).then(fn, fn));
  // `who` is fixed for the whole send: the record is read from, and the queue kept in, that reviewer's
  // namespace only, whatever another tab does to the sign-in meanwhile.
  function push(pageId, rec, who = me()) {
    if (!shared) return Promise.resolve({ok: true, local: true});
    if (!who) return Promise.resolve({ok: false, error: 'not signed in'});
    const qk = PFX + `u:${who.public_id}:unsynced`, q0 = getJSON(qk, {});
    set(qk, JSON.stringify({...q0, [pageId]: rec?.updated_at || ''}));
    return serial(`${PFX}send:${who.public_id}:${pageId}`, async () => {
      const latest = getJSON(nsFor(who) + 'page:' + pageId, null);
      if (!latest) return {ok: false, error: 'no saved record'};
      const r = await attempt(() => rpc('save_review', {p_reviewer_id: who.reviewer_id, p_page_id: pageId, p_record: latest}));
      const q = getJSON(qk, {});
      if (r.ok && q[pageId] === (latest.updated_at || '')) { delete q[pageId]; set(qk, Object.keys(q).length ? JSON.stringify(q) : null); }
      return r;
    });
  }
  // Send everything still queued for the reviewer signed in now; stop if the sign-in changes meanwhile.
  async function flush() {
    const who = me();
    if (!who) return 0;
    const qk = PFX + `u:${who.public_id}:unsynced`;
    let sent = 0;
    for (const id of Object.keys(getJSON(qk, {}))) {
      if (me()?.public_id !== who.public_id) break;
      const rec = getJSON(nsFor(who) + 'page:' + id, null);
      if (!rec) { const q = getJSON(qk, {}); delete q[id]; set(qk, Object.keys(q).length ? JSON.stringify(q) : null); continue; }
      if ((await push(id, rec, who)).ok) sent++; else break;
    }
    return sent;
  }
  // A sign-in or new ID takes effect only if no other tab changed the sign-in while the request was out.
  async function signIn(id) {
    const before = get(ME_KEY);
    const r = await attempt(() => rpc('sign_in', {p_reviewer_id: id}));
    if (r.ok && r.v && get(ME_KEY) !== before) return {ok: false, error: 'The sign-in changed in another tab; try again.'};
    if (r.ok && r.v) set(ME_KEY, JSON.stringify(r.v));
    return r.ok ? (r.v ? {ok: true, me: r.v} : {ok: false, error: 'No reviewer has that ID. Check the letters and the four digits.'}) : r;
  }
  async function register(initials, email, number) {
    const before = get(ME_KEY);
    const r = await attempt(() => rpc('register_reviewer', {p_initials: initials, p_email: email || null, p_number: number === '' || number == null ? null : Number(number)}));
    if (r.ok && get(ME_KEY) !== before) return {ok: false, error: `Your new ID is ${r.v.reviewer_id}, but the sign-in changed in another tab; sign in with it here.`};
    if (r.ok) set(ME_KEY, JSON.stringify(r.v));
    return r.ok ? {ok: true, me: r.v} : r;
  }
  const signOut = () => set(ME_KEY, null);
  const mine = async () => { const who = me(); return who ? attempt(() => rpc('my_reviews', {p_reviewer_id: who.reviewer_id})) : {ok: false}; };
  const claim = async (pageId, on) => attempt(() => rpc('set_claim', {p_reviewer_id: me().reviewer_id, p_page_id: pageId, p_on: on}));

  // Delete the signed-in reviewer's shared record for a page, then this browser's copy. Runs in the same
  // per-page lock as sends, so a send that is already under way finishes first and is then deleted, and a
  // queued send finds no record left to send. The local copy stays if the shared store could not be reached.
  function remove(pageId, who = me()) {
    if (!shared || !who) return Promise.resolve({ok: true, local: true});
    return serial(`${PFX}send:${who.public_id}:${pageId}`, async () => {
      const r = await attempt(() => rpc('delete_review', {p_reviewer_id: who.reviewer_id, p_page_id: pageId}));
      if (!r.ok) return r;
      const qk = PFX + `u:${who.public_id}:unsynced`, q = getJSON(qk, {});
      delete q[pageId]; set(qk, Object.keys(q).length ? JSON.stringify(q) : null);
      set(nsFor(who) + 'page:' + pageId, null);
      return r;
    });
  }

  // "Doesn't seem right" reports on AI text (issue #24). Shared mode sends them, signed with the reviewer ID
  // when there is one; local mode keeps them in this browser, and the JSON export includes them.
  const FLAG_LOG = PFX + 'ai-flags-log';
  const localFlags = () => getJSON(FLAG_LOG, []);
  async function flag(f) {
    const row = {page_id: f.page_id, card_id: f.card_id, target: f.target, ai_text: String(f.ai_text || '').slice(0, 4000),
      comment: String(f.comment || '').trim().slice(0, 2000), build_id: String(f.build_id || '').slice(0, 64)};
    if (!shared) { set(FLAG_LOG, JSON.stringify([...localFlags(), {...row, created_at: new Date().toISOString()}])); return {ok: true, local: true}; }
    return attempt(() => rpc('flag_ai', {p_page_id: row.page_id, p_card_id: row.card_id, p_target: row.target, p_ai_text: row.ai_text,
      p_comment: row.comment, p_build_id: row.build_id, p_reviewer_id: me()?.reviewer_id || null}));
  }

  const forPage = id => ({reviews: board.reviews.filter(r => r.page_id === id), claims: board.claims.filter(c => c.page_id === id)});

  return {shared, demo, prefix: PFX, meKey: ME_KEY, ns, nsFor, me, signIn, register, signOut, refresh, push, queue, flush, pending, mine, claim, forPage,
    remove, flag, localFlags, version: () => version, status: () => ({online, lastError})};
})();

// A pretend backend for ?store=demo. Mirrors the rules in supabase/schema.sql closely enough to try the flow.
const Demo = (() => {
  const K = 'flora-demo:db2';  // v2: seeded with outcomes (done / second pass)
  const load = () => { try { return JSON.parse(localStorage.getItem(K)); } catch { return null; } };
  const save = db => { try { localStorage.setItem(K, JSON.stringify(db)); } catch { /* demo only */ } };
  const now = () => new Date().toISOString();
  const ago = h => new Date(Date.now() - h * 3600e3).toISOString();
  let db = null;
  // Seed: four made-up reviewers and a few cards in each state. Uses the first pages of the loaded data.
  function seed(pages) {
    const people = [['AB#1001', 'AB'], ['CD#1002', 'CD'], ['EF#1003', 'EF'], ['GH#1004', 'GH']]
      .map(([id, ini]) => ({reviewer_id: id, initials: ini, public_id: 'demo-' + ini.toLowerCase()}));
    const rec = (p, dec, outcome, notes, h) => ({page_id: p.page_id, page_title: p.page.title, reviewed_revision_id: p.page.frozen_revid,
      items: Object.fromEntries(p.items.map(it => [it.card_id, dec])), other_fix_done: false, draft_usefulness: 'useful', notes, outcome, updated_at: ago(h)});
    const [a, b, c, d] = pages;
    db = {reviewers: people, reviews: [], claims: []};
    const rv = (who, p, dec, outcome, notes, h) => db.reviews.push({page_id: p.page_id, reviewer_id: who,
      record: {...rec(p, dec, outcome, notes, h), reviewer: who.slice(0, 2)}, updated_at: ago(h)});
    if (a) rv('AB#1001', a, 'edit', 'done', 'Added one attributed sentence on the 2012 replication to the Criticism section.', 5);
    if (b) rv('CD#1002', b, 'no_change', 'review', 'The article may already cover the replication in the Reception section, but I am not sure it is the same study. Could someone check?', 20);
    if (c) db.claims.push({page_id: c.page_id, reviewer_id: 'EF#1003', started_at: ago(0.5)});
    if (d) { rv('GH#1004', d, 'edit', 'review', 'Added a sentence on the replication; please check the wording against the paper.', 30);
      rv('AB#1001', d, 'edit', 'done', 'Checked against the paper and tightened the sentence.', 8); }
    save(db);
  }
  const who = id => { const r = db.reviewers.find(x => x.reviewer_id === String(id || '').trim().toUpperCase()); if (!r) throw new Error('unknown reviewer ID'); return r; };
  const pub = r => ({public_id: r.public_id, initials: r.initials});
  const fns = {
    register_reviewer({p_initials, p_email, p_number}) {
      const ini = String(p_initials || '').replace(/[^A-Za-z]/g, '').toUpperCase();
      if (!/^[A-Z]{1,4}$/.test(ini)) throw new Error('initials must be 1 to 4 letters');
      let id = p_number != null ? `${ini}#${String(p_number).padStart(4, '0')}` : null;
      if (id && db.reviewers.some(r => r.reviewer_id === id)) throw new Error('that ID is taken');
      while (!id || db.reviewers.some(r => r.reviewer_id === id)) id = `${ini}#${String(Math.floor(Math.random() * 1e4)).padStart(4, '0')}`;
      const r = {reviewer_id: id, initials: ini, public_id: 'demo-' + Math.random().toString(36).slice(2), email: p_email};
      db.reviewers.push(r); save(db);
      return {reviewer_id: id, initials: ini, public_id: r.public_id};
    },
    sign_in({p_reviewer_id}) { try { const r = who(p_reviewer_id); return {reviewer_id: r.reviewer_id, ...pub(r)}; } catch { return null; } },
    save_review({p_reviewer_id, p_page_id, p_record}) {
      const r = who(p_reviewer_id), t = now();
      if ('outcome' in p_record && !['done', 'review'].includes(p_record.outcome)) throw new Error('outcome must be done or review');
      db.reviews = db.reviews.filter(x => !(x.page_id === p_page_id && x.reviewer_id === r.reviewer_id));
      db.reviews.push({page_id: p_page_id, reviewer_id: r.reviewer_id, record: {...p_record, page_id: p_page_id, reviewer: r.initials}, updated_at: t});
      db.claims = db.claims.filter(x => !(x.page_id === p_page_id && x.reviewer_id === r.reviewer_id));
      save(db); return t;
    },
    set_claim({p_reviewer_id, p_page_id, p_on}) {
      const r = who(p_reviewer_id);
      db.claims = db.claims.filter(x => !(x.page_id === p_page_id && x.reviewer_id === r.reviewer_id));
      if (p_on) db.claims.push({page_id: p_page_id, reviewer_id: r.reviewer_id, started_at: now()});
      save(db); return null;
    },
    board() {
      const byId = id => pub(db.reviewers.find(r => r.reviewer_id === id));
      const fresh = Date.now() - 24 * 3600e3;
      return {reviews: db.reviews.map(x => ({page_id: x.page_id, ...byId(x.reviewer_id), record: x.record, updated_at: x.updated_at})),
        claims: db.claims.filter(x => Date.parse(x.started_at) > fresh).map(x => ({page_id: x.page_id, ...byId(x.reviewer_id), started_at: x.started_at}))};
    },
    my_reviews({p_reviewer_id}) { const r = who(p_reviewer_id); return db.reviews.filter(x => x.reviewer_id === r.reviewer_id).map(x => ({...x.record, updated_at: x.updated_at})); },
    delete_review({p_reviewer_id, p_page_id}) {
      const r = who(p_reviewer_id), n = db.reviews.length;
      db.reviews = db.reviews.filter(x => !(x.page_id === p_page_id && x.reviewer_id === r.reviewer_id));
      save(db); return db.reviews.length < n;
    },
    flag_ai({p_page_id, p_card_id, p_target, p_ai_text, p_comment, p_build_id, p_reviewer_id}) {
      const r = p_reviewer_id ? who(p_reviewer_id) : null;
      if (!/^[a-z_]{1,20}(:[0-9]{1,3})?$/.test(p_target)) throw new Error('bad target');
      db.flags = db.flags || [];
      db.flags.push({id: db.flags.length + 1, page_id: p_page_id, card_id: p_card_id, target: p_target, ai_text: p_ai_text,
        comment: p_comment, build_id: p_build_id, reviewer_id: r?.reviewer_id || null, created_at: now()});
      save(db); return db.flags.length;
    },
    ai_flag_list() {
      return (db.flags || []).map(({reviewer_id, ...f}) => ({...f, initials: reviewer_id ? db.reviewers.find(x => x.reviewer_id === reviewer_id)?.initials : null}));
    },
  };
  return {
    init(pages) { db = load(); if (!db) seed(pages); },
    async call(name, args) { await new Promise(r => setTimeout(r, 80)); db = load() || db; return JSON.parse(JSON.stringify(fns[name](args))); },
  };
})();
