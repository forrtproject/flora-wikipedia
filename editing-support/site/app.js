'use strict';
// Private review UI: one card per Wikipedia page, one item per database study cited on it.
// Read-only with respect to Wikipedia: the only Wikipedia call is a revision-ID lookup (MediaWiki read API)
// when a card is opened. Reviews are kept in this browser and, when configured, in a shared store (store.js).
// Saved records and drafts. In shared mode each reviewer ID has its own namespace (Store.ns); ANON holds
// records saved without an ID, including everything from browser-only mode.
const ANON = Store.prefix + 'page:';
let LS = Store.ns() + 'page:';
const setNamespace = () => { LS = Store.ns() + 'page:'; };
const WELCOME_KEY = 'flora-en-edit-proto:welcome-hidden';
const TOUR_KEY = 'flora-en-edit-proto:card-tour-done';

// Plain-language labels for the model's controlled vocabulary.
const ACTION = {
  no_change: 'No change needed', contextualise: 'Add missing context', narrow_claim: 'Make the claim more precise',
  replace_source: 'Replace the source', upgrade_source: 'Add a better source',
  remove_unsupported_claim: 'Remove an unsupported claim', remove_citation: 'Remove a citation',
  talk_page: 'Discuss on the talk page', defer: 'Needs more checking first'
};
const EDIT_ACTIONS = new Set(['contextualise', 'narrow_claim', 'replace_source', 'upgrade_source',
  'remove_unsupported_claim', 'remove_citation', 'talk_page']);
const SCOPE = {
  paper: 'Article about this study', effect: 'Article about this effect', effect_section: 'Section about this effect',
  broad_topic: 'Broad topic article', biography_history: 'Biography or history', incidental: 'Passing mention',
  list_or_bibliography: 'List or bibliography entry'
};
const USE = {
  current_empirical_support: 'cited as current evidence', historical_attribution: 'cited as history (who found what)',
  example: 'cited as an example', bibliography_listing: 'listed as a publication', unclear: 'use unclear'
};
const LEVEL = {full_text: 'Full text read', abstract: 'Abstract only', metadata_only: 'Title and details only',
  needs_source: 'Source still to find'};
const DECISIONS = {
  edit: 'I edited the article (in my own words)', talk: 'I raised it on the talk page',
  no_change: 'No change needed', later: 'Needs more checking first', skip: 'Skip (not my area / no access)'
};
const DECISION_QUEUE = {edit: 'retain', talk: 'retain', no_change: 'drop', later: 'defer', skip: 'defer'};
const KIND = {edit: ['Edit suggested', 'edit'], judgement: ['Judgement call', 'warn'], optional: ['Optional addition', 'info'],
  other: ['No change needed', 'none'], none: ['No change needed', 'none']};
// Brief-v6 no-change tiers (#9): judgement calls already come as kind 'judgement'; the other two get their own label.
const TIER = {likely_no_change: ['Likely no change', 'none'], already_covered: ['Already covered', 'none']};
const kindOf = it => (itemKind(it) === 'none' && TIER[it.no_change_tier]) || KIND[itemKind(it)];
const STRENGTH = {fix: 'Fix: the Wikipedia article says something the source does not support',
  recommended_addition: 'Add missing evidence: a replication that bears on this claim is not mentioned',
  optional_addition: 'Optional: the Wikipedia article is accurate; this would only add to it', none: 'Nothing to change'};

let DATA = null, PAGES = [], ACTIVE = null, SEGMENT = 'repl', SOURCES = {};
// Card sets: ?cards=current (default), ?cards=new (the second set, e.g. a new brief's pilot) or ?cards=compare
// (both side by side, on the pages the second set covers). The second set comes from data/suggestions-compare.json.
const CARDS = new URLSearchParams(location.search).get('cards') || 'current';
let COMPARE = null, COMPARE_BY_ID = {};
const filters = {};

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const doiLink = d => d && !/^needs/i.test(d) ? `<a href="https://doi.org/${esc(d)}" target="_blank" rel="noopener">doi:${esc(d)}</a>` : '';
// A source as a short author-year link; the full reference is in the tooltip and the DOI is the target.
function srcLink(d) {
  if (!d || /^needs/i.test(d)) return '';
  d = d.replace(/^doi:/i, '').trim();
  const s = SOURCES[d.toLowerCase()];
  return s ? `<a href="https://doi.org/${esc(d)}" target="_blank" rel="noopener" title="${esc(s.citation)}">${esc(s.label)}</a>` : doiLink(d);
}
// Open access next to a paper (#17): an unlocked padlock, gold when the publisher's own page is openly licensed,
// bronze when it is free there without a licence (both link the DOI), green when a free copy is elsewhere (links
// that copy). Closed papers get no icon; the list's
// "Library access" badge and filter cover them. With `text`, the label follows the icon.
const UNLOCK = '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true" focusable="false"><path d="M4.5 7V5a3.5 3.5 0 0 1 6.8-1.2" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/><rect x="2.5" y="7" width="11" height="8" rx="1.6" fill="currentColor"/></svg>';
function accessLink(d, text) {
  d = (d || '').replace(/^doi:/i, '').trim();
  const a = SOURCES[d.toLowerCase()]?.access;
  if (!a || !(a.url || a.kind === 'publisher' || a.kind === 'bronze')) return '';
  const pub = !a.url, label = a.kind === 'publisher' ? 'Free to read at the publisher' : a.label;
  return `<a class="oa ${a.kind === 'bronze' ? 'oa-bronze' : pub ? 'oa-gold' : 'oa-green'}" href="${esc(pub ? 'https://doi.org/' + d : a.url)}" target="_blank" rel="noopener" title="${esc(label)}" aria-label="${esc(label)}">${UNLOCK}${text ? `<span>${esc(label)}</span>` : ''}</a>`;
}
// What the model read. In lists, full text is the default and stays unmarked; anything less is named.
const lvlBadge = (l, quiet) => quiet && l === 'full_text' ? '' : `<span class="lvl ${l === 'full_text' ? '' : l === 'abstract' ? 'abs' : 'thin'}">${esc(LEVEL[l] || l)}</span>`;


function itemKind(it) { return it.kind || (EDIT_ACTIONS.has(it.suggestion.proposed_action) ? 'edit' : 'none'); }
// A no-change suggestion shown as a judgement call (#9): never headline it "No change needed".
const actionLabel = it => it.judgement_basis === 'replication_bears_on_claim' || it.no_change_tier ? 'The AI suggests no change' : ACTION[it.suggestion.proposed_action];
const minorNotes = p => (p.adjacent.length || p.items.some(it => (it.suggestion.alternatives || []).length))
  && (pageKind(p) === 'other' || (pageKind(p) === 'judgement' && p.items.every(it => it.suggestion.proposed_action === 'no_change')));
const KORDER = {edit: 0, judgement: 1, optional: 2, other: 3, none: 4};
function pageKind(p) {
  const ks = p.items.map(itemKind);
  for (const k of ['edit', 'judgement', 'optional']) if (ks.includes(k)) return k;
  if (p.adjacent.length || p.items.some(it => (it.suggestion.alternatives || []).length)) return 'other';  // no change, minor notes
  return 'none';
}
// Our main scope: edits that bring in a replication the page does not yet cite. Whether that edit is
// recommended or optional is already carried by the kind label, so this is a plain yes/no marker.
// Page badge: v6 no-change pages say which tier (likely no change unless every study is already covered).
function pageLabel(p) {
  const k = pageKind(p), tiers = p.items.map(it => it.no_change_tier).filter(Boolean);
  if (!['none', 'other'].includes(k) || !tiers.length) return KIND[k];
  return tiers.every(t => t === 'already_covered') ? TIER.already_covered : TIER.likely_no_change;
}
const pageRepl = p => p.items.some(it => it.adds_replication);
// Whether every original and replication on the page can be read without a library subscription (#17).
const needsLibrary = p => p.items.some(it => [it.original, ...it.replications].some(s => SOURCES[s.doi.toLowerCase()]?.access?.kind === 'none'));
const flags = p => ({blp: p.items.some(i => i.suggestion.flags.blp), medrs: p.items.some(i => i.suggestion.flags.medrs)});

// Browser storage can be missing or blocked (private windows, previews): never let that break the page.
function lsGet(k) { try { return localStorage.getItem(k); } catch { return null; } }
function lsSet(k, v) { try { v === null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch { /* not stored */ } }
function ledgerGet(id) { try { return JSON.parse(lsGet(LS + id)) || null; } catch { return null; } }
function ledgerPut(id, rec) { lsSet(LS + id, JSON.stringify(rec)); }
// Drafts: the form as last typed, kept until saved. A card counts as reviewed only once saved.
function draftGet(id) { try { return JSON.parse(lsGet(LS + id + ':draft')) || null; } catch { return null; } }
function draftPut(id, d) { lsSet(LS + id + ':draft', d ? JSON.stringify(d) : null); }
const reviewed = p => { const r = ledgerGet(p.page_id); return !!r && p.items.every(it => r.items?.[it.card_id]); };
const hasDraft = p => !!draftGet(p.page_id);

// ---------- group progress (shared store only) ----------
// Each save ends with an outcome: "done" or "review" (shown as "Second pass": someone else checks or finishes the work). A save whose decisions are all
// "needs more checking" or "skip" has none. A card's state is the outcome of its most recent save that has one;
// done cards stay listed and anyone can record a further review on them.
const SETTLED = ['edit', 'talk', 'no_change'];
const OUTCOME = {done: 'Done', review: 'Second pass'};
const GROUP = {open: 'Nobody yet', under_review: 'Under review', review: 'Second pass', done: 'Done'};
const hasFinal = f => Object.values(f.items || {}).some(d => SETTLED.includes(d));
const newest = rows => [...rows].sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at));
function groupState(p) {
  const s = Store.forPage(p.page_id), mine = Store.me()?.public_id;
  const latest = newest(s.reviews.filter(r => OUTCOME[r.record.outcome]))[0] || null;
  const state = latest ? latest.record.outcome : s.claims.length ? 'under_review' : 'open';
  return {...s, latest, state, mine, claimedByMe: !!mine && s.claims.some(c => c.public_id === mine)};
}
const names = rows => [...new Set(rows.map(r => r.initials))].join(', ');
function groupBadges(p) {
  if (!Store.shared) return '';
  const g = groupState(p);
  const claim = g.claims.length ? `<span class="badge review" title="Someone has marked this article as under review">Under review: ${esc(names(g.claims))}</span>` : '';
  return claim + stateBadge(g);
}
const stateBadge = g => g.state === 'done' ? ` <span class="badge settled" title="Marked done by ${esc(g.latest.initials)}">✓ Done</span>`
  : g.state === 'review' ? ` <span class="badge asked" title="Asked for by ${esc(g.latest.initials)}">Second pass</span>` : '';

// ---------- list and filters ----------
const SEGMENTS = [
  ['repl', 'Adds a replication', p => !!pageRepl(p)],
  ['worth', 'Worth a look', p => ['edit', 'judgement'].includes(pageKind(p))], ['edit', 'Edit suggested', p => pageKind(p) === 'edit'],
  ['judgement', 'Judgement call', p => pageKind(p) === 'judgement'], ['optional', 'Optional addition', p => pageKind(p) === 'optional'],
  ['none', 'No change needed', p => ['other', 'none'].includes(pageKind(p))], ['all', 'All articles', () => true]];
const FACETS = [
  ['mine', 'My progress', p => reviewed(p) ? 'Reviewed' : hasDraft(p) ? 'Draft, not saved' : 'Not reviewed yet', true],
  ...(Store.shared ? [['group', 'Group progress', p => { const g = groupState(p);
    return [GROUP[g.state], g.claims.length && g.state !== 'under_review' && GROUP.under_review].filter(Boolean); }, true, Object.values(GROUP)]] : []),
  ['access', 'Reading the papers', p => needsLibrary(p) ? 'Some need library access' : 'All free to read', true],
  ['scope', 'Kind of article', p => SCOPE[p.items[0].suggestion.article_scope] || p.items[0].suggestion.article_scope, true],
  ['many', 'Publications on the page', p => p.items.length > 1 ? 'Several' : 'One', true],
  ['care', 'Extra care', p => [flags(p).blp && 'Living person (BLP)', flags(p).medrs && 'Health / medical (MEDRS)',
    p.live_check.changed_since_frozen && 'Article edited since'].filter(Boolean), true],
  ['evidence', 'What we could read', p => [...new Set(p.items.map(i => LEVEL[i.best_evidence]))], false],
];
const facetVals = (p, f) => { const v = f[2](p); return Array.isArray(v) ? v : [v]; };

function buildFilters() {
  const group = f => {
    const counts = {};
    PAGES.forEach(p => facetVals(p, f).forEach(v => counts[v] = (counts[v] || 0) + 1));
    const keys = f[4] ? f[4].filter(v => counts[v]) : Object.keys(counts).sort();  // f[4]: a fixed order (workflow stages)
    return `<fieldset class="fgroup"><legend>${esc(f[1])}</legend>` + keys.map(v =>
      `<label><input type="checkbox" data-f="${f[0]}" value="${esc(v)}" ${filters[f[0]]?.has(v) ? 'checked' : ''}> <span>${esc(v)}</span><span class="n">${counts[v]}</span></label>`).join('') + '</fieldset>';
  };
  document.getElementById('filter-groups').innerHTML = FACETS.filter(f => f[3]).map(group).join('') +
    `<details class="more"><summary>More filters</summary>${FACETS.filter(f => !f[3]).map(group).join('')}</details>`;
  document.querySelectorAll('#filter-groups input').forEach(i => i.addEventListener('change', () => {
    const s = filters[i.dataset.f] ||= new Set();
    i.checked ? s.add(i.value) : s.delete(i.value);
    renderList();
  }));
}
// "My progress" and "Group progress" change as people review: rebuild the filters when they change, keeping ticks.
let PROGRESS_SIG = '';
function refreshProgressFacet() {
  const live = FACETS.filter(f => ['mine', 'group'].includes(f[0]));
  const sig = PAGES.map(p => live.map(f => facetVals(p, f).join('+')).join('/')).join('|');
  if (sig !== PROGRESS_SIG) { PROGRESS_SIG = sig; buildFilters(); }
}
const activeFilters = () => Object.values(filters).reduce((n, s) => n + s.size, 0);
function clearFilters() { Object.keys(filters).forEach(k => delete filters[k]); buildFilters(); renderList(); }
// The main aim stands apart; "Worth a look" visibly contains the two kinds it combines.
function buildSegments() {
  const btn = (k, cls = '') => {
    const [, label, f] = SEGMENTS.find(s => s[0] === k), dot = KIND[k] ? `<span class="dot ${KIND[k][1]}" aria-hidden="true"></span>` : '';
    return `<button type="button" class="${cls}" data-seg="${k}" aria-pressed="${SEGMENT === k}">${dot}${esc(label)} <span class="n">${PAGES.filter(f).length}</span></button>`;
  };
  document.getElementById('segments').innerHTML = `
    <div class="seg-row" role="group" aria-labelledby="seg-main-l"><span class="seg-l" id="seg-main-l">Main aim</span>${btn('repl', 'seg-main')}</div>
    <div class="seg-row" role="group" aria-labelledby="seg-kind-l"><span class="seg-l" id="seg-kind-l">By kind of suggestion</span>
      <span class="seg-group" role="group" aria-label="Worth a look: edit suggested and judgement call together">${btn('worth', 'seg-head')}${btn('edit', 'seg-sub')}${btn('judgement', 'seg-sub')}</span>
      ${btn('optional')}${btn('none')}${btn('all')}</div>`;
  document.querySelectorAll('#segments button').forEach(b => b.onclick = () => { SEGMENT = b.dataset.seg; buildSegments(); renderList(); });
}
function visible() {
  const q = document.getElementById('q').value.trim().toLowerCase();
  const seg = SEGMENTS.find(s => s[0] === SEGMENT)[2];
  return PAGES.filter(p => seg(p) && FACETS.every(f => !filters[f[0]]?.size || facetVals(p, f).some(v => filters[f[0]].has(v)))
    && (!q || p.search.includes(q)));
}
function renderList() {
  refreshProgressFacet();
  const list = visible(), nf = activeFilters();
  const tf = document.getElementById('toggle-filters');
  tf.innerHTML = nf ? `Filters <span class="count">${nf} on</span>` : 'Filters';
  tf.classList.toggle('on', nf > 0);
  document.getElementById('clear-filters').hidden = !nf;
  document.getElementById('summary').innerHTML = `${list.length} of ${PAGES.length} articles shown` +
    (nf ? ` · ${nf} filter${nf > 1 ? 's' : ''} on <button type="button" class="linklike" id="summary-clear">clear</button>` : '');
  document.getElementById('summary-clear')?.addEventListener('click', clearFilters);
  document.getElementById('cards').innerHTML = list.map(p => {
    const [label, cls] = pageLabel(p), fl = flags(p);
    const studies = p.items.length > 1 ? `${p.items.length} publications: ${p.items.map(i => i.original.short.split(':')[0]).join('; ')}` : p.items[0].original.short;
    return `<li><button type="button" class="card-btn${ACTIVE === p.page_id ? ' active' : ''}" data-id="${p.page_id}" aria-current="${ACTIVE === p.page_id}">
      <span class="t">${esc(p.page.title)}</span>
      <span class="m">${esc(studies)}</span>
      <span class="badges"><span class="badge ${cls}">${label}</span>${CARDS === 'compare' && COMPARE_BY_ID[p.page_id] ? `<span class="badge ${pageLabel(COMPARE_BY_ID[p.page_id])[1]}" title="${esc(COMPARE.label)}">New: ${pageLabel(COMPARE_BY_ID[p.page_id])[0]}</span>` : ''}
      ${pageRepl(p) ? '<span class="badge repl">Adds a replication</span>' : ''}${minorNotes(p) ? '<span class="badge">Minor notes</span>' : ''}
      ${fl.blp ? '<span class="badge care">Living person</span>' : ''}${fl.medrs ? '<span class="badge care">Health</span>' : ''}
      ${p.live_check.changed_since_frozen ? '<span class="badge warn">Edited since</span>' : ''}${needsLibrary(p) ? '<span class="badge lib" title="At least one paper has no known free copy">Library access</span>' : ''}
      ${reviewed(p) ? `<span class="badge done">✓ ${Store.shared ? 'you reviewed' : 'reviewed'}</span>` : ''}${hasDraft(p) ? `<span class="badge draft">${reviewed(p) ? 'Unsaved changes' : 'Draft'}</span>` : ''}
      ${groupBadges(p)}</span></button></li>`;
  }).join('') || '<li class="small">No articles match. Try "All articles" or clear some filters.</li>';
  document.querySelectorAll('.card-btn').forEach(b => b.addEventListener('click', () => show(b.dataset.id, true)));
  updateLedgerCount();
}

// ---------- item blocks ----------
function markRefs(text) {
  return esc(text).replace(/\[FOCAL REF:([^\]]*)\]/g, (m, x) => `<mark class="focal" title="Citation of the study discussed here">[this study:${x}]</mark>`)
    .replace(/\[PAIRED REF:([^\]]*)\]/g, (m, x) => `<mark class="paired" title="Citation of a replication">[replication:${x}]</mark>`)
    .replace(/\[ref:([^\]]*)\]/g, '<span class="ref">[ref:$1]</span>');
}
// Compact citation markers for the sentence at issue; the full reference is in the tooltip.
const MARKER = /\[(FOCAL REF|PAIRED REF|ref):([^\]]*)\]/g;
function compactRefs(text) {
  let out = '', last = 0;
  for (const m of text.matchAll(MARKER)) {
    const full = m[2].trim(), yr = full.match(/\((\d{4})\)/)?.[1];
    const [cls, label] = m[1] === 'FOCAL REF' ? ['focal', 'this study'] : m[1] === 'PAIRED REF' ? ['paired', 'replication']
      : ['other', yr ? `other source, ${yr}` : 'other source'];
    out += esc(text.slice(last, m.index)) + `<span class="cite ${cls}" title="${esc(full)}">[${label}]</span>`;
    last = m.index + m[0].length;
  }
  return out + esc(text.slice(last));
}
// Find a quoted sentence in the article passages and return it with the citations it carries,
// including those right after it, so readers can see which source backs which part.
function withRefs(quote, occs) {
  const ws = c => /\s/.test(c), q = quote.replace(/\s+/g, ' ').trim();
  for (const o of occs) {
    const raw = o.paragraph_plain, at = [];
    let plain = '';
    for (let i = 0; i < raw.length; i++) {
      if (raw[i] === '[') { const m = raw.slice(i).match(/^\[(FOCAL REF|PAIRED REF|ref):[^\]]*\]/); if (m) { i += m[0].length - 1; continue; } }
      if (ws(raw[i])) { if (!plain.length || plain.endsWith(' ')) continue; plain += ' '; } else plain += raw[i];
      at.push(i);
    }
    const k = plain.indexOf(q);
    if (k < 0) continue;
    let end = at[k + q.length - 1] + 1;
    for (let m; (m = raw.slice(end).match(/^\s*\[(FOCAL REF|PAIRED REF|ref):[^\]]*\]/));) end += m[0].length;
    return compactRefs(raw.slice(at[k], end));
  }
  return esc(quote);
}
// Highlight the Wikipedia snapshot passage (prominently) and any other claim quotes inside raw passage text,
// ignoring inline [FOCAL REF:...] / [PAIRED REF:...] / [ref:...] markers when matching so citations inside a
// sentence never prevent highlighting (#23).
function highlight(text, quotes, snapshotLead = '') {
  const raw = String(text ?? '');
  const ws = c => /\s/.test(c);
  const at = [];
  let plain = '';
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === '[') {
      const m = raw.slice(i).match(/^\[(FOCAL REF|PAIRED REF|ref):[^\]]*\]/);
      if (m) { i += m[0].length - 1; continue; }
    }
    if (ws(raw[i])) { if (!plain.length || plain.endsWith(' ')) continue; plain += ' '; } else plain += raw[i];
    at.push(i);
  }
  const plainLow = plain.toLowerCase();
  const spans = [];
  const addMatch = (q, cls, minLen) => {
    const clean = String(q || '').replace(/\s+/g, ' ').trim();
    if (clean.length < minLen) return;
    const k = plainLow.indexOf(clean.toLowerCase());
    if (k < 0) return;
    const start = at[k], end = at[k + clean.length - 1] + 1;
    if (spans.some(s => start < s.end && end > s.start)) return;
    spans.push({start, end, cls});
  };
  if (snapshotLead) addMatch(snapshotLead, 'snapshot-hit', 20);
  for (const q of quotes || []) addMatch(q, 'claim', 30);
  if (!spans.length) return markRefs(raw);
  spans.sort((a, b) => a.start - b.start);
  let out = '', pos = 0;
  for (const sp of spans) {
    out += markRefs(raw.slice(pos, sp.start)) + `<mark class="${sp.cls}">${markRefs(raw.slice(sp.start, sp.end))}</mark>`;
    pos = sp.end;
  }
  return out + markRefs(raw.slice(pos));
}
const normT = t => t.toLowerCase().replace(/\s+/g, ' ').trim();

// Truncation / incomplete-sentence safeguard (#23): flags quotes cut off mid-word or mid-sentence.
const TRUNC_END_RE = /(?:\b(?:a|an|the|of|to|in|on|at|for|with|by|from|as|into|onto|upon|through|about|between|among|under|over|against|during|within|without|across|behind|beyond|near|per|via|than|that|which|who|whom|whose|what|whether|while|where|when|because|although|though|if|unless|until|since|before|after|and|or|but|nor|so|is|are|was|were|be|been|being|am|have|has|had|do|does|did|can|could|may|might|must|shall|should|will|would|they|them|their|we|us|our|he|him|his|she|her|it|its|this|these|those|my|your|not|no|such|both|either|neither|each|every|some|any|all|many|much|more|most|few|other|another|very|rather|quite|also|only|even|still|already|almost|nearly|especially|particularly|specifically|determining|showing|indicating|suggesting|finding|using|including|involving|having|making|taking|giving|south|north|east|west|new|united))$/i;
function isTruncatedQuote(text, preflagged) {
  if (preflagged) return true;
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  if (!s) return false;
  if (/[A-Za-z]-$/.test(s) || /[,;:]$/.test(s)) return true;
  if (!/[.!?…]["”’')\]]*$/.test(s)) {
    const bal = (a, b) => { let d = 0; for (const c of s) { if (c === a) d++; else if (c === b && --d < 0) return false; } return d === 0; };
    if (!bal('(', ')') || !bal('[', ']')) return true;
    if (TRUNC_END_RE.test(s)) return true;
  }
  return false;
}
const truncWarning = (text, preflagged) => isTruncatedQuote(text, preflagged)
  ? '<p class="trunc-note"><span class="badge warn">Incomplete extract</span> The AI quote was cut off mid-sentence; check the paper directly.</p>' : '';

// Inline "This doesn't seem right" flag control on AI-generated interpretation blocks (#24).
const safeKeyPart = s => String(s || '').toLowerCase().replace(/[^a-z0-9._:/-]/g, '_').slice(0, 70);
function aiFlagControl(pageId, sectionKey, label = 'this AI interpretation') {
  const key = String(sectionKey || '').slice(0, 120);
  const done = Store.flagsForPage(pageId).has(key);
  return `<span class="ai-flag" data-flag-page="${esc(pageId)}" data-flag-key="${esc(key)}">` +
    (done ? '<span class="ai-flag-done" role="status">✓ Flagged — thanks</span>'
      : `<button type="button" class="linklike ai-flag-btn" aria-expanded="false" title="Report a problem with ${esc(label)}">This doesn’t seem right</button>`) +
    '</span>';
}

function issueBlock(it) {
  const s = it.suggestion, d = s.draft;
  const target = d.target_text && ['replace', 'modify', 'remove', 'insert_after'].includes(d.operation) ? d.target_text : '';
  const claims = s.claim_sites.filter(x => x.is_visible_claim).map(x => x.visible_claim_quote);
  const lead = target || claims[0] || '';
  const others = claims.filter(q => !normT(lead).includes(normT(q)) && !normT(q).includes(normT(lead)));
  const label = target ? (d.operation === 'insert_after' ? 'The suggestion adds something after this sentence' : 'The sentence at issue')
    : claims.length ? 'Where the Wikipedia article relies on the study' : 'The study is not used for a visible claim';
  return `<h4>${esc(label)}</h4>
    ${lead ? `<blockquote class="target">${withRefs(lead, it.occurrences)}</blockquote>` : `<p>${esc(s.claim_sites[0]?.note || 'It only appears in a list or reference section.')}</p>`}
    ${others.length ? `<p class="small">Also cited for: ${others.map(q => `“${esc(q.length > 160 ? q.slice(0, 157) + '…' : q)}”`).join(' · ')}</p>` : ''}`;
}

const RESULT = {confirmed: ['✓ Confirmed', 'ok'], contradicted: ['✗ Contradicted', 'bad'], not_in_source: ['✗ Not in the source', 'bad'],
  source_unavailable: ['? Source not obtained', 'warn']};
const RESULT_WORD = {confirmed: 'confirmed', contradicted: 'contradicted', not_in_source: 'not in the source', source_unavailable: 'source not obtained'};

// "Your call": the editorial questions the AI could not settle about the suggestion above.
function yourCallBlock(it) {
  const s = it.suggestion, judge = s.required_checks || [];
  return `${judge.length ? `<h4 id="call-${it.card_id}">Your call on this edit</h4>
    <p class="small">Questions about the suggestion above that the AI could not settle. They are part of the same edit, not separate problems.</p>
    <ul class="tight">${judge.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
    ${s.uncertainties.length ? `<details><summary>What remains uncertain (${s.uncertainties.length})</summary><ul class="tight">${s.uncertainties.map(u => `<li>${esc(u)}</li>`).join('')}</ul></details>` : ''}`;
}

// "What we checked": a count up front; points that need attention are shown, confirmed ones fold away.
function checksBlock(it) {
  const v = it.suggestion.verifications || [];
  if (!v.length) return '';
  const tally = {};
  v.forEach(x => tally[x.result] = (tally[x.result] || 0) + 1);
  const parts = Object.keys(RESULT).filter(k => tally[k]).map(k => `${tally[k]} ${RESULT_WORD[k]}`);
  const point = x => `<li>${x.result !== 'confirmed' ? `<span class="badge ${RESULT[x.result][1]}">${RESULT[x.result][0]}</span> ` : ''}<span class="who">AI:</span> ${esc(x.claim)}
      ${x.quote ? `<blockquote class="excerpt"><span class="who">Quote from ${srcLink(x.source)}</span> ${lvlBadge(x.evidence_level, true)}<br>“${esc(x.quote)}”</blockquote>${truncWarning(x.quote, x.truncated)}`
        : `<span class="small">· ${srcLink(x.source)} ${lvlBadge(x.evidence_level, true)}</span>`}</li>`;
  const off = v.filter(x => x.result !== 'confirmed'), ok = v.filter(x => x.result === 'confirmed');
  return `<h5>What we checked</h5>
    <p class="check-sum"><strong>${v.length} check${v.length > 1 ? 's' : ''}: ${parts.join(', ')}.</strong>
      <span class="small">Each point is the AI's statement, followed by the passage it relies on, quoted from the paper named. The quotes appear word for word in the paper, but the AI may have misread them: check anything your edit will rely on.</span></p>
    ${off.length ? `<ul class="verifs">${off.map(point).join('')}</ul>` : ''}
    ${ok.length ? `<details><summary>${off.length ? 'Show' : 'Show all'} ${ok.length} confirmed point${ok.length > 1 ? 's' : ''}</summary><ul class="verifs">${ok.map(point).join('')}</ul></details>` : ''}`;
}

function evidenceBlock(it) {
  const used = it.suggestion.evidence_used;
  const excerpts = doi => used.filter(e => e.doi.toLowerCase() === doi.toLowerCase() && e.excerpt);
  const row = (role, s, extra) => {
    const ex = excerpts(s.doi);
    return `<tr><th scope="row">${role}</th><td>${esc(s.citation)}<br>${doiLink(s.doi)} ${accessLink(s.doi, true)}${extra || ''}
      ${ex.length ? `<details><summary>Passages quoted from this paper (${ex.length})</summary>${ex.map(e => `<blockquote class="excerpt">“${esc(e.excerpt)}”<br><span class="small"><span class="who">AI's note:</span> ${esc(e.what_it_supports)}</span></blockquote>${truncWarning(e.excerpt, e.truncated)}`).join('')}${aiFlagControl(it.pageid, `${it.card_id}:evidence:${safeKeyPart(s.doi)}`, `the evidence summary for ${s.doi}`)}</details>` : ''}</td>
      <td>${lvlBadge(s.evidence_level)}</td></tr>`;
  };
  const known = [it.original.doi, ...it.replications.map(r => r.doi)].map(x => x.toLowerCase());
  const extra = used.filter(e => !known.includes(e.doi.toLowerCase()));
  const revs = it.reviews_checked || [];
  const found = revs.filter(r => r.mentions);
  return `<h5>The papers</h5>
    <table class="evidence" data-tour="evidence"><thead><tr><th>Role</th><th>Paper</th><th>What we could read</th></tr></thead><tbody>
    ${row('Original', it.original)}
    ${it.replications.map(r => row('Replication', r, `<br><span class="small">Database label: ${esc(r.flora_outcome)} (screening label, not citable)${r.doi_detected_on_page ? ' · already cited in the Wikipedia article' : ''}</span>`)).join('')}
    </tbody></table>
    ${extra.length ? `<details><summary>Other sources used for this card (${extra.length})</summary><ul class="tight">${extra.map(e => `<li>${srcLink(e.doi)} ${lvlBadge(e.evidence_level, true)} ${esc(e.what_it_supports)}${e.excerpt ? `<blockquote class="excerpt">“${esc(e.excerpt)}”</blockquote>` : ''}</li>`).join('')}</ul></details>` : ''}
    ${revs.length ? `<details><summary>Review articles we checked for the replication: ${found.length} of ${revs.length} cite or mention it</summary><ul class="tight">${revs.map(r => `<li>${esc(r.title)} · ${srcLink(r.doi)} ${lvlBadge(r.evidence_level, true)} · ${!r.mentions ? 'no mention found'
      : r.reference_list_only ? '<strong>cites it</strong> (in its reference list; no passage in the text found)' : '<strong>mentions it</strong>'}${r.mentions && r.snippets?.length ? `<blockquote class="excerpt"><span class="who">Quote from the review:</span><br>“${esc(r.snippets[0])}”</blockquote>` : ''}</li>`).join('')}</ul></details>` : ''}`;
}

// The suggested edit as a pointer (where, what kind of change, which sources), never as article prose:
// contributors write the text themselves from the points below.
const OPERATION = {insert_after: 'Add a sentence after the sentence quoted above', replace: 'Reword the sentence quoted above',
  modify: 'Adjust the sentence quoted above', remove: 'Remove the sentence quoted above'};
function pointerBlock(it) {
  const d = it.suggestion.draft;
  if (!['provided', 'conditional'].includes(d.status)) return '';
  const cites = (d.citations || []).filter(x => x && !/^needs/i.test(x));
  const op = d.target_text && OPERATION[d.operation];
  return `<dl class="edit-kv">${op ? `<dt>What</dt><dd>${esc(op)}</dd>` : ''}<dt>Where</dt><dd>${esc(d.location)}</dd>
    ${cites.length ? `<dt>Cite</dt><dd>${cites.map(srcLink).join('; ')}</dd>` : ''}</dl>`
    + `
    ${d.status === 'conditional' ? '<p class="small">This depends on one of the questions under “Your call on this edit”.</p>' : ''}`;
}

function writingBlock(it) {
  const s = it.suggestion;
  const points = s.content_points.filter(x => !/^needs/i.test(x.source));
  const pointer = pointerBlock(it), isEdit = EDIT_ACTIONS.has(s.proposed_action);
  const head = pointer ? `<h4 id="edit-${it.card_id}">Suggested edit</h4>${pointer}` : '';
  if (!points.length && !s.alternatives.length) return head;
  const unread = points.some(x => x.evidence_level !== 'full_text');
  return `${head}${points.length ? `<h5 class="sub-h">${pointer ? 'Points to cover' : isEdit ? 'Suggested points to cover' : 'Points worth knowing'}</h5>` : ''}
    ${unread ? '<p class="small">Points marked “Abstract only” or “Title and details only” were prepared without the full paper: check them against it.</p>' : ''}
    ${points.length ? `<ul class="tight">${points.map(x => `<li>${esc(x.point)} <span class="small">· ${srcLink(x.source)} ${lvlBadge(x.evidence_level, true)}</span></li>`).join('')}</ul>` : ''}
    ${s.alternatives.length ? `<details ${itemKind(it) === 'none' ? 'open' : ''}><summary>Other problems found and alternative fixes (${s.alternatives.length})</summary><ul class="tight">${s.alternatives.map(a => `<li>${esc(a.action)} <span class="small">${esc(a.when)}</span></li>`).join('')}</ul></details>` : ''}`;
}

function contextBlock(it) {
  const s = it.suggestion, d = s.draft;
  const target = d.target_text && ['replace', 'modify', 'remove', 'insert_after'].includes(d.operation) ? d.target_text : '';
  const lead = target || s.claim_sites.find(x => x.is_visible_claim)?.visible_claim_quote || '';
  const quotes = s.claim_sites.map(x => x.visible_claim_quote);
  return `<details data-tour="surrounding"><summary>Where this study appears in the Wikipedia article (${it.occurrences.length})</summary>
    <p class="small"><mark class="snapshot-hit">Highlighted</mark> text is the Wikipedia snapshot passage; <mark class="focal">[this study]</mark> marks its citation, <mark class="paired">[replication]</mark> a replication's. Rendering is approximate; check the live page.</p>
    ${it.occurrences.map(o => `<h6>Section “${esc(o.section)}”${o.in_comment ? ' (hidden comment, not visible to readers)' : ''}</h6>
      <div class="passage">${highlight(o.paragraph_plain, quotes, lead)}</div>
      <details><summary>Whole section</summary><div class="passage">${highlight(o.section_plain, quotes, lead)}</div></details>`).join('')}</details>`;
}

function provenanceBlock(it) {
  const p = it.provenance, v = it.validation;
  const match = {matched: 'Yes', mismatch: 'No', not_applicable: 'Not applicable', partial: 'Partly', uncertain: 'Uncertain'};
  const covered = {yes: 'Yes', no: 'No', partial: 'Partly', unclear: 'Unclear'};
  return `<details class="provenance"><summary>How this suggestion was made</summary><dl class="kv">
    <dt>AI assessment</dt><dd>${esc(it.suggestion.assessment)}</dd>
    <dt>Does the replication test this claim?</dt><dd>${esc(match[it.suggestion.specific_study_match.status] || 'Uncertain')}: ${esc(it.suggestion.specific_study_match.note)}</dd>
    <dt>Does the Wikipedia article already cover it?</dt><dd>${esc(covered[it.suggestion.existing_acknowledgement.status] || 'Unclear')}: ${esc(it.suggestion.existing_acknowledgement.note)}</dd>
    <dt>Automatic checks</dt><dd>${v.errors.length ? `<span class="bad">${esc(v.errors.join('; '))}</span>` : 'Quotes, sources and numbers match the saved texts. This does not show that the suggestion is right.'}</dd>
    <dt>Status</dt><dd>Prepared with AI${p.finished_at ? ' on ' + esc(p.finished_at.slice(0, 10)) : ''}; not yet checked by people.</dd></dl>
    <p class="ai-flag-row">${aiFlagControl(it.pageid, `${it.card_id}:assessment`, 'the AI assessment')}</p></details>`;
}

const studyName = it => SOURCES[it.original.doi.toLowerCase()]?.label || it.original.short.split(':')[0];

// One study: the decision material first (gist, sentence, suggestion, edit, your call), then the
// material for checking the AI's work, set apart and quieter.
function itemSection(it, i, n) {
  const s = it.suggestion, k = itemKind(it), [label, cls] = kindOf(it);
  const head = `${n > 1 ? `Publication ${i + 1} of ${n}: ` : ''}${it.original.short}`;
  // No-change cards say why up front (#9), so a reader can disagree on sight rather than take the label on trust.
  const bears = it.judgement_basis === 'replication_bears_on_claim';
  const whyNone = k === 'none' || k === 'other' || bears ? `${bears ? '<p class="twoRun"><strong>Judgement call: a replication bears on a claim this Wikipedia article relies on.</strong> The AI suggests no change; weigh its reasons and decide.</p>' : ''}<p class="why-none"><span class="who">Why the AI suggests no change:</span></p><ul class="tight">
      <li><strong>Does the replication test this sentence?</strong> ${esc(s.specific_study_match.note)}</li>
      <li><strong>Does the Wikipedia article already cover it?</strong> ${esc(s.existing_acknowledgement.note)}</li></ul>
      <p class="small">This is the AI's reading. If you think the replication does bear on the sentence, record your own decision below.</p>` : '';
  const more = [whyNone, it.rationale_rest ? `<p>${esc(it.rationale_rest)}</p>` : '',
    it.adds_replication ? '<p class="small">Adds a replication: the suggested edit cites a replication that this Wikipedia article does not cite yet.</p>' : '',
    it.two_run && !it.two_run.agree ? `<p class="twoRun"><strong>Judgement call: two independent AI assessments disagree.</strong> This one suggests “${esc(ACTION[it.two_run.shown.action])}”; the other suggests “${esc(ACTION[it.two_run.other.action])}”: ${esc(it.two_run.other.rationale)}</p>` : '',
    `<p class="small">${esc(SCOPE[s.article_scope] || s.article_scope)}, ${esc(USE[s.citation_function] || s.citation_function)}.${s.edit_strength && s.edit_strength !== 'none' ? ' ' + esc(STRENGTH[s.edit_strength]) + '.' : ''}</p>`].join('');
  const papers = `<p class="papers small"><span class="who">Papers:</span> original ${srcLink(it.original.doi)}${accessLink(it.original.doi)}${it.replications.map(r => ` · replication ${srcLink(r.doi)}${accessLink(r.doi)}`).join('')}</p>`;
  const body = `${papers}${issueBlock(it)}
    <h4>Suggestion</h4>
    <p class="gist"><strong>${esc(actionLabel(it))}</strong> <span class="sep" aria-hidden="true">·</span> ${label === actionLabel(it) ? '' : `<span class="badge ${cls}">${label}</span> <span class="sep" aria-hidden="true">·</span> `}${esc(it.gist || s.rationale)}</p>
    <div class="proposal ${cls}" data-tour="edit">${more}<p class="ai-flag-row">${aiFlagControl(it.pageid, `${it.card_id}:suggestion`, 'this AI suggestion')}</p></div>
    ${writingBlock(it)}${yourCallBlock(it)}
    <div class="checking"><h4>Checking the AI's work</h4>
      ${checksBlock(it)}${evidenceBlock(it)}${contextBlock(it)}${provenanceBlock(it)}</div>`;
  return `<section class="item" id="item-${it.card_id}" aria-labelledby="h-${it.card_id}">
    <details ${k !== 'none' || n === 1 || s.alternatives.length ? 'open' : ''}><summary><h3 class="item-head" id="h-${it.card_id}">${esc(head)}</h3></summary>${body}</details></section>`;
}

// Both card sets in two columns. The second set's element IDs get a prefix so tabs and jump links stay unique;
// its review controls are left out (reviews are recorded once, below, for the article).
const prefixed = q => ({...q, items: q.items.map(it => ({...it, card_id: 'n-' + it.card_id}))});
function cardBody(p) {
  const studies = q => `${overview(q)}${q.items.map((it, i) => itemSection(it, i, q.items.length)).join('')}`;
  const q = COMPARE_BY_ID[p.page_id];
  if (CARDS !== 'compare' || !q) return studies(p);
  return `<div class="cmp"><section class="cmp-col" aria-label="${esc(COMPARE.base_label)}"><p class="cmp-h">${esc(COMPARE.base_label)}</p>${studies(p)}</section>
    <section class="cmp-col cmp-new" aria-label="${esc(COMPARE.label)}"><p class="cmp-h">${esc(COMPARE.label)}</p>${studies(prefixed(q))}</section></div>`;
}

function overview(p) {
  if (p.items.length < 2) return `<p class="overview one"><strong>1 publication to review on this page:</strong> ${esc(p.items[0].original.short)} · ${esc(actionLabel(p.items[0]))}</p>`;
  return `<section class="overview"><h3>${p.items.length} publications to review on this page</h3>
    <p class="small">Each is a paper the Wikipedia article cites that others have tried to replicate. One paper can report several studies; a replication may test only some of them.</p>
    <ol>${p.items.map(it => `<li><a href="#item-${it.card_id}" data-jump="${it.card_id}">${esc(it.original.short)}</a> · ${esc(actionLabel(it))}</li>`).join('')}</ol></section>`;
}

function otherFixesBlock(p) {
  if (!p.adjacent.length) return '';
  return `<section class="other-fixes" id="other-fixes"><h3>Other problems spotted on this page</h3>
    <p class="small">Unrelated to the replication question. The AI checked each against the article text; check it yourself before acting.</p>
    <ul class="tight">${p.adjacent.map(x => `<li><blockquote class="target small-q">${esc(x.sentence)}</blockquote>${esc(x.issue)} <strong>Suggested:</strong> ${esc(x.suggested_action)}</li>`).join('')}</ul>
    <p class="ai-flag-row">${aiFlagControl(p.page_id, 'page:adjacent', 'other problems spotted on this page')}</p></section>`;
}

// Whether the active reviewer (or browser, in local-only mode) has a saved review for this page (#10).
function hasSavedReview(id) {
  if (ledgerGet(id)?.updated_at) return true;
  const mine = Store.shared ? Store.me()?.public_id : null;
  return !!mine && Store.forPage(id).reviews.some(r => r.public_id === mine);
}

// Form values: an unsaved draft wins over the saved record.
function decisionBlock(p, rec, draft) {
  const f = draft || rec;
  const hasSaved = hasSavedReview(p.page_id);
  return `<section class="ledger" id="record" data-tour="record" aria-labelledby="record-h"><h3 id="record-h">Record your review</h3>
    ${Store.shared ? `<p class="small">Your review is kept in this browser and shared with the group when you save it${Store.me() ? '' : '. Sign in or get a reviewer ID under “Your reviews” before saving'}.</p>`
    : '<p class="small proto-note">Prototype limitation: reviews are saved only in this browser until shared storage is added. Export them to keep a copy.</p>'}
    <p class="small">Make any edit on Wikipedia itself (<a href="${esc(p.page.live_url)}" target="_blank" rel="noopener">open the article ↗</a>), then record here what you did.
      What you enter is kept as a draft as you go.</p>
    ${p.items.map((it, i) => `<fieldset><legend>${p.items.length > 1 ? `Publication ${i + 1}: ` : 'Your decision: '}${esc(studyName(it))} <span class="small">(suggested: ${esc(actionLabel(it))})</span></legend>
      ${Object.entries(DECISIONS).map(([k, v]) => `<label class="radio"><input type="radio" name="dec-${it.card_id}" value="${k}" ${f.items?.[it.card_id] === k ? 'checked' : ''}> ${esc(v)}</label>`).join('')}</fieldset>`).join('')}
    ${p.adjacent.length ? `<label class="radio"><input type="checkbox" id="l-other" ${f.other_fix_done ? 'checked' : ''}> I dealt with the other problem(s) spotted on this page</label>` : ''}
    <label for="l-useful">Was this card useful?</label>
    <select id="l-useful"><option value="">–</option>${['useful', 'partly useful', 'not useful', 'misleading'].map(v => `<option ${f.draft_usefulness === v ? 'selected' : ''}>${v}</option>`).join('')}</select>
    <label for="l-notes">Notes (reasons, sources you checked, what you plan to write)</label>
    <textarea id="l-notes">${esc(f.notes || '')}</textarea>
    <p id="l-hint" class="small warntext" hidden></p>
    <div class="row"><button type="button" id="l-done" class="primary">Save and mark done</button>
    <button type="button" id="l-review">Save for a second pass</button>
    <button type="button" id="l-open" class="primary" hidden>Save review</button>
    <button type="button" id="l-clear" title="${hasSaved ? 'Go back to your saved review' : 'Clear the decisions and notes on this card'}">${hasSaved ? 'Discard changes' : 'Clear form'}</button>
    <button type="button" id="l-delete" class="danger" ${hasSaved ? '' : 'hidden'} title="Remove your saved review from this card">Delete saved review</button>
    <span id="l-status" class="small" role="status">${statusText(rec, draft)}</span></div>
    <p class="small" id="l-explain">Mark it done if the work on this article is finished. A second pass means someone else will check your work or finish it${Store.shared ? ' (the card appears under “Second pass”)' : ''}. Say in the notes what is left.</p></section>`;
}
const stamp = t => esc((t || '').slice(0, 16).replace('T', ' '));
function statusText(rec, draft) {
  if (draft) return `Draft kept ${stamp(draft.saved_at)}: not counted as reviewed until you save it.`;
  return rec.updated_at ? `Saved ${stamp(rec.updated_at)}${rec.outcome ? ` · ${OUTCOME[rec.outcome].toLowerCase()}` : ''}` : 'Not saved yet';
}

const baseRec = p => ({page_id: p.page_id, page_title: p.page.title, reviewed_revision_id: p.page.frozen_revid, items: {}});

// Sticky bar: the card title (once the heading has scrolled away) and jump links to the parts of the card.
function cardBar(p) {
  // Several publications: the overview box below the title links to each, so the bar does not repeat them.
  const links = p.items.length > 1 ? []
    : [[`edit-${p.items[0].card_id}`, 'Suggested edit'], [`call-${p.items[0].card_id}`, 'Your call']]
      .filter(([id]) => p.items[0].suggestion && (id.startsWith('edit-') ? ['provided', 'conditional'].includes(p.items[0].suggestion.draft.status)
        : (p.items[0].suggestion.required_checks || []).length));
  if (p.adjacent.length) links.push(['other-fixes', 'Other problems']);
  return `<div class="card-bar" id="card-bar"><button type="button" class="back" id="back">← List</button><span class="card-bar-title" aria-hidden="true">${esc(p.page.title)}</span>
    <nav aria-label="On this card">${links.map(([id, l]) => `<a href="#${id}" data-to="${id}">${esc(l)}</a>`).join('')}
      <button type="button" class="linklike tour-replay" id="replay-tour" title="Walk through the sections of this card">Card tour</button>
      <a href="#record" data-to="record" class="to-record">Record your review ↓</a></nav></div>`;
}

function formState(p) {
  return {items: Object.fromEntries(p.items.map(it => [it.card_id, document.querySelector(`input[name="dec-${it.card_id}"]:checked`)?.value || ''])
      .filter(([, v]) => v)),
    other_fix_done: document.getElementById('l-other')?.checked || false,
    draft_usefulness: document.getElementById('l-useful').value, notes: document.getElementById('l-notes').value};
}
function fillForm(p, f) {
  p.items.forEach(it => document.querySelectorAll(`input[name="dec-${it.card_id}"]`).forEach(i => { i.checked = f.items?.[it.card_id] === i.value; }));
  const other = document.getElementById('l-other');
  if (other) other.checked = !!f.other_fix_done;
  document.getElementById('l-useful').value = f.draft_usefulness || '';
  document.getElementById('l-notes').value = f.notes || '';
}
const sameForm = (a, b) => JSON.stringify(a.items || {}) === JSON.stringify(b.items || {}) && !!a.other_fix_done === !!b.other_fix_done
  && (a.draft_usefulness || '') === (b.draft_usefulness || '') && (a.notes || '') === (b.notes || '');

let NOTES_TIMER = null;
let PENDING_TOUR = false;
function show(id, focus) {
  CardTour.stop(false);
  ACTIVE = id;
  const p = PAGES.find(x => x.page_id === id), pg = p.page, lc = p.live_check, rec = ledgerGet(id) || baseRec(p), fl = flags(p);
  history.replaceState(null, '', '#' + id);
  document.getElementById('layout').classList.add('has-card');
  const detail = document.getElementById('detail');
  detail.innerHTML = `
    ${cardBar(p)}
    <h2 id="card-title" tabindex="-1">${esc(pg.title)}</h2>
    <div class="links"><span class="links-l">Wikipedia:</span> <a href="${esc(pg.live_url)}" target="_blank" rel="noopener">Open article</a>
      <a href="${esc(pg.talk_url)}" target="_blank" rel="noopener">Talk page</a>
      <a href="${esc(pg.diff_url)}" target="_blank" rel="noopener">Changes since this snapshot</a>
      <a href="${esc(pg.frozen_url)}" target="_blank" rel="noopener">Snapshot version</a></div>
    ${Store.shared ? '<div class="claimbar" id="claimbar"></div>' : ''}
    <div class="revbar ${lc.changed_since_frozen ? 'warn' : ''}" id="revbar">
      <span id="rev-msg">${lc.changed_since_frozen ? `⚠ The article has been edited since this snapshot (${esc(pg.frozen_timestamp.slice(0, 10))}). Check the changes before acting.`
        : `Snapshot from ${esc(pg.frozen_timestamp.slice(0, 10))}; unchanged when last checked (${esc((lc.checked_at || '').slice(0, 10))}).`}</span>
      <button type="button" id="l-check">Check now</button></div>
    ${fl.blp ? '<p class="care-note">Living person: findings are about studies, not people. Follow <a href="https://en.wikipedia.org/wiki/Wikipedia:Biographies_of_living_persons" target="_blank" rel="noopener">WP:BLP</a> and do not imply misconduct.</p>' : ''}
    ${fl.medrs ? '<p class="care-note">Health or medical content: single studies and replications are usually not enough (<a href="https://en.wikipedia.org/wiki/Wikipedia:Identifying_reliable_sources_(medicine)" target="_blank" rel="noopener">WP:MEDRS</a>).</p>' : ''}
    ${cardBody(p)}${otherFixesBlock(p)}${Store.shared ? '<section class="group" id="group" aria-labelledby="group-h"></section>' : ''}${decisionBlock(p, rec, draftGet(id))}`;
  // Scroll within the card pane on desktop, the page on mobile; open a folded study before jumping into it.
  detail.scrollTop = 0;
  const jump = target => {
    const el = document.getElementById(target);
    if (!el) return;
    el.closest('details')?.setAttribute('open', '');
    el.querySelector?.('details')?.setAttribute('open', '');
    el.scrollIntoView({behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start'});
  };
  detail.querySelectorAll('[data-to]').forEach(a => a.onclick = e => { e.preventDefault(); jump(a.dataset.to); });
  detail.querySelectorAll('[data-jump]').forEach(a => a.onclick = e => { e.preventDefault(); jump('item-' + a.dataset.jump); });
  const bar = document.getElementById('card-bar');
  if ('IntersectionObserver' in window) {
    new IntersectionObserver(([e]) => bar.classList.toggle('stuck', !e.isIntersecting), {root: matchMedia('(max-width: 1100px)').matches ? null : detail})
      .observe(document.getElementById('card-title'));
  }

  document.getElementById('back').onclick = () => { CardTour.stop(false); document.getElementById('layout').classList.remove('has-card'); document.querySelector(`.card-btn[data-id="${id}"]`)?.focus(); };
  document.getElementById('replay-tour')?.addEventListener('click', () => CardTour.start(true));
  // Autosave: every change to the form is kept as a draft; a draft equal to the saved record is dropped.
  clearTimeout(NOTES_TIMER);  // a notes autosave pending from the previous drawing of a card must not fire
  // The form belongs to the reviewer ID it was drawn for. If the ID changed since (another tab), redraw
  // instead of keeping a draft or saving, so one person's form is never stored or sent as another's.
  const drawnFor = LS;
  const stale = () => { if (drawnFor === Store.ns() + 'page:') return false; setNamespace(); paintIdentity(); reshow(); return true; };
  const syncFormControls = () => {
    const saved = hasSavedReview(id);
    const clr = document.getElementById('l-clear'), del = document.getElementById('l-delete');
    if (clr) {
      clr.textContent = saved ? 'Discard changes' : 'Clear form';
      clr.title = saved ? 'Go back to your saved review' : 'Clear the decisions and notes on this card';
    }
    if (del) del.hidden = !saved;
  };
  const keepDraft = () => {
    if (stale()) return;
    const f = formState(p), saved = ledgerGet(id) || baseRec(p);
    const same = sameForm(f, saved);
    draftPut(id, same ? null : {...f, saved_at: new Date().toISOString()});
    document.getElementById('l-status').textContent = statusText(saved, draftGet(id)).replace(/&amp;/g, '&');
    renderList();
  };
  // With no final decision (only "needs more checking" or "skip"), a save leaves the card open: one plain button.
  const syncButtons = () => {
    const f = formState(p), final = hasFinal(f) || !Object.keys(f.items).length;
    ['l-done', 'l-review'].forEach(b => { document.getElementById(b).hidden = !final; });
    document.getElementById('l-open').hidden = final;
  };
  syncButtons();
  syncFormControls();
  const form = document.getElementById('record');
  form.addEventListener('change', e => { if (!e.target.closest('button')) { keepDraft(); syncButtons(); } });
  document.getElementById('l-notes').addEventListener('input', () => { clearTimeout(NOTES_TIMER); NOTES_TIMER = setTimeout(keepDraft, 600); });
  const save = async outcome => {
    clearTimeout(NOTES_TIMER);
    if (stale()) return;
    if (Store.shared && !Store.me()) {  // shared reviews need a reviewer ID, so others can see who did the work (#10)
      keepDraft();
      document.getElementById('l-status').textContent = 'Sign in or get a reviewer ID under “Your reviews”, then save. Your answers are kept as a draft.';
      return openMine();
    }
    const f = formState(p), notes = f.notes.trim();
    if (!hasFinal(f)) outcome = null;
    const missing = p.items.filter(it => !f.items[it.card_id]).length;
    // A reason is required only when a decision departs from that study's suggestion.
    const disagrees = p.items.some(it => {
      const d = f.items[it.card_id], k = itemKind(it);
      if (k === 'judgement' || k === 'optional') return false;  // either answer is fine without a reason
      const expected = k === 'edit' ? ['edit', 'talk'] : ['no_change'];
      return d && d !== 'skip' && !expected.includes(d);
    });
    const [why, toNotes] = outcome && missing ? [`Choose a decision for ${missing === 1 ? 'the remaining publication' : `all ${missing} remaining publications`} first.`, false]
      : outcome === 'done' && Object.values(f.items).includes('later') ? ['A publication is marked “Needs more checking first”: save for a second pass instead, or change that decision.', false]
      : disagrees && !notes ? ['You disagreed with a suggestion: please add a short reason in the notes.', true]
      : outcome === 'review' && !notes ? ['What should the second pass check or finish? Say so in the notes.', true] : ['', false];
    const hint = document.getElementById('l-hint');
    hint.textContent = why; hint.hidden = !why;
    if (why) { keepDraft(); if (toNotes) document.getElementById('l-notes').focus(); return; }
    const r = {...(ledgerGet(id) || baseRec(p)), ...f, reviewer: Store.me()?.initials || document.getElementById('reviewer').value, updated_at: new Date().toISOString()};
    if (outcome) r.outcome = outcome; else delete r.outcome;
    ledgerPut(id, r);
    draftPut(id, null);
    syncFormControls();
    const said = outcome === 'done' ? 'Saved and marked done.' : outcome === 'review' ? 'Saved for a second pass.'
      : missing ? `Saved. Choose a decision for ${missing === 1 ? 'the remaining publication' : `all ${missing} remaining publications`} to mark the card as reviewed.`
      : 'Saved. No publication has a final decision, so the card stays open for others.';
    const status = document.getElementById('l-status');
    status.textContent = said;
    renderList();
    if (!Store.shared) return;
    status.textContent = said + ' Sharing…';
    const sent = await Store.push(id, r);
    await Store.refresh();
    if (ACTIVE !== id) return;
    status.textContent = said + (sent.ok ? ' Shared with the group.'
      : ` Kept in this browser; not shared yet (${sent.error}). It will be sent next time.`);
    syncFormControls();
    renderAll();
  };
  document.getElementById('l-done').onclick = () => save('done');
  document.getElementById('l-review').onclick = () => save('review');
  document.getElementById('l-open').onclick = () => save(null);
  // Clear the form (nothing saved yet) or go back to the saved review; Delete saved review removes a saved review.
  document.getElementById('l-clear').onclick = () => {
    clearTimeout(NOTES_TIMER);
    if (stale()) return;
    const saved = ledgerGet(id) || baseRec(p);
    if (!sameForm(formState(p), saved) && !confirm(saved.updated_at ? 'Discard your unsaved changes and go back to your saved review?'
      : 'Clear your decisions and notes on this card?')) return;
    fillForm(p, saved);
    draftPut(id, null);
    document.getElementById('l-hint').hidden = true;
    syncButtons();
    syncFormControls();
    document.getElementById('l-status').textContent = statusText(saved, null);
    renderList();
  };
  // Delete a saved review from both shared storage and this browser (#10).
  document.getElementById('l-delete').onclick = async () => {
    clearTimeout(NOTES_TIMER);
    if (stale()) return;
    if (!hasSavedReview(id)) return;
    const msg = Store.shared
      ? 'Delete your saved review for this article? This removes it from your browser and from the shared group progress.'
      : 'Delete your saved review for this article?';
    if (!confirm(msg)) return;
    const btn = document.getElementById('l-delete'), status = document.getElementById('l-status');
    btn.disabled = true;
    if (Store.shared) {
      if (!Store.me()) { btn.disabled = false; return openMine(); }
      status.textContent = 'Deleting saved review…';
      const res = await Store.deleteReview(id);
      if (!res.ok) {
        btn.disabled = false;
        status.textContent = `Could not delete the saved review (${res.error}).`;
        return;
      }
      await Store.refresh();
    } else {
      lsSet(LS + id, null);
      draftPut(id, null);
    }
    if (ACTIVE !== id) return;
    btn.disabled = false;
    fillForm(p, baseRec(p));
    document.getElementById('l-hint').hidden = true;
    syncButtons();
    syncFormControls();
    status.textContent = 'Saved review deleted.';
    renderAll();
  };
  // The snapshot check runs whenever a card is opened; the button repeats it. The result is kept with a
  // saved review (not a new record) so exports show which version the reviewer last saw.
  const checkLive = async () => {
    const msg = document.getElementById('rev-msg');
    msg.textContent = 'Checking Wikipedia for changes since this snapshot…';
    try {
      const resp = await fetch(`https://en.wikipedia.org/w/api.php?action=query&prop=revisions&pageids=${pg.pageid}&rvprop=ids|timestamp&format=json&formatversion=2&origin=*`);
      const rev = (await resp.json()).query.pages[0].revisions[0];
      const same = String(rev.revid) === String(pg.frozen_revid);
      if (ACTIVE !== id) return null;
      if (ledgerGet(id)) ledgerPut(id, {...ledgerGet(id), live_revision_checked: rev.revid, live_checked_at: new Date().toISOString()});
      document.getElementById('revbar').className = 'revbar ' + (same ? 'okbar' : 'warn');
      msg.textContent = same ? '✓ Unchanged: the live article is the version this card describes.'
        : `⚠ Edited on ${rev.timestamp.slice(0, 10)}. Open "Changes since this snapshot" to see whether the issue is still there.`;
      return !same;
    } catch (e) {
      if (ACTIVE === id) msg.textContent = 'Could not reach Wikipedia: ' + e;
      return null;
    }
  };
  document.getElementById('l-check').onclick = checkLive;
  paintGroup(p);
  renderList();
  if (focus) document.getElementById('card-title').focus({preventScroll: true});
  checkLive();
  // Auto-open the first-card tour once, unless ?welcome=0 or the welcome modal is open (#23).
  if (lsGet(TOUR_KEY) !== '1' && new URLSearchParams(location.search).get('welcome') !== '0') {
    if (document.getElementById('welcome').hidden) requestAnimationFrame(() => CardTour.start(false));
    else PENDING_TOUR = true;
  }
}

// ---------- group progress on a card ----------
const ago = t => { const m = Math.round((Date.now() - Date.parse(t)) / 60000);
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 48 * 60 ? `${Math.round(m / 60)} h ago` : `on ${t.slice(0, 10)}`; };
const decisionsText = (p, r) => p.items.map(it => (p.items.length > 1 ? `${studyName(it)}: ` : '') + (DECISIONS[r.record.items?.[it.card_id]] || 'no decision yet')).join('; ');
function openMine(focusId) {
  const m = document.getElementById('mine-menu');
  // After this click has finished bubbling, so the close-on-outside-click handler does not shut it again.
  setTimeout(() => { m.open = true; document.getElementById(focusId || 'sid-id')?.focus(); }, 0);
}
// The "I'm reviewing this now" toggle and the group section; repainted when the shared store changes.
function paintGroup(p) {
  if (!Store.shared || ACTIVE !== p.page_id) return;
  const g = groupState(p), bar = document.getElementById('claimbar'), sec = document.getElementById('group');
  if (!bar || !sec) return;
  const others = g.claims.filter(c => c.public_id !== g.mine);
  bar.innerHTML = `<button type="button" id="claim" aria-pressed="${g.claimedByMe}" class="${g.claimedByMe ? 'on' : ''}">${g.claimedByMe ? '✓ You are reviewing this' : 'I’m reviewing this now'}</button>
    <span class="small">${others.length ? `${esc(names(others))} ${others.length > 1 ? 'are' : 'is'} reviewing it (since ${esc(ago(others[0].started_at))}).`
      : g.claimedByMe ? 'Others see this article as under review until you save your review or switch this off.' : 'Mark the article so others know you are working on it.'}</span>${stateBadge(g)}`;
  document.getElementById('claim').onclick = async () => {
    if (!Store.me()) return openMine();
    const r = await Store.claim(p.page_id, !g.claimedByMe);
    if (!r.ok) bar.querySelector('.small').textContent = 'Could not reach the shared store: ' + r.error;
    await Store.refresh(); renderAll();
  };
  const l = g.latest, byMe = l && l.public_id === g.mine, who = l && (byMe ? 'you' : esc(l.initials));
  const line = g.state === 'done' ? `<strong>Done</strong>: marked by ${who} ${esc(ago(l.updated_at))}. The work on this article counts as finished.
      If you disagree, record your own review below and save it for a second pass.`
    : g.state === 'review' ? `<strong>Second pass</strong> asked for by ${who} ${esc(ago(l.updated_at))}. ${byMe ? 'Someone else can pick it up; if you settle it yourself, save again and mark it done.'
      : 'Read their notes, check or finish the work on Wikipedia, then record your review below: mark it done, or save it for another second pass.'}`
    : 'Nobody has marked this article done or saved it for a second pass yet.';
  sec.innerHTML = `<h3 id="group-h">Group progress</h3><p>${line}</p>
    ${g.reviews.length ? `<h4>Saved reviews, newest first</h4><ul class="tight group-reviews">${newest(g.reviews).map(r => `<li><strong>${r.public_id === g.mine ? 'You' : esc(r.initials)}</strong>
      (${esc(ago(r.updated_at))}): ${esc(decisionsText(p, r))}${OUTCOME[r.record.outcome] ? ` · <strong>${OUTCOME[r.record.outcome].toLowerCase()}</strong>` : ''}${r.record.draft_usefulness ? ` · card ${esc(r.record.draft_usefulness)}` : ''}
      ${r.record.notes ? `<blockquote class="small-q">${esc(r.record.notes)}</blockquote>` : ''}</li>`).join('')}</ul>` : ''}`;
  const hasSaved = hasSavedReview(p.page_id);
  const del = document.getElementById('l-delete'), clr = document.getElementById('l-clear');
  if (del) del.hidden = !hasSaved;
  if (clr) {
    clr.textContent = hasSaved ? 'Discard changes' : 'Clear form';
    clr.title = hasSaved ? 'Go back to your saved review' : 'Clear the decisions and notes on this card';
  }
}
function renderAll() {
  renderList();
  const p = PAGES.find(x => x.page_id === ACTIVE);
  if (p) paintGroup(p);
}

// ---------- ledger export ----------
const EXPORT_KEY = 'flora-en-edit-proto:last-export';
function updateLedgerCount() {
  const drafts = PAGES.filter(hasDraft).length;
  const done = PAGES.filter(reviewed).length;
  document.getElementById('mine-n').textContent = `${done} of ${PAGES.length}`;
  document.getElementById('ledger-count').innerHTML = `<strong>${done} of ${PAGES.length}</strong> articles reviewed` +
    (drafts ? ` · <span class="badge draft">${drafts} with a draft</span>` : '');
  // Remind people to export once they have saved work that no export contains yet.
  const last = lsGet(EXPORT_KEY) || '';
  const fresh = PAGES.map(p => ledgerGet(p.page_id)).filter(r => r?.updated_at && r.updated_at > last).length;
  const el = document.getElementById('export-reminder');
  el.hidden = !fresh;
  document.getElementById('mine-menu').classList.toggle('unexported', !!fresh);
  el.textContent = `${fresh} saved review${fresh > 1 ? 's are' : ' is'} not in an export yet. Reviews stay only in this browser: export them to keep a copy or share them.`;
  if (Store.shared) {  // the shared store replaces the export reminder; warn only about reviews not sent yet
    // Signed out, every review saved here is unshared (it has no reviewer ID yet).
    const unsent = Store.me() ? Store.pending().length : PAGES.filter(p => ledgerGet(p.page_id)?.updated_at).length;
    el.hidden = !unsent;
    document.getElementById('mine-menu').classList.toggle('unexported', !!unsent);
    el.innerHTML = `${unsent} saved review${unsent > 1 ? 's are' : ' is'} kept in this browser but not shared yet` +
      (Store.me() ? `. <button type="button" class="linklike" id="retry-sync">Try again</button>` : ': sign in to share.');
    document.getElementById('retry-sync')?.addEventListener('click', syncNow);
  }
}
// ---------- identity (shared store only) ----------
function paintIdentity() {
  if (!Store.shared) return;
  const box = document.getElementById('mine-id'), who = Store.me();
  box.hidden = false;
  document.getElementById('initials-label').hidden = true;
  box.innerHTML = (Store.demo ? '<p class="small warntext">Demo mode: shared reviews are pretend and stay in this browser.</p>' : '') + (who
    ? `<p class="small">Signed in as <strong class="rid">${esc(who.reviewer_id)}</strong>. Keep this ID: it is how you sign in on another device.
        Others see only your initials. <button type="button" class="linklike" id="sign-out">Sign out</button></p>` +
      (anonRecords().length ? `<p class="small">${anonRecords().length} review${anonRecords().length > 1 ? 's' : ''} in this browser
        ${anonRecords().length > 1 ? 'were' : 'was'} saved without a reviewer ID. If you wrote ${anonRecords().length > 1 ? 'them' : 'it'}:
        <button type="button" id="adopt">Share as ${esc(who.reviewer_id)}</button></p>` : '')
    : `<form id="sign-in" class="id-form"><label class="small" for="sid-id">Your reviewer ID</label>
        <span class="row"><input id="sid-id" placeholder="e.g. BS#1312" autocomplete="username" maxlength="9"><button type="submit">Sign in</button></span></form>
      <details class="new-id"><summary class="small">New here? Get a reviewer ID</summary>
      <form id="register" class="id-form"><span class="row"><label class="small">Initials <input id="reg-ini" maxlength="4" size="4" required></label>
        <label class="small">Number <input id="reg-num" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" size="4" placeholder="any"></label></span>
        <label class="small" for="reg-email">Email (optional, so the organisers can remind you of your ID)</label>
        <input id="reg-email" type="email" autocomplete="email">
        <button type="submit">Get my ID</button></form></details>`) + '<p class="small warntext" id="id-msg" role="status"></p>';
  const msg = t => { document.getElementById('id-msg').textContent = t; };
  document.getElementById('sign-out')?.addEventListener('click', () => { Store.signOut(); setNamespace(); paintIdentity(); reshow(); });
  document.getElementById('adopt')?.addEventListener('click', adopt);
  document.getElementById('sign-in')?.addEventListener('submit', async e => {
    e.preventDefault(); msg('Signing in…');
    const r = await Store.signIn(document.getElementById('sid-id').value);
    if (!r.ok) return msg(r.error);
    await afterSignIn();
  });
  document.getElementById('register')?.addEventListener('submit', async e => {
    e.preventDefault(); msg('Creating your ID…');
    const r = await Store.register(document.getElementById('reg-ini').value, document.getElementById('reg-email').value, document.getElementById('reg-num').value);
    if (!r.ok) return msg('Could not create an ID: ' + r.error);
    await afterSignIn();
  });
}
// After signing in: bring this reviewer's shared records into this browser (newer copy wins), send
// anything saved here that the shared store does not have yet, and repaint.
async function afterSignIn() {
  setNamespace();
  // The records go into the namespace of the reviewer who signed in, named explicitly: another tab may
  // change the sign-in (and this tab's LS) while the request is out.
  const who = Store.me(), into = who && Store.nsFor(who) + 'page:', r = await Store.mine();
  if (!who || Store.me()?.public_id !== who.public_id) return;
  if (r.ok) for (const rec of r.v || []) {
    let here = null; try { here = JSON.parse(lsGet(into + rec.page_id)); } catch { /* none */ }
    if (PAGES.some(x => x.page_id === rec.page_id) && (!here || (here.updated_at || '') < rec.updated_at)) lsSet(into + rec.page_id, JSON.stringify(rec));
  }
  await syncNow();
  paintIdentity();
  reshow();
}
// Records saved without a reviewer ID: shared only when their author says so, then moved to that ID.
function anonRecords() {
  if (!Store.me()) return [];
  return PAGES.map(p => { try { return JSON.parse(lsGet(ANON + p.page_id)); } catch { return null; } }).filter(r => r?.updated_at);
}
async function adopt() {
  for (const rec of anonRecords()) {
    const here = ledgerGet(rec.page_id);
    if (!here || (here.updated_at || '') < rec.updated_at) {
      const r = {...rec, reviewer: Store.me().initials, updated_at: new Date().toISOString()};
      ledgerPut(rec.page_id, r);
      Store.queue(rec.page_id, r);
    }
    if (!draftGet(rec.page_id) && lsGet(ANON + rec.page_id + ':draft')) lsSet(LS + rec.page_id + ':draft', lsGet(ANON + rec.page_id + ':draft'));
    lsSet(ANON + rec.page_id, null); lsSet(ANON + rec.page_id + ':draft', null);
  }
  await syncNow();
  paintIdentity();
  reshow();
}
function reshow() {
  const p = PAGES.find(x => x.page_id === ACTIVE);
  if (p) show(p.page_id, false); else renderAll();
}
// Signing in or out in another tab changes the ID here too: switch records and redraw.
window.addEventListener('storage', e => {
  if (!Store.shared || e.key !== Store.meKey) return;
  setNamespace(); paintIdentity(); reshow();
  Store.refresh().then(renderAll);
});
async function syncNow() {
  if (Store.shared) { await Store.flush(); await Store.flushFlags(); await Store.refresh(); }
  renderAll();
}
function markExported() { lsSet(EXPORT_KEY, new Date().toISOString()); updateLedgerCount(); }
function download(name, text, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], {type}));
  a.download = name; a.click();
}
function ledgerRows() {
  const rows = [];
  for (const p of PAGES) {
    const r = ledgerGet(p.page_id);
    if (!r?.items) continue;
    for (const it of p.items) {
      const d = r.items[it.card_id];
      if (!d) continue;
      rows.push({page_id: p.page_id, page_title: p.page.title, card_id: it.card_id, study: it.original.short,
        reviewed_revision_id: r.reviewed_revision_id, live_revision_checked: r.live_revision_checked || '',
        stale_revision: r.live_revision_checked ? String(r.live_revision_checked) !== String(p.page.frozen_revid) : 'unchecked',
        decision: d, decision_label: DECISIONS[d], queue_decision: DECISION_QUEUE[d],
        other_fix_done: r.other_fix_done || false, card_usefulness: r.draft_usefulness || '', reviewer: r.reviewer || '',
        updated_at: r.updated_at, ai_suggested_action: it.suggestion.proposed_action, notes: r.notes || ''});
    }
  }
  return rows;
}

// ---------- welcome ----------
let STEP = 0;
function showStep(i) {
  const steps = [...document.querySelectorAll('#welcome .step')], last = steps.length - 1;
  STEP = Math.max(0, Math.min(i, last));
  steps.forEach((s, k) => s.hidden = k !== STEP);
  document.getElementById('step-count').textContent = `Step ${STEP + 1} of ${steps.length}`;
  document.getElementById('step-back').hidden = STEP === 0;
  document.getElementById('step-next').textContent = STEP === last ? 'Start reviewing' : 'Next';
  document.getElementById('welcome-close').hidden = STEP === last;
  document.querySelector('#welcome .modal-box').scrollTop = 0;
}
function openWelcome() {
  CardTour.stop(false);
  const m = document.getElementById('welcome');
  document.getElementById('welcome-hide').checked = lsGet(WELCOME_KEY) === '1';
  m.hidden = false;
  showStep(0);
  document.getElementById('step-next').focus({preventScroll: true});
}
function closeWelcome() {
  lsSet(WELCOME_KEY, document.getElementById('welcome-hide').checked ? '1' : '0');
  document.getElementById('welcome').hidden = true;
  if (PENDING_TOUR && ACTIVE) {
    PENDING_TOUR = false;
    requestAnimationFrame(() => CardTour.start(false));
    return;
  }
  document.getElementById('open-help').focus();
}

// ---------- inline "This doesn't seem right" popover (#24) ----------
(function wireAiFlags() {
  const closeAll = () => {
    document.querySelectorAll('.ai-flag-pop').forEach(p => {
      const btn = p.closest('.ai-flag')?.querySelector('.ai-flag-btn');
      if (btn) btn.setAttribute('aria-expanded', 'false');
      p.remove();
    });
  };
  document.addEventListener('click', e => {
    const cancel = e.target.closest('.ai-flag-cancel');
    if (cancel) {
      const box = cancel.closest('.ai-flag');
      closeAll();
      box?.querySelector('.ai-flag-btn')?.focus();
      return;
    }
    const btn = e.target.closest('.ai-flag-btn');
    if (!btn) return;
    const box = btn.closest('.ai-flag');
    const existing = box.querySelector('.ai-flag-pop');
    if (existing) { closeAll(); return; }
    closeAll();
    btn.setAttribute('aria-expanded', 'true');
    const form = document.createElement('form');
    form.className = 'ai-flag-pop';
    form.innerHTML = `<input type="text" class="ai-flag-note" maxlength="500" placeholder="Optional note: what seems wrong?" aria-label="Optional note on what seems wrong">` +
      `<span class="ai-flag-actions"><button type="submit" class="primary">Submit</button>` +
      `<button type="button" class="linklike small ai-flag-cancel">Cancel</button></span>`;
    box.append(form);
    form.querySelector('.ai-flag-note').focus();
  });
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;
    const pop = document.querySelector('.ai-flag-pop');
    if (!pop) return;
    const btn = pop.closest('.ai-flag')?.querySelector('.ai-flag-btn');
    closeAll();
    btn?.focus();
  });
  document.addEventListener('submit', async e => {
    const form = e.target.closest('.ai-flag-pop');
    if (!form) return;
    e.preventDefault();
    const box = form.closest('.ai-flag');
    const pageId = box.dataset.flagPage, key = box.dataset.flagKey;
    const note = form.querySelector('.ai-flag-note').value;
    const sub = form.querySelector('button[type="submit"]');
    sub.disabled = true; sub.textContent = 'Sending…';
    const r = await Store.flagAI(pageId, key, note);
    if (!box.isConnected) return;
    const label = r.synced ? '✓ Flagged — thanks'
      : r.ok ? '✓ Flagged — thanks (saved in this browser)'
      : '✓ Flagged — thanks (kept locally; will sync when connected)';
    box.innerHTML = `<span class="ai-flag-done" role="status">${label}</span>`;
  });
})();

// ---------- first-card interactive spotlight/popover tour (#23) ----------
const CardTour = (() => {
  const STEPS = [
    {key: 'evidence', title: 'Evidence from the papers',
      body: 'Compare the Wikipedia sentence on the left with what the original and replication papers found on the right. Use the Papers and Details & AI review tabs to inspect all quotes, free-copy padlocks and AI checks.'},
    {key: 'surrounding', title: 'Surrounding text',
      body: 'Expand this fold to read the surrounding Wikipedia paragraph and whole section. The snapshot passage is highlighted so you can spot it immediately.'},
    {key: 'edit', title: 'Suggested edit & AI interpretation',
      body: 'Read the AI’s recommendation — where a change could go and which sources to cite (write any Wikipedia text in your own words). If any AI note looks wrong, use “This doesn’t seem right” to flag it.'},
    {key: 'record', title: 'Record your review',
      body: 'After checking the sources (and making any edit on Wikipedia in another tab), record your decision here and save it as done or for a second pass.'},
  ];
  let idx = 0, steps = [], els = null, active = false;
  const findTarget = key => {
    const det = document.getElementById('detail');
    if (!det) return null;
    return det.querySelector(`[data-tour="${key}"]`);
  };
  const prepareTarget = el => {
    // Open ancestor folds (not the surrounding-text fold itself) and activate hidden tab panels.
    for (let d = el.parentElement?.closest('details'); d; d = d.parentElement?.closest('details')) d.open = true;
    const panel = el.closest('[data-panel]');
    if (panel?.hidden) {
      const [cid, tab] = panel.dataset.panel.split(':');
      if (typeof selectTab === 'function') selectTab(cid, tab, false);
    }
  };
  const position = () => {
    if (!active || !els) return;
    const cur = steps[idx], el = cur?.el;
    if (!el || !el.isConnected) { stop(false); return; }
    const r = el.getBoundingClientRect();
    const bar = document.getElementById('card-bar'), barBottom = bar ? bar.getBoundingClientRect().bottom : 0;
    const vw = window.innerWidth, vh = window.innerHeight, pad = 6;
    const minTop = Math.max(8, Math.min(vh - 80, barBottom + 4));
    const top = Math.max(minTop, Math.min(vh - 40, r.top - pad));
    const left = Math.max(8, Math.min(vw - 40, r.left - pad));
    const right = Math.max(left + 32, Math.min(vw - 8, r.right + pad));
    const bottom = Math.max(top + 32, Math.min(vh - 8, r.bottom + pad));
    Object.assign(els.spot.style, {top: top + 'px', left: left + 'px', width: (right - left) + 'px', height: (bottom - top) + 'px'});
    const pop = els.pop;
    pop.style.top = '0px'; pop.style.left = '0px';
    const pr = pop.getBoundingClientRect(), gap = 12;
    let pTop;
    if (vh - bottom >= pr.height + gap + 8) pTop = bottom + gap;
    else if (top - minTop >= pr.height + gap) pTop = top - pr.height - gap;
    else pTop = Math.max(minTop, vh - pr.height - 12);
    const pLeft = Math.max(12, Math.min(vw - pr.width - 12, left));
    pop.style.top = Math.round(pTop) + 'px';
    pop.style.left = Math.round(pLeft) + 'px';
  };
  const onKey = e => { if (e.key === 'Escape') stop(true); };
  const render = () => {
    const cur = steps[idx], last = idx === steps.length - 1;
    prepareTarget(cur.el);
    cur.el.scrollIntoView({behavior: 'instant', block: 'start', inline: 'nearest'});
    const det = document.getElementById('detail'), bar = document.getElementById('card-bar');
    const barH = (bar ? bar.offsetHeight : 48) + 12;
    if (det && getComputedStyle(det).overflowY === 'auto') det.scrollTop = Math.max(0, det.scrollTop - barH);
    else window.scrollBy(0, -barH);
    els.pop.innerHTML = `<div class="tour-head"><span class="small">Card tour · Step ${idx + 1} of ${steps.length}</span>` +
      `<button type="button" class="tour-x" aria-label="Close card tour">✕</button></div>` +
      `<h3 class="tour-title">${esc(cur.title)}</h3><p class="tour-body">${esc(cur.body)}</p>` +
      `<div class="tour-actions"><button type="button" class="linklike small tour-skip">Skip</button>` +
      `<span class="row">${idx > 0 ? '<button type="button" class="tour-prev">Back</button>' : ''}` +
      `<button type="button" class="primary tour-next">${last ? 'Done' : 'Next'}</button></span></div>`;
    els.pop.querySelector('.tour-x').onclick = () => stop(true);
    els.pop.querySelector('.tour-skip').onclick = () => stop(true);
    els.pop.querySelector('.tour-prev')?.addEventListener('click', () => { idx--; render(); });
    els.pop.querySelector('.tour-next').onclick = () => last ? stop(true) : (idx++, render());
    requestAnimationFrame(() => { position(); els?.pop.querySelector('.tour-next')?.focus({preventScroll: true}); });
  };
  function stop(markDone = true) {
    if (markDone) lsSet(TOUR_KEY, '1');
    active = false;
    window.removeEventListener('resize', position);
    document.removeEventListener('scroll', position, true);
    document.removeEventListener('keydown', onKey);
    if (els) { els.back.remove(); els.spot.remove(); els.pop.remove(); els = null; }
  }
  function start(replay = false) {
    if (!ACTIVE) return;
    if (!replay && lsGet(TOUR_KEY) === '1') return;
    stop(false);
    steps = STEPS.map(s => ({...s, el: findTarget(s.key)})).filter(s => s.el);
    if (!steps.length) return;
    idx = 0; active = true;
    const back = document.createElement('div'); back.className = 'tour-backdrop'; back.onclick = () => stop(true);
    const spot = document.createElement('div'); spot.className = 'tour-spot'; spot.setAttribute('aria-hidden', 'true');
    const pop = document.createElement('div'); pop.className = 'tour-pop'; pop.setAttribute('role', 'dialog');
    pop.setAttribute('aria-label', 'Card tour');
    document.body.append(back, spot, pop);
    els = {back, spot, pop};
    window.addEventListener('resize', position);
    document.addEventListener('scroll', position, true);
    document.addEventListener('keydown', onKey);
    render();
  }
  return {start, stop, isActive: () => active};
})();

// ---------- help panel: stays open beside the card while you review ----------
let GUIDE_LOADED = false;
function buildHelp() {
  // "How this works" reuses the walkthrough's steps, one after another, with headings a level down.
  document.getElementById('help-how').innerHTML = [...document.querySelectorAll('#welcome .step')].map(st => {
    const c = st.cloneNode(true);
    c.hidden = false;
    c.removeAttribute('class');
    c.querySelectorAll('[id]').forEach(x => x.removeAttribute('id'));
    c.querySelectorAll('h3').forEach(h => h.outerHTML = `<h4>${h.innerHTML}</h4>`);
    c.querySelectorAll('h2').forEach(h => h.outerHTML = `<h3>${h.innerHTML}</h3>`);
    return c.outerHTML;
  }).join('') + '<p class="small"><button type="button" class="linklike" id="help-replay-tour">Replay the interactive card tour</button></p>';
  document.getElementById('help-replay-tour')?.addEventListener('click', () => {
    if (!ACTIVE && PAGES.length) show(PAGES[0].page_id, false);
    closeHelp();
    requestAnimationFrame(() => CardTour.start(true));
  });
}
async function loadGuide() {
  if (GUIDE_LOADED) return true;
  const box = document.getElementById('help-guide');
  try {
    const doc = new DOMParser().parseFromString(await (await fetch('guide.html')).text(), 'text/html');
    const prose = doc.querySelector('.prose');
    // Demote headings a level, keeping their ids so links can land on a section.
    const demote = (from, to) => prose.querySelectorAll(from).forEach(h => h.outerHTML = `<${to}${h.id ? ` id="${h.id}"` : ''}>${h.innerHTML}</${to}>`);
    demote('h4', 'h5'); demote('h3', 'h4'); demote('h2', 'h3');
    prose.querySelectorAll('a[href]').forEach(a => { a.target = '_blank'; a.rel = 'noopener'; });
    box.innerHTML = prose.innerHTML + '<p class="small"><a href="guide.html" target="_blank" rel="noopener">Open the workflow in its own tab ↗</a></p>';
    GUIDE_LOADED = true;
    return true;
  } catch (e) {
    box.innerHTML = '<p><a href="guide.html" target="_blank" rel="noopener">Open the contributor workflow in a new tab ↗</a></p>';
  }
}
function helpTab(which) {
  ['how', 'guide'].forEach(k => {
    const on = k === which, tab = document.getElementById('tab-' + k);
    tab.setAttribute('aria-selected', on);
    tab.tabIndex = on ? 0 : -1;
    document.getElementById('help-' + k).hidden = !on;
  });
  if (which === 'guide') loadGuide();
}
// Opens the panel on a tab; with `anchor`, scrolls to that heading (else to the top), so a "Why?"
// link always lands on its answer rather than wherever the panel was left.
async function openHelp(which = 'how', anchor = '') {
  document.getElementById('help-panel').hidden = false;
  document.body.classList.add('help-open');
  document.getElementById('open-help').setAttribute('aria-expanded', 'true');
  helpTab(which);
  document.getElementById('tab-' + which).focus();
  const box = document.getElementById('help-' + which);
  if (which === 'guide') await loadGuide();
  const target = anchor && box.querySelector('#' + CSS.escape(anchor));
  if (target) {
    box.scrollTop = target.offsetTop - box.offsetTop - 8;
    target.classList.add('flash');
    setTimeout(() => target.classList.remove('flash'), 1800);
  } else box.scrollTop = 0;
}
function closeHelp() {
  document.getElementById('help-panel').hidden = true;
  document.body.classList.remove('help-open');
  document.getElementById('open-help').setAttribute('aria-expanded', 'false');
  document.getElementById('open-help').focus();
}

function cardSetSwitch() {
  const n = COMPARE.pages.length, bar = document.createElement('nav');
  bar.className = 'layout-switch cards-switch';
  bar.setAttribute('aria-label', 'Card set');
  const opts = {current: COMPARE.base_label, new: `${COMPARE.label} (${n} articles)`, compare: `Side by side (${n} articles)`};
  const href = k => { const u = new URLSearchParams(location.search); k === 'current' ? u.delete('cards') : u.set('cards', k); u.set('welcome', '0'); return '?' + u; };
  bar.innerHTML = '<span>Cards:</span>' + Object.entries(opts).map(([k, l]) => `<a href="${href(k)}" ${k === CARDS ? 'aria-current="true"' : ''}>${esc(l)}</a>`).join('');
  bar.addEventListener('click', e => { const a = e.target.closest('a'); if (a) { e.preventDefault(); location.href = a.getAttribute('href') + location.hash; } });
  const layoutBar = document.querySelector('.layout-switch');
  if (layoutBar) layoutBar.after(bar); else document.body.prepend(bar);
  document.body.classList.add('cards-' + CARDS);
}

async function init() {
  DATA = await (await fetch('data/suggestions.json')).json();
  PAGES = DATA.pages;
  SOURCES = DATA.sources || {};
  try { const r = await fetch('data/suggestions-compare.json'); COMPARE = r.ok ? await r.json() : null; } catch { COMPARE = null; }
  if (COMPARE) {
    COMPARE.pages.forEach(q => { COMPARE_BY_ID[q.page_id] = q; });
    if (CARDS === 'new') PAGES = COMPARE.pages;
    if (CARDS === 'compare') PAGES = PAGES.filter(p => COMPARE_BY_ID[p.page_id]);
    cardSetSwitch();
  }
  PAGES.sort((a, b) => (pageRepl(a) && KORDER[pageKind(a)] < 2 ? 0 : 1) - (pageRepl(b) && KORDER[pageKind(b)] < 2 ? 0 : 1) || KORDER[pageKind(a)] - KORDER[pageKind(b)] || a.page.title.localeCompare(b.page.title));
  if (Store.demo) Demo.init(PAGES.slice(0, 4));
  PAGES.forEach(p => p.search = [p.page.title, ...p.items.flatMap(it => [it.original.short, it.original.citation,
    it.suggestion.rationale, ...it.occurrences.map(o => o.paragraph_plain)])].join(' ').toLowerCase());
  const rv = document.getElementById('reviewer');
  rv.value = lsGet('flora-en-edit-proto:reviewer') || '';
  rv.onchange = e => lsSet('flora-en-edit-proto:reviewer', e.target.value);
  document.getElementById('q').addEventListener('input', renderList);
  // Filters start folded away on every screen size; the button says how many are on.
  const setFilters = on => {
    document.getElementById('layout').classList.toggle('show-filters', on);
    document.getElementById('filters').hidden = !on;
    document.getElementById('toggle-filters').setAttribute('aria-expanded', on);
  };
  document.getElementById('toggle-filters').onclick = () => setFilters(document.getElementById('filters').hidden);
  document.getElementById('close-filters').onclick = () => { setFilters(false); document.getElementById('toggle-filters').focus(); };
  document.getElementById('clear-filters').onclick = clearFilters;
  if (Store.shared) document.getElementById('welcome-storage').innerHTML = '<strong>Your reviews are shared with the group.</strong> ' +
    'Under “Your reviews”, at the top right, get a reviewer ID (your initials and four digits, such as BS#1312) or sign in with the one ' +
    'you have. What you type is kept as a draft in this browser; when you save, mark the card done or save it for a second pass, and it then appears under “Second pass” for someone else to check or finish.';
  buildHelp();  // after the line above: the help panel copies the walkthrough
  document.getElementById('open-help').onclick = () => document.getElementById('help-panel').hidden ? openHelp() : closeHelp();
  document.getElementById('help-close').onclick = closeHelp;
  document.getElementById('tab-how').onclick = () => helpTab('how');
  document.getElementById('tab-guide').onclick = () => helpTab('guide');
  document.querySelector('.help-tabs').addEventListener('keydown', e => {
    if (!['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
    const next = document.getElementById('tab-how').getAttribute('aria-selected') === 'true' ? 'guide' : 'how';
    helpTab(next); document.getElementById('tab-' + next).focus();
  });
  document.getElementById('help-panel').addEventListener('keydown', e => { if (e.key === 'Escape') closeHelp(); });
  document.querySelectorAll('[data-open-help]').forEach(b => b.onclick = () => openHelp(b.dataset.openHelp || 'how', b.dataset.anchor || ''));
  const mine = document.getElementById('mine-menu');
  mine.addEventListener('toggle', () => mine.classList.toggle('to-left',
    mine.getBoundingClientRect().left + mine.querySelector('.mine-panel').offsetWidth > document.documentElement.clientWidth - 8));
  document.querySelectorAll('.top .menu').forEach(menu => {
    document.addEventListener('click', e => { if (menu.open && e.target.isConnected && !menu.contains(e.target)) menu.open = false; });  // a button the menu just replaced is not outside
    menu.addEventListener('keydown', e => { if (e.key === 'Escape') { menu.open = false; menu.querySelector('summary').focus(); } });
  });
  document.getElementById('welcome-close').onclick = closeWelcome;
  document.getElementById('step-back').onclick = () => showStep(STEP - 1);
  document.getElementById('step-next').onclick = () => STEP === document.querySelectorAll('#welcome .step').length - 1 ? closeWelcome() : showStep(STEP + 1);
  document.getElementById('welcome').addEventListener('keydown', e => { if (e.key === 'Escape') closeWelcome(); });
  document.getElementById('export-json').onclick = () => { download('flora-en-ledger.json', JSON.stringify({exported_at: new Date().toISOString(), build: DATA.build_id,
    pages: PAGES.map(p => ledgerGet(p.page_id)).filter(Boolean)}, null, 2), 'application/json'); markExported(); };
  document.getElementById('export-csv').onclick = () => {
    const rows = ledgerRows();
    const cols = ['page_id', 'page_title', 'card_id', 'study', 'reviewed_revision_id', 'live_revision_checked', 'stale_revision', 'decision', 'decision_label', 'queue_decision', 'other_fix_done', 'card_usefulness', 'reviewer', 'updated_at', 'ai_suggested_action', 'notes'];
    const q = v => '"' + String(v ?? '').replace(/"/g, '""') + '"';
    download('flora-en-ledger.csv', [cols.join(',')].concat(rows.map(r => cols.map(k => q(r[k])).join(','))).join('\n'), 'text/csv');
    markExported();
  };
  document.getElementById('import-json').onchange = async e => {
    const obj = JSON.parse(await e.target.files[0].text());
    let n = 0, skipped = 0;
    for (const r of obj.pages || []) {
      const p = PAGES.find(x => x.page_id === r.page_id);
      if (!p || String(r.reviewed_revision_id) !== String(p.page.frozen_revid)) { skipped++; continue; }
      ledgerPut(r.page_id, r); n++;
      if (Store.shared) Store.queue(r.page_id, r);
    }
    document.getElementById('summary').textContent = `Imported ${n} page reviews; skipped ${skipped} for unknown pages or a different article version.` +
      (Store.shared ? (Store.me() ? ' They are shared under your reviewer ID.' : ' Sign in to share them.') : '');
    syncNow();
  };
  if (Store.shared) {
    paintIdentity();
    // Draw the page at once; group status fills in when the shared store answers (a paused or slow
    // project must not hold up the cards).
    Store.refresh().then(() => Store.me() && Store.flush()).then(() => Store.flushFlags()).then(() => Store.refresh()).then(renderAll);
    setInterval(() => { if (document.visibilityState === 'visible') Store.refresh().then(renderAll); }, 60000);
  }
  buildSegments(); buildFilters(); renderList();
  // ?welcome=0 suppresses the first-visit screen (used for automated screenshots).
  if (lsGet(WELCOME_KEY) !== '1' && new URLSearchParams(location.search).get('welcome') !== '0') openWelcome();
  const h = location.hash.slice(1);
  if (h && PAGES.some(p => p.page_id === h)) { SEGMENT = 'all'; buildSegments(); show(h, false); }
}
init();
