'use strict';
// Review cards UI: one card per Wikipedia article, one section per cited FLoRA study.
// Read-only with respect to Wikipedia: the only Wikipedia call is a revision-ID lookup
// when a card is opened. Reviews stay in localStorage and, when configured, sync via store.js.
const ANON = Store.prefix + 'page:';
let LS = Store.ns() + 'page:';
const setNamespace = () => { LS = Store.ns() + 'page:'; };

// Plain-language labels for the model's controlled vocabulary.
const ACTION = {
  no_change: 'No change needed', contextualise: 'Add missing context', narrow_claim: 'Make the claim more precise',
  replace_source: 'Replace the source', upgrade_source: 'Add a better source',
  remove_unsupported_claim: 'Remove an unsupported claim', remove_citation: 'Remove a citation',
  talk_page: 'Discuss on the talk page', defer: 'Needs more checking'
};
const EDIT_ACTIONS = new Set(['contextualise', 'narrow_claim', 'replace_source', 'upgrade_source',
  'remove_unsupported_claim', 'remove_citation', 'talk_page']);
const SCOPE = {
  paper: 'Article about this study', effect: 'Article about this effect', effect_section: 'Section about this effect',
  broad_topic: 'Broad topic article', biography_history: 'Biography or history', incidental: 'Passing mention',
  list_or_bibliography: 'List or bibliography entry'
};
const LEVEL = {
  full_text: 'Full text read', abstract: 'Abstract only',
  metadata_only: 'Title & details only', needs_source: 'Source still to find'
};
const DECISIONS = {
  edit: 'Edited article', talk: 'Posted on talk page',
  no_change: 'No change needed', later: 'Needs more checking', skip: 'Skip'
};
const DECISION_QUEUE = {edit: 'retain', talk: 'retain', no_change: 'drop', later: 'defer', skip: 'defer'};
const KIND = {
  edit: ['Edit suggested', 'edit'], judgement: ['Judgement call', 'warn'],
  optional: ['Optional', 'info'], other: ['No change', 'none'], none: ['No change', 'none']
};
const TIER = {likely_no_change: ['Likely no change', 'none'], already_covered: ['Already covered', 'none']};
const RESULT = {
  confirmed: ['✓ Confirmed', 'ok'], contradicted: ['✗ Contradicted', 'bad'],
  not_in_source: ['✗ Not in source', 'bad'], source_unavailable: ['? Source unavailable', 'warn']
};
const OPERATION = {
  insert_after: 'Add after quoted sentence', replace: 'Reword quoted sentence',
  modify: 'Adjust quoted sentence', remove: 'Remove quoted sentence'
};
const USEFULNESS = [['useful', 'Useful'], ['partly useful', 'Partly useful'], ['not useful', 'Not useful'], ['misleading', 'Misleading']];

let DATA = null, PAGES = [], ACTIVE = null, SEGMENT = 'all', ONLY_REPL = true, SOURCES = {};
const CARDS = new URLSearchParams(location.search).get('cards') || 'current';
let COMPARE = null, COMPARE_BY_ID = {};
const filters = {};

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const doiLink = d => d && !/^needs/i.test(d) ? `<a href="https://doi.org/${esc(d)}" target="_blank" rel="noopener">doi:${esc(d)}</a>` : '';
function srcLink(d) {
  if (!d || /^needs/i.test(d)) return '';
  d = d.replace(/^doi:/i, '').trim();
  const s = SOURCES[d.toLowerCase()];
  return s ? `<a href="https://doi.org/${esc(d)}" target="_blank" rel="noopener" title="${esc(s.citation)}">${esc(s.label)}</a>` : doiLink(d);
}
const UNLOCK = '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true" focusable="false"><path d="M4.5 7V5a3.5 3.5 0 0 1 6.8-1.2" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/><rect x="2.5" y="7" width="11" height="8" rx="1.6" fill="currentColor"/></svg>';
function accessLink(d, text) {
  d = (d || '').replace(/^doi:/i, '').trim();
  const a = SOURCES[d.toLowerCase()]?.access;
  if (!a || !(a.url || a.kind === 'publisher' || a.kind === 'bronze')) return '';
  const pub = !a.url, label = a.kind === 'publisher' ? 'Free at publisher' : a.label;
  return `<a class="oa ${a.kind === 'bronze' ? 'oa-bronze' : pub ? 'oa-gold' : 'oa-green'}" href="${esc(pub ? 'https://doi.org/' + d : a.url)}" target="_blank" rel="noopener" title="${esc(label)}" aria-label="${esc(label)}">${UNLOCK}${text ? `<span>${esc(label)}</span>` : ''}</a>`;
}
const lvlBadge = (l, quiet) => quiet && l === 'full_text' ? '' : `<span class="lvl ${l === 'full_text' ? '' : l === 'abstract' ? 'abs' : 'thin'}">${esc(LEVEL[l] || l)}</span>`;

function itemKind(it) { return it.kind || (EDIT_ACTIONS.has(it.suggestion.proposed_action) ? 'edit' : 'none'); }
const kindOf = it => (itemKind(it) === 'none' && TIER[it.no_change_tier]) || KIND[itemKind(it)];
const refFixes = it => it.reference_fixes || [];
const actionLabel = it => it.suggestion.proposed_action === 'no_change' && refFixes(it).length ? 'Correct the reference'
  : it.judgement_basis === 'replication_bears_on_claim' || it.no_change_tier ? 'AI suggests no change' : ACTION[it.suggestion.proposed_action];
const KORDER = {edit: 0, judgement: 1, optional: 2, other: 3, none: 4};
function pageKind(p) {
  const ks = p.items.map(itemKind);
  for (const k of ['edit', 'judgement', 'optional']) if (ks.includes(k)) return k;
  if (p.adjacent.length || p.items.some(it => others(it).length)) return 'other';
  return 'none';
}
function pageLabel(p) {
  const k = pageKind(p), tiers = p.items.map(it => it.no_change_tier).filter(Boolean);
  if (!['none', 'other'].includes(k) || !tiers.length) return KIND[k];
  return tiers.every(t => t === 'already_covered') ? TIER.already_covered : TIER.likely_no_change;
}
const pageRepl = p => p.items.some(it => it.adds_replication);
const needsLibrary = p => p.items.some(it => [it.original, ...it.replications].some(s => SOURCES[s.doi.toLowerCase()]?.access?.kind === 'none'));
const flags = p => ({blp: p.items.some(i => i.suggestion.flags.blp), medrs: p.items.some(i => i.suggestion.flags.medrs)});
const studyName = it => SOURCES[it.original.doi.toLowerCase()]?.label || it.original.short.split(':')[0];

// Storage helpers (tolerant of private windows / disabled storage).
function lsGet(k) { try { return localStorage.getItem(k); } catch { return null; } }
function lsSet(k, v) { try { v === null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch { /* not stored */ } }
function ledgerGet(id) { try { return JSON.parse(lsGet(LS + id)) || null; } catch { return null; } }
function ledgerPut(id, rec) { lsSet(LS + id, JSON.stringify(rec)); }
function ledgerDel(id) { lsSet(LS + id, null); }
function draftGet(id) { try { return JSON.parse(lsGet(LS + id + ':draft')) || null; } catch { return null; } }
function draftPut(id, d) { lsSet(LS + id + ':draft', d ? JSON.stringify(d) : null); }
const reviewed = p => { const r = ledgerGet(p.page_id); return !!r && p.items.every(it => r.items?.[it.card_id]); };
const hasDraft = p => !!draftGet(p.page_id);

// ---------- group progress (shared store only) ----------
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
const stateBadge = g => g.state === 'done' ? ` <span class="badge settled" title="Marked done by ${esc(g.latest.initials)}">✓ Done</span>`
  : g.state === 'review' ? ` <span class="badge asked" title="Second pass requested by ${esc(g.latest.initials)}">Second pass</span>` : '';
function groupBadges(p) {
  if (!Store.shared) return '';
  const g = groupState(p);
  const claim = g.claims.length ? `<span class="badge review" title="Under review">Reviewing: ${esc(names(g.claims))}</span>` : '';
  return claim + stateBadge(g);
}

// ---------- retracted papers (Retraction Watch) ----------
const retracted = p => (p.retractions || []).filter(r => r.kind === 'retraction');
const RETRACTION_VALUES = ['FLoRA study retracted', 'Other cited paper retracted', 'Retraction not marked on page',
  'Withdrawn or replaced version', 'No retracted papers'];
function retractionFacet(p) {
  const r = retracted(p), v = [];
  if (r.some(x => x.role === 'flora')) v.push(RETRACTION_VALUES[0]);
  if (r.some(x => x.role === 'other')) v.push(RETRACTION_VALUES[1]);
  if (r.some(x => !x.marked_on_citation)) v.push(RETRACTION_VALUES[2]);
  if ((p.retractions || []).some(x => x.kind !== 'retraction')) v.push(RETRACTION_VALUES[3]);
  return v.length ? v : [RETRACTION_VALUES[4]];
}
const firstAuthor = a => { const n = (a || '').split(';').filter(Boolean); return n.length ? n[0].trim().split(' ').pop() + (n.length > 2 ? ' et al.' : n.length === 2 ? ' & ' + n[1].trim().split(' ').pop() : '') : 'Unknown'; };
function retractionBlock(p) {
  const rs = p.retractions || [];
  if (!rs.length) return '';
  const row = r => {
    const what = r.kind === 'retraction' ? 'Retracted' : 'Withdrawn or replaced';
    const notice = r.notice_dois.length ? ` (<a href="https://doi.org/${esc(r.notice_dois[0])}" target="_blank" rel="noopener">notice</a>)` : '';
    const mark = r.marked_on_citation ? '<span class="badge none">Marked on the page</span>'
      : '<span class="badge care" title="No {{Retracted}} template or notice DOI found on the page">Not marked on the page</span>';
    return `<li><strong>${r.role === 'flora' ? 'FLoRA study on this card' : 'Other paper cited on this page'}:</strong>
      ${esc(firstAuthor(r.authors))} (${esc(r.year || 'n.d.')}), <a href="https://doi.org/${esc(r.doi)}" target="_blank" rel="noopener">${esc(r.title)}</a>.
      ${what} ${esc(r.retraction_date.slice(0, 4))}${notice}. <span title="${esc(r.reasons.join('; '))}">Reason: ${esc(r.reason_group)}</span>. ${mark}</li>`;
  };
  return `<section class="retract-note" id="retractions" aria-labelledby="retract-h"><h3 id="retract-h">Retracted papers cited on this page</h3>
    <ul class="tight">${rs.map(row).join('')}</ul>
    <p class="small">From the <a href="https://gitlab.com/crossref/retraction-watch-data" target="_blank" rel="noopener">Retraction Watch database</a>. Hover a reason for the full list. A mark on the page does not mean the text no longer relies on the paper; check the sentences it supports.</p></section>`;
}

// ---------- page protection (only protected pages carry p.protection) ----------
const PROTECTION = {
  autoconfirmed: ['Semi-protected', 'Only accounts at least 4 days old with 10 edits can edit it directly. Organisers can ask for the <a href="https://en.wikipedia.org/wiki/Wikipedia:Requests_for_permissions/Confirmed" target="_blank" rel="noopener">confirmed right</a> for new participants.'],
  extendedconfirmed: ['Extended-confirmed protected', 'Only accounts at least 30 days old with 500 edits can edit it directly.'],
  templateeditor: ['Template-protected', 'Only template editors and administrators can edit it directly.'],
  sysop: ['Fully protected', 'Only administrators can edit it directly.']
};
const protectionLabel = p => !p.protection ? '' : p.protection.kind === 'pending_changes' ? 'Pending changes'
  : (PROTECTION[p.protection.level] || [`Protected (${p.protection.level})`])[0];
function protectionNote(p) {
  const pr = p.protection;
  if (!pr) return '';
  const until = pr.expiry && pr.expiry !== 'infinity' ? ` until ${esc(pr.expiry.slice(0, 10))}` : '';
  const checked = ` <span class="small">(checked ${esc(pr.checked_at.slice(0, 10))})</span>`;
  if (pr.kind === 'pending_changes')
    return `<p class="care-note"><strong>Pending changes${until}:</strong> edits by new accounts are saved but shown to readers only after a reviewer accepts them (<a href="https://en.wikipedia.org/wiki/Wikipedia:Pending_changes" target="_blank" rel="noopener">WP:PC</a>).${checked}</p>`;
  const [label, who] = PROTECTION[pr.level] || [`Protected (${esc(pr.level)})`, 'Not every account can edit it directly.'];
  const talk = 'https://en.wikipedia.org/wiki/Talk:' + encodeURIComponent(p.page.title.replace(/ /g, '_'));
  return `<p class="care-note"><strong>${label}${until}:</strong> ${who} Otherwise, propose the change on the <a href="${talk}" target="_blank" rel="noopener">talk page</a> with an <a href="https://en.wikipedia.org/wiki/Wikipedia:Edit_requests" target="_blank" rel="noopener">edit request</a>.${checked}</p>`;
}

// ---------- list, triage controls and filters ----------
const SEGMENTS = [
  ['all', 'All', () => true],
  ['edit', 'Edit', p => pageKind(p) === 'edit'],
  ['judgement', 'Judgement call', p => pageKind(p) === 'judgement'],
  ['optional', 'Optional', p => pageKind(p) === 'optional'],
  ['none', 'No change', p => ['other', 'none'].includes(pageKind(p))]
];
const FACETS = [
  ['mine', 'My progress', p => reviewed(p) ? 'Reviewed' : hasDraft(p) ? 'Draft, not saved' : 'Not reviewed yet', true],
  ...(Store.shared ? [['group', 'Group progress', p => { const g = groupState(p);
    return [GROUP[g.state], g.claims.length && g.state !== 'under_review' && GROUP.under_review].filter(Boolean); }, true, Object.values(GROUP)]] : []),
  ['access', 'Paper access', p => needsLibrary(p) ? 'Some need library access' : 'All free to read', true],
  ['care', 'Extra care', p => [flags(p).blp && 'Living person (BLP)', flags(p).medrs && 'Health / medical (MEDRS)',
    p.live_check.changed_since_frozen && 'Article edited since', p.protection && 'Protected article'].filter(Boolean), true],
  ['retraction', 'Retractions', retractionFacet, true, RETRACTION_VALUES],
  ['scope', 'Article type', p => SCOPE[p.items[0].suggestion.article_scope] || p.items[0].suggestion.article_scope, true],
  ['many', 'Publications on page', p => p.items.length > 1 ? 'Several' : 'One', false],
  ['evidence', 'What AI read', p => [...new Set(p.items.map(i => LEVEL[i.best_evidence]))], false]
];
const facetVals = (p, f) => { const v = f[2](p); return Array.isArray(v) ? v : [v]; };

function buildFilters() {
  const group = f => {
    const counts = {};
    PAGES.forEach(p => facetVals(p, f).forEach(v => counts[v] = (counts[v] || 0) + 1));
    const keys = f[4] ? f[4].filter(v => counts[v]) : Object.keys(counts).sort();
    if (!keys.length) return '';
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
let PROGRESS_SIG = '';
function refreshProgressFacet() {
  const live = FACETS.filter(f => ['mine', 'group'].includes(f[0]));
  const sig = PAGES.map(p => live.map(f => facetVals(p, f).join('+')).join('/')).join('|');
  if (sig !== PROGRESS_SIG) { PROGRESS_SIG = sig; buildFilters(); }
}
const activeFilters = () => Object.values(filters).reduce((n, s) => n + s.size, 0);
function clearFilters() { Object.keys(filters).forEach(k => delete filters[k]); buildFilters(); renderList(); }

function buildSegments() {
  const replCount = PAGES.filter(pageRepl).length;
  const pool = ONLY_REPL ? PAGES.filter(pageRepl) : PAGES;
  const buttons = SEGMENTS.map(([k, label, f]) => {
    const n = pool.filter(f).length;
    if (ONLY_REPL && k !== 'all' && n === 0) return '';
    return `<button type="button" data-seg="${k}" aria-pressed="${SEGMENT === k}">${esc(label)} <span class="n">${n}</span></button>`;
  }).join('');
  const showAllLink = ONLY_REPL && replCount < PAGES.length
    ? `<button type="button" class="linklike small seg-all-link" id="show-all-articles">Show all ${PAGES.length} articles</button>` : '';
  document.getElementById('segments').innerHTML = `
    ${replCount ? `<label class="repl-toggle${ONLY_REPL ? ' on' : ''}"><input type="checkbox" id="only-repl" ${ONLY_REPL ? 'checked' : ''}>
      <span>Adds a replication only</span> <span class="n">${replCount}</span></label>` : ''}
    <div class="seg-row" role="group" aria-label="Filter by suggestion type">${buttons}${showAllLink}</div>`;
  document.getElementById('only-repl')?.addEventListener('change', e => {
    ONLY_REPL = e.target.checked;
    if (ONLY_REPL && !PAGES.filter(pageRepl).some(SEGMENTS.find(s => s[0] === SEGMENT)[2])) SEGMENT = 'all';
    buildSegments(); renderList();
  });
  document.getElementById('show-all-articles')?.addEventListener('click', () => {
    ONLY_REPL = false; SEGMENT = 'all'; buildSegments(); renderList();
  });
  document.querySelectorAll('#segments button[data-seg]').forEach(b => b.onclick = () => {
    SEGMENT = b.dataset.seg; buildSegments(); renderList();
  });
}
function visible() {
  const q = document.getElementById('q').value.trim().toLowerCase();
  const seg = SEGMENTS.find(s => s[0] === SEGMENT)[2];
  return PAGES.filter(p => (!ONLY_REPL || pageRepl(p)) && seg(p)
    && FACETS.every(f => !filters[f[0]]?.size || facetVals(p, f).some(v => filters[f[0]].has(v)))
    && (!q || p.search.includes(q)));
}
function renderList() {
  refreshProgressFacet();
  const list = visible(), nf = activeFilters();
  const tf = document.getElementById('toggle-filters');
  tf.innerHTML = nf ? `Filters <span class="count">${nf}</span>` : 'Filters';
  tf.classList.toggle('on', nf > 0);
  document.getElementById('clear-filters').hidden = !nf;
  document.getElementById('summary').innerHTML = `${list.length} of ${PAGES.length} articles` +
    (nf ? ` · ${nf} filter${nf > 1 ? 's' : ''} <button type="button" class="linklike" id="summary-clear">clear</button>` : '');
  document.getElementById('summary-clear')?.addEventListener('click', clearFilters);
  document.getElementById('cards').innerHTML = list.map(p => {
    const [label, cls] = pageLabel(p), fl = flags(p);
    const studies = p.items.length > 1 ? `${studyName(p.items[0])} + ${p.items.length - 1} more` : p.items[0].original.short;
    const studyTitle = p.items.length > 1 ? p.items.map(i => i.original.short).join('\n') : '';
    return `<li><button type="button" class="card-btn${ACTIVE === p.page_id ? ' active' : ''}" data-id="${p.page_id}" aria-current="${ACTIVE === p.page_id}">
      <span class="t">${esc(p.page.title)}</span>
      <span class="m"${studyTitle ? ` title="${esc(studyTitle)}"` : ''}>${esc(studies)}</span>
      <span class="badges"><span class="badge ${cls}">${label}</span>${CARDS === 'compare' && COMPARE_BY_ID[p.page_id] ? `<span class="badge ${pageLabel(COMPARE_BY_ID[p.page_id])[1]}" title="${esc(COMPARE.label)}">New: ${pageLabel(COMPARE_BY_ID[p.page_id])[0]}</span>` : ''}
      ${!ONLY_REPL && pageRepl(p) ? '<span class="badge repl">Adds a replication</span>' : ''}
      ${fl.blp ? '<span class="badge care">Living person</span>' : ''}${fl.medrs ? '<span class="badge care">Health</span>' : ''}
      ${p.live_check.changed_since_frozen ? '<span class="badge warn">Edited</span>' : ''}
      ${retracted(p).length ? '<span class="badge care" title="Cites a retracted paper">Retracted source</span>' : ''}
      ${p.protection ? `<span class="badge care" title="New accounts cannot edit it directly or their edits wait for review">${esc(protectionLabel(p))}</span>` : ''}
      ${reviewed(p) ? `<span class="badge done">✓ ${Store.shared ? 'You reviewed' : 'Reviewed'}</span>` : ''}${hasDraft(p) ? `<span class="badge draft">${reviewed(p) ? 'Unsaved' : 'Draft'}</span>` : ''}
      ${groupBadges(p)}</span></button></li>`;
  }).join('') || '<li class="small empty-list">No articles match. Try clearing search or filters, or turning off “Adds a replication only”.</li>';
  document.querySelectorAll('.card-btn').forEach(b => b.addEventListener('click', () => show(b.dataset.id, true)));
  updateLedgerCount();
}

// ---------- quote, citation and section helpers ----------
function markRefs(text) {
  return esc(text).replace(/\[FOCAL REF:([^\]]*)\]/g, (_, x) => `<mark class="focal" title="Citation of this study">[this study:${x}]</mark>`)
    .replace(/\[PAIRED REF:([^\]]*)\]/g, (_, x) => `<mark class="paired" title="Citation of a replication">[replication:${x}]</mark>`)
    .replace(/\[ref:([^\]]*)\]/g, '<span class="ref">[ref:$1]</span>');
}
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
// Marks each quote in text. Matching ignores citation markers and runs of whitespace, so a quote that leaves out
// "[FOCAL REF: …]" still finds its sentence; the markers inside a match are still shown.
function highlight(text, quotes) {
  const map = [];  // plain index -> text index
  let plain = '';
  const skip = new Map([...text.matchAll(MARKER)].map(m => [m.index, m[0].length]));
  for (let i = 0; i < text.length; i++) {
    if (skip.has(i)) { i += skip.get(i) - 1; continue; }
    const c = /\s/.test(text[i]) ? ' ' : text[i];
    if (c === ' ' && plain.endsWith(' ')) continue;
    plain += c; map.push(i);
  }
  const spans = [];
  for (const q of quotes) {
    const k = q.replace(MARKER, ' ').replace(/\s+/g, ' ').trim();
    const at = k.length >= 20 ? plain.indexOf(k) : -1;
    if (at < 0) continue;
    const [a, b] = [map[at], map[at + k.length - 1] + 1];
    if (!spans.some(([x, y]) => a < y && x < b)) spans.push([a, b]);
  }
  spans.sort((x, y) => x[0] - y[0]);
  let h = '', last = 0;
  for (const [a, b] of spans) { h += markRefs(text.slice(last, a)) + `<mark class="claim">${markRefs(text.slice(a, b))}</mark>`; last = b; }
  return h + markRefs(text.slice(last));
}
const normT = t => t.toLowerCase().replace(/\s+/g, ' ').trim();
const anchor = s => encodeURIComponent(s.replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, '$1').replace(/'{2,}/g, '').trim().replace(/ /g, '_'))
  .replace(/%3A/g, ':').replace(/%2C/g, ',');
function sectionLabel(o, page, link = true) {
  if (o.section === '(lead)') return 'lead';
  const plain = s => s.replace(/<[^>]+>/g, '').trim(), sec = plain(o.section);
  const sub = (o.section_level || 2) > 2, name = `“${esc(sec)}”`;
  const named = link && page ? `<a href="${esc(page.frozen_url)}#${anchor(sec)}" target="_blank" rel="noopener" title="Open this ${sub ? 'subsection' : 'section'} in the snapshot">${name}</a>` : name;
  return `${sub ? 'subsection' : 'section'} ${named}${sub && o.section_parent ? ` of “${esc(plain(o.section_parent))}”` : ''}`;
}
const origin = (kind, text) => `<p class="origin origin-${kind}"><span>${text}</span></p>`;
// FLoRA lists reproductions (the original data re-analysed) beside replications (new data).
const replKind = (it, r) => r.flora_type === 'reproduction' ? 'Reproduction' : 'Replication';
const roleOf = (it, doi) => {
  if (doi.toLowerCase() === it.original.doi.toLowerCase()) return 'original';
  const r = it.replications.find(x => x.doi.toLowerCase() === doi.toLowerCase());
  return r ? replKind(it, r).toLowerCase() : 'other source';
};
const plainCodes = t => t.replace(/\b(fix|recommended_addition|optional_addition|no_change|narrow_claim|remove_citation|remove_unsupported_claim|replace_source|upgrade_source|contextualise|talk_page|listed_only|already_reported|confirms_claim|named_without_finding|tests_other_claim|reproduction_confirms|not_applicable|edit_strength|proposed_action|scope_or_policy_limit|not_determinable|already_covered|likely_no_change|judgement_call)\b/g, m => m.replace(/_/g, ' '));
const truncTag = t => t ? '<span class="trunc-note" title="This PDF excerpt appears cut off at a line or column break; check the paper directly">excerpt clipped — check paper</span>' : '';
const quoteBox = (q, truncated) => `<blockquote class="excerpt">“${esc(q)}”${truncTag(truncated)}</blockquote>`;

function quotesFor(it, doi) {
  const s = it.suggestion, lc = doi.toLowerCase(), byQuote = new Map();
  // Lead with evidence_used excerpts (the central findings), then add unique paper verification quotes
  // (excluding "Wikipedia article:" checks whose quote is from the Wikipedia page rather than the paper).
  [...s.evidence_used.filter(e => e.doi.toLowerCase() === lc && e.excerpt)
    .map(e => ({ai: e.what_it_supports, quote: e.excerpt, flag: null, truncated: !!e.truncated})),
   ...(s.verifications || []).filter(v => (v.source || '').toLowerCase() === lc && v.quote && !/^Wikipedia article:/i.test(v.claim || ''))
    .map(v => ({ai: v.claim, quote: v.quote, flag: v.result !== 'confirmed' ? RESULT[v.result] : null, truncated: !!v.truncated}))]
    .forEach(x => {
      const q = byQuote.get(x.quote);
      if (q) { q.notes.push(x); q.truncated = q.truncated || x.truncated; }
      else byQuote.set(x.quote, {quote: x.quote, truncated: x.truncated, notes: [x]});
    });
  return [...byQuote.values()];
}
const otherSources = it => {
  const known = [it.original.doi, ...it.replications.map(r => r.doi)].map(x => x.toLowerCase());
  return [...new Set(it.suggestion.evidence_used.map(e => e.doi.toLowerCase()).filter(d => !known.includes(d)))];
};
const allSources = it => [[it.original, 'Original study'], ...it.replications.map(r => [r, replKind(it, r)]),
  ...otherSources(it).map(d => [{doi: d, citation: SOURCES[d]?.citation || d,
    evidence_level: it.suggestion.evidence_used.find(e => e.doi.toLowerCase() === d).evidence_level}, 'Other source'])];
const srcHead = (src, role, lvl) => `<p class="paper-role">${role}: ${srcLink(src.doi)}${accessLink(src.doi)} <span class="src-meta">· ${esc(LEVEL[lvl || src.evidence_level] || 'read')}</span></p>`;

// ---------- "Doesn't seem right" reports on AI text (issue #24) ----------
// A button beside each piece of AI interpretation opens a short form; the report carries the text the reader saw
// (the nearest [data-ai-scope] element) and is sent to the shared store or kept in this browser.
const FLAGGED_KEY = Store.prefix + 'ai-flagged';
const flaggedSet = () => { try { return new Set(JSON.parse(lsGet(FLAGGED_KEY)) || []); } catch { return new Set(); } };
function aiFlag(cardId, target) {
  const sent = flaggedSet().has(`${cardId}|${target}`);
  return `<button type="button" class="flag-ai${sent ? ' sent' : ''}" data-card="${esc(cardId)}" data-flag="${esc(target)}" ${sent ? 'disabled' : 'aria-expanded="false"'}
    title="${sent ? 'You reported this text' : 'Report this AI text as wrong or misleading; reports help us improve the cards'}">${sent ? '⚑ Reported' : '⚑ Doesn’t seem right?'}</button>`;
}
function aiTextOf(scope) {
  const c = scope.cloneNode(true);
  c.querySelectorAll('.flag-ai, .flag-form').forEach(x => x.remove());
  return c.textContent.replace(/\s+/g, ' ').trim();
}
function toggleFlagForm(b) {
  const scope = b.closest('[data-ai-scope]'), open = scope.querySelector(':scope > .flag-form');
  if (open) { open.remove(); b.setAttribute('aria-expanded', 'false'); b.focus(); return; }
  b.setAttribute('aria-expanded', 'true');
  scope.insertAdjacentHTML('beforeend', `<div class="flag-form" role="group" aria-label="Report AI text">
    <label>What seems wrong? <span class="small">(optional)</span><textarea rows="2" maxlength="2000" placeholder="E.g. the replication tested a different claim"></textarea></label>
    <div class="row"><button type="button" class="primary flag-send">Send report</button><button type="button" class="flag-cancel">Cancel</button>
    <span class="small flag-status" role="status"></span></div></div>`);
  scope.querySelector(':scope > .flag-form textarea').focus();
}
async function sendFlag(form) {
  const scope = form.closest('[data-ai-scope]'), b = scope.querySelector('.flag-ai[aria-expanded="true"]'), status = form.querySelector('.flag-status');
  if (!b) return;
  form.querySelectorAll('button').forEach(x => { x.disabled = true; });
  status.textContent = 'Sending…';
  const r = await Store.flag({page_id: ACTIVE, card_id: b.dataset.card, target: b.dataset.flag, ai_text: aiTextOf(scope),
    comment: form.querySelector('textarea').value, build_id: DATA.build_id});
  if (!r.ok) { form.querySelectorAll('button').forEach(x => { x.disabled = false; }); status.textContent = `Not sent (${r.error}). Try again.`; return; }
  lsSet(FLAGGED_KEY, JSON.stringify([...flaggedSet(), `${b.dataset.card}|${b.dataset.flag}`]));
  form.remove();
  b.outerHTML = aiFlag(b.dataset.card, b.dataset.flag).replace('⚑ Reported', '⚑ Reported — thank you');
}
document.addEventListener('click', e => {
  const b = e.target.closest('.flag-ai');
  if (b && !b.disabled) { e.preventDefault(); toggleFlagForm(b); return; }
  const f = e.target.closest('.flag-form');
  if (!f) return;
  if (e.target.closest('.flag-send')) sendFlag(f);
  else if (e.target.closest('.flag-cancel')) { const btn = f.closest('[data-ai-scope]').querySelector('.flag-ai[aria-expanded="true"]'); f.remove(); btn?.setAttribute('aria-expanded', 'false'); btn?.focus(); }
});

// ---------- unified card renderer ----------
function pointerBlock(it) {
  const d = it.suggestion.draft;
  if (!['provided', 'conditional'].includes(d.status)) return '';
  const cites = (d.citations || []).filter(x => x && !/^needs/i.test(x));
  const op = d.target_text && OPERATION[d.operation];
  return `<dl class="edit-kv">${op ? `<dt>What</dt><dd>${esc(op)}</dd>` : ''}<dt>Where</dt><dd>${esc(d.location)}</dd>
    ${cites.length ? `<dt>Cite</dt><dd>${cites.map(srcLink).join('; ')}</dd>` : ''}</dl>`
    + (d.status === 'conditional' ? '<p class="small">Conditional on the open question below.</p>' : '');
}

function pointsBySource(it, points) {
  const groups = {};
  points.forEach(p => (groups[p.source.toLowerCase()] ||= []).push(p));
  return Object.entries(groups).map(([doi, ps]) => `<div class="pgroup">
    <p class="pgroup-h">From ${srcLink(doi)} <span class="small">(${roleOf(it, doi)})</span> ${lvlBadge(ps[0].evidence_level, true)}</p>
    <ul class="tight">${ps.map(p => `<li>${esc(p.point)}</li>`).join('')}</ul></div>`).join('');
}

function planBlock(it) {
  const s = it.suggestion, d = s.draft, k = itemKind(it), [label, cls] = kindOf(it);
  const isPlan = s.proposed_action !== 'defer' && ['provided', 'conditional'].includes(d.status) && k !== 'none' && k !== 'other';
  const points = s.content_points.filter(x => !/^needs/i.test(x.source));
  const bears = it.judgement_basis === 'replication_bears_on_claim';
  return `<div class="plan-box ${cls}" id="edit-${it.card_id}" data-ai-scope>
    <div class="plan-head">
      <div class="plan-title"><strong>${esc(actionLabel(it))}</strong>${label === actionLabel(it) ? '' : ` <span class="badge ${cls}">${label}</span>`}${it.adds_replication ? ' <span class="badge repl">Adds a replication</span>' : ''}</div>
      <span class="plan-tags">${aiFlag(it.card_id, 'suggestion')}<span class="ai-tag">AI draft</span></span>
    </div>
    ${bears ? '<p class="twoRun">A replication bears on this claim, though the AI suggested no change. Weigh the evidence below.</p>' : ''}
    ${refFixes(it).length ? `<div class="ref-fix"><h4>${s.proposed_action === 'no_change' ? 'Fix in the reference' : 'Also fix in the reference'}</h4><ul class="tight">${refFixes(it).map(a => `<li>${esc(a.action)}</li>`).join('')}</ul></div>` : ''}
    <p class="plan-gist">${refFixes(it).length && s.proposed_action === 'no_change' ? '<strong>The cited text itself needs no change.</strong> ' : ''}${esc(it.gist || s.rationale)}</p>
    ${it.rationale_rest ? `<details class="fold"><summary>More reasoning</summary><p>${esc(it.rationale_rest)}</p></details>` : ''}
    ${it.two_run && !it.two_run.agree ? `<p class="twoRun"><strong>Second AI run disagreed:</strong> suggested “${esc(ACTION[it.two_run.other.action])}”. ${esc(it.two_run.other.rationale)}</p>` : ''}
    ${it.two_run && it.two_run.tier_agree === false ? `<p class="twoRun"><strong>Second AI run differed:</strong> ${esc((TIER[it.two_run.other_tier] || ['Judgement call'])[0])}. ${esc(it.two_run.other.rationale)}</p>` : ''}
    ${isPlan ? `${pointerBlock(it)}${points.length ? `<div class="plan-points"><h4>Points to cover</h4>${pointsBySource(it, points)}</div>` : ''}`
      : `<dl class="edit-kv no-change-kv"><dt>Match</dt><dd>${esc(s.specific_study_match.note)}</dd>
         <dt>Coverage</dt><dd>${esc(s.existing_acknowledgement.note)}</dd></dl>
         ${points.length ? `<details class="fold"><summary>Points worth knowing (${points.length})</summary>${pointsBySource(it, points)}</details>` : ''}`}
  </div>`;
}

const others = it => it.suggestion.alternatives.filter(a => a.type !== 'reference_slip');
function decideBlock(it) {
  const s = it.suggestion;
  const checks = (s.required_checks || []).map(x => ({close: false, text: x}));
  if (s.close_call?.flagged && s.close_call.call) checks.push({close: true, text: plainCodes(s.close_call.call)});
  const folds = `${s.uncertainties.length ? `<details class="fold"><summary>Uncertainties (${s.uncertainties.length})</summary><ul class="tight">${s.uncertainties.map(u => `<li>${esc(u)}</li>`).join('')}</ul></details>` : ''}
    ${others(it).length ? `<details class="fold"><summary>Other options (${others(it).length})</summary><ul class="tight">${others(it).map(a => `<li>${esc(a.action)} <span class="small">${esc(a.when)}</span></li>`).join('')}</ul></details>` : ''}`;
  if (!checks.length && !folds.trim()) return '';
  if (!checks.length) return `<div class="extra-folds">${folds}</div>`;
  return `<div class="decide" id="call-${it.card_id}"><h4>Decide before acting</h4>
    <ul class="tight">${checks.map((x, i) => `<li data-ai-scope>${x.close ? '<span class="badge warn">Close call</span> ' : ''}${esc(x.text)} ${aiFlag(it.card_id, `call:${i}`)}</li>`).join('')}</ul>
    ${folds}</div>`;
}

function articleQuote(it) {
  const s = it.suggestion, d = s.draft;
  const target = d.target_text && ['replace', 'modify', 'remove', 'insert_after'].includes(d.operation) ? d.target_text : '';
  const lead = target || s.claim_sites.find(x => x.is_visible_claim)?.visible_claim_quote || '';
  const plain = t => normT(t.replace(/\[(FOCAL REF|PAIRED REF|ref):[^\]]*\]/g, ''));
  const occ = lead ? it.occurrences.find(o => plain(o.paragraph_plain).includes(normT(lead))) : null;
  const quotes = [lead, ...s.claim_sites.map(x => x.visible_claim_quote)].filter(Boolean);
  return `${origin('wiki', `Wikipedia ${esc(it.page?.frozen_timestamp?.slice(0, 10) || '')}${occ ? ` · ${sectionLabel(occ, it.page)}` : ''}`)}
    ${lead ? `<blockquote class="target">${withRefs(lead, it.occurrences)}</blockquote>`
      : `<p>${esc(s.claim_sites[0]?.note || 'The study only appears in a list or reference section.')}</p>`}
    <details class="fold ctx-fold"><summary>Surrounding context (${it.occurrences.length})</summary>
      <p class="small"><mark class="focal">[this study]</mark> · <mark class="paired">[replication]</mark> · <mark class="claim">cited claim</mark></p>
      ${it.occurrences.map(o => `<h6>${sectionLabel(o, it.page).replace(/^./, c => c.toUpperCase())}${o.in_comment ? ' (hidden comment)' : ''}</h6>
        <div class="passage">${highlight(o.paragraph_plain, quotes)}</div>
        <details><summary>Whole section</summary><div class="passage">${highlight(o.section_plain, quotes)}</div></details>`).join('')}
    </details>`;
}

function comparisonTab(it, isPlan) {
  const s = it.suggestion;
  const ev = (src, role) => {
    const qs = quotesFor(it, src.doi);
    const first = qs[0], rest = qs.slice(1);
    return `<div class="desk-src">${srcHead(src, role)}
      ${first ? quoteBox(first.quote, first.truncated) : '<p class="small">No passage quoted from this paper.</p>'}
      ${rest.length ? `<details class="fold"><summary>+ ${rest.length} more quote${rest.length > 1 ? 's' : ''}</summary>${rest.map(q => quoteBox(q.quote, q.truncated)).join('')}</details>` : ''}</div>`;
  };
  return `<div class="desk"><div class="desk-l">${articleQuote(it)}</div>
    <div class="desk-r">${origin('paper', 'Paper evidence')}
      ${isPlan ? `<p class="ai-note desk-match" data-ai-scope><span class="who">Match:</span> ${esc(s.specific_study_match.note)} ${aiFlag(it.card_id, 'match')}</p>` : ''}
      ${ev(it.original, 'Original')}${it.replications.map(r => ev(r, replKind(it, r))).join('')}
    </div></div>`;
}

function sourcesTab(it) {
  const s = it.suggestion, v = s.verifications || [];
  const replExtra = r => r.doi_detected_on_page ? ' · already cited in article' : ' · not yet cited';
  const papers = allSources(it).map(([src, role]) => `<div class="paper paper-wide">
    <p class="paper-role">${role}</p>
    <p>${esc(src.citation)}<br>${doiLink(src.doi)} ${accessLink(src.doi, true)}</p>
    <p class="small">${lvlBadge(src.evidence_level)}${it.replications.includes(src) ? replExtra(src) : ''}</p></div>`).join('');

  const flagged = v.filter(x => x.result !== 'confirmed'), ok = v.filter(x => x.result === 'confirmed');
  const checkRow = x => `<div class="split-row" data-ai-scope>
    <div class="split-ai"><p>${x.result !== 'confirmed' ? `<span class="badge ${RESULT[x.result][1]}">${RESULT[x.result][0]}</span> ` : ''}${esc(x.claim)}</p>
      <p class="small">${srcLink(x.source)}${accessLink(x.source)} ${lvlBadge(x.evidence_level, true)} ${aiFlag(it.card_id, `check:${v.indexOf(x)}`)}</p></div>
    <div class="split-q">${x.quote ? quoteBox(x.quote, x.truncated) : '<p class="small">No passage quoted.</p>'}</div></div>`;
  const checksHead = '<div class="split-h" aria-hidden="true"><span>AI statement</span><span>Quote from paper</span></div>';

  const revs = it.reviews_checked || [], found = revs.filter(r => r.mentions).length;
  const revFold = revs.length ? `<details class="fold"><summary>Reviews checked: ${found} of ${revs.length} cite the replication</summary>
    <p class="small">Searched by first author and year; not exhaustive.</p>
    <ul class="tight">${revs.map(r => `<li>${esc(r.title)} · ${srcLink(r.doi)}${accessLink(r.doi)} ${lvlBadge(r.evidence_level, true)} · ${!r.mentions ? 'no mention found'
      : r.reference_list_only ? 'in reference list only' : '<strong>discussed in text</strong>'}${r.mentions && r.snippets?.length ? quoteBox(r.snippets[0], false) : ''}</li>`).join('')}</ul></details>` : '';

  return `<h4>Sources</h4>${papers}
    ${v.length ? `<h4>Fact checks (${v.length})</h4>
      <p class="small">Quotes are verbatim from the saved paper; verify the AI’s reading.</p>
      ${flagged.length ? `<div class="flag-checks">${checksHead}${flagged.map(checkRow).join('')}</div>` : ''}
      ${ok.length ? `<details class="fold"><summary>Show ${ok.length} confirmed check${ok.length > 1 ? 's' : ''}</summary>${checksHead}${ok.map(checkRow).join('')}</details>` : ''}` : ''}
    ${revFold}`;
}

function methodFold(it) {
  const s = it.suggestion, v = it.validation, p = it.provenance;
  const meta = [p.model, p.finished_at ? p.finished_at.slice(0, 10) : ''].filter(Boolean).join(' · ');
  return `<details class="fold tech-fold"><summary>Technical details</summary><dl class="kv">
    <dt>Full AI assessment</dt><dd data-ai-scope>${esc(s.assessment)} ${aiFlag(it.card_id, 'assessment')}</dd>
    <dt>Automatic checks</dt><dd>${v.errors.length ? `<span class="bad">${esc(v.errors.join('; '))}</span>` : 'Passed (quotes and citations match saved texts).'}</dd>
    ${meta ? `<dt>Generated</dt><dd>${esc(meta)}</dd>` : ''}</dl></details>`;
}

function itemCard(it, i, n) {
  const id = it.card_id, s = it.suggestion, d = s.draft, k = itemKind(it);
  const isPlan = s.proposed_action !== 'defer' && ['provided', 'conditional'].includes(d.status) && k !== 'none' && k !== 'other';
  const vCount = (s.verifications || []).length;
  const flaggedCount = (s.verifications || []).filter(x => x.result !== 'confirmed').length;
  const tab = (t, text, on) => `<button type="button" role="tab" class="ltab" id="tab-${id}-${t}" aria-controls="panel-${id}-${t}" data-tabs="${id}" data-tab="${t}" aria-selected="${on}" tabindex="${on ? 0 : -1}">${text}</button>`;
  const panel = (t, body, on) => `<div class="lpanel" role="tabpanel" id="panel-${id}-${t}" aria-labelledby="tab-${id}-${t}" data-panel="${id}:${t}" ${on ? '' : 'hidden'}>${body}</div>`;
  const papersLine = `<p class="papers small"><span class="who">Papers:</span> original ${srcLink(it.original.doi)}${accessLink(it.original.doi)}${it.replications.map(r => ` · ${replKind(it, r).toLowerCase()} ${srcLink(r.doi)}${accessLink(r.doi)}`).join('')}</p>`;
  const srcTabLabel = `Sources &amp; fact checks${flaggedCount ? ` <span class="badge bad">${flaggedCount} flagged</span>` : vCount ? ` <span class="n">${vCount}</span>` : ''}`;
  const body = `${papersLine}${planBlock(it)}${decideBlock(it)}
    <div class="combo-box" id="ev-${id}"><div class="ltabs" role="tablist" aria-label="Evidence">${tab('cmp', 'Article &amp; key evidence', true)}${tab('sources', srcTabLabel, false)}</div>
      ${panel('cmp', comparisonTab(it, isPlan), true)}${panel('sources', sourcesTab(it), false)}</div>
    ${methodFold(it)}`;
  const head = `${n > 1 ? `Publication ${i + 1} of ${n}: ` : ''}${it.original.short}`;
  if (n === 1) return `<section class="item" id="item-${id}" aria-labelledby="h-${id}"><h3 class="item-head" id="h-${id}">${esc(head)}</h3>${body}</section>`;
  return `<section class="item" id="item-${id}" aria-labelledby="h-${id}"><details ${i === 0 ? 'open' : ''}><summary><h3 class="item-head" id="h-${id}">${esc(head)}</h3></summary>${body}</details></section>`;
}

function selectTab(id, t, focus) {
  document.querySelectorAll(`[data-tabs="${id}"]`).forEach(b => {
    const on = b.dataset.tab === t;
    b.setAttribute('aria-selected', on); b.tabIndex = on ? 0 : -1;
    if (on && focus) b.focus();
  });
  document.querySelectorAll(`[data-panel^="${id}:"]`).forEach(p => { p.hidden = p.dataset.panel !== `${id}:${t}`; });
}
document.addEventListener('click', e => {
  const t = e.target.closest('[data-tab]');
  if (t) { selectTab(t.dataset.tabs, t.dataset.tab, false); return; }
  const a = e.target.closest('[data-to]');
  const target = a && document.getElementById(a.dataset.to);
  const p = target?.closest('[data-panel]');
  if (p?.hidden) { const [id, k] = p.dataset.panel.split(':'); selectTab(id, k, false); }
}, true);
document.addEventListener('keydown', e => {
  const b = e.target.closest?.('.ltab');
  if (!b || !['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
  const tabs = [...document.querySelectorAll(`[data-tabs="${b.dataset.tabs}"]`)], i = tabs.indexOf(b);
  selectTab(b.dataset.tabs, tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length].dataset.tab, true);
});

const prefixed = q => ({...q, items: q.items.map(it => ({...it, card_id: 'n-' + it.card_id}))});
function overview(p) {
  if (p.items.length < 2) return '';
  return `<section class="overview"><h3>${p.items.length} studies on this page</h3>
    <ol>${p.items.map(it => { const [l, c] = kindOf(it); return `<li><a href="#item-${it.card_id}" data-jump="${it.card_id}">${esc(it.original.short)}</a> <span class="badge ${c}">${l}</span></li>`; }).join('')}</ol></section>`;
}
function cardBody(p) {
  const studies = q => `${overview(q)}${q.items.map((it, i) => itemCard(it, i, q.items.length)).join('')}`;
  const q = COMPARE_BY_ID[p.page_id];
  if (CARDS !== 'compare' || !q) return studies(p);
  return `<div class="cmp"><section class="cmp-col" aria-label="${esc(COMPARE.base_label)}"><p class="cmp-h">${esc(COMPARE.base_label)}</p>${studies(p)}</section>
    <section class="cmp-col cmp-new" aria-label="${esc(COMPARE.label)}"><p class="cmp-h">${esc(COMPARE.label)}</p>${studies(prefixed(q))}</section></div>`;
}
function otherFixesBlock(p) {
  if (!p.adjacent.length) return '';
  return `<section class="other-fixes" id="other-fixes"><h3>Other problems spotted on this page</h3>
    <ul class="tight">${p.adjacent.map(x => `<li><blockquote class="target small-q">${esc(x.sentence)}</blockquote>${esc(x.issue)} <strong>Suggested:</strong> ${esc(x.suggested_action)}</li>`).join('')}</ul></section>`;
}

// ---------- review form ----------
function decisionBlock(p, rec, draft) {
  const f = draft || rec;
  const storeNote = Store.shared
    ? (Store.me() ? '' : ' <button type="button" class="linklike" id="form-signin">Sign in to share</button>.')
    : ' Saved locally in this browser — export under Your reviews.';
  return `<section class="ledger" id="record" aria-labelledby="record-h"><h3 id="record-h">Record your review</h3>
    <p class="small">Edit on Wikipedia (<a href="${esc(p.page.live_url)}" target="_blank" rel="noopener">open live article ↗</a>), then log your decision here.${storeNote}</p>
    ${p.items.map((it, i) => `<fieldset><legend>${p.items.length > 1 ? `Publication ${i + 1}: ${esc(studyName(it))}` : 'Decision'}</legend>
      ${Object.entries(DECISIONS).map(([k, v]) => `<label class="radio"><input type="radio" name="dec-${it.card_id}" value="${k}" ${f.items?.[it.card_id] === k ? 'checked' : ''}> ${esc(v)}</label>`).join('')}</fieldset>`).join('')}
    ${p.adjacent.length ? `<label class="radio"><input type="checkbox" id="l-other" ${f.other_fix_done ? 'checked' : ''}> Dealt with the other problem(s) on this page</label>` : ''}
    <div class="ledger-meta">
      <div><label for="l-useful">Card quality (optional)</label>
      <select id="l-useful"><option value="">–</option>${USEFULNESS.map(([val, lbl]) => `<option value="${esc(val)}" ${f.draft_usefulness === val ? 'selected' : ''}>${esc(lbl)}</option>`).join('')}</select></div>
    </div>
    <label for="l-notes">Notes</label>
    <textarea id="l-notes" placeholder="Sources checked, edits made, or what still needs a second pass…">${esc(f.notes || '')}</textarea>
    <p id="l-hint" class="small warntext" hidden></p>
    <div class="row">
      <button type="button" id="l-done" class="primary" title="Work on this article is finished">Save &amp; mark done</button>
      <button type="button" id="l-review" title="Ask someone else to check or finish — say what is left in Notes">Request second pass</button>
      <button type="button" id="l-open" class="primary" hidden>Save review</button>
      <button type="button" id="l-clear" title="${rec.updated_at ? 'Revert to your saved review' : 'Clear decisions and notes'}">${rec.updated_at ? 'Discard changes' : 'Clear'}</button>
      <button type="button" id="l-delete" class="linklike danger" title="Remove your saved review of this article" ${rec.updated_at ? '' : 'hidden'}>Delete review</button>
      <span id="l-status" class="small" role="status">${statusText(rec, draft)}</span></div></section>`;
}
const stamp = t => esc((t || '').slice(0, 16).replace('T', ' '));
function statusText(rec, draft) {
  if (draft) return `Draft kept ${stamp(draft.saved_at)} (unsaved)`;
  return rec.updated_at ? `Saved ${stamp(rec.updated_at)}${rec.outcome ? ` · ${OUTCOME[rec.outcome]}` : ''}` : 'Not saved yet';
}
const baseRec = p => ({page_id: p.page_id, page_title: p.page.title, reviewed_revision_id: p.page.frozen_revid, items: {}});

function cardBar(p) {
  const links = [];
  if (p.items.length === 1) {
    const it = p.items[0], s = it.suggestion;
    links.push([`edit-${it.card_id}`, 'Suggestion']);
    if ((s.required_checks || []).length || (s.close_call?.flagged && s.close_call.call)) links.push([`call-${it.card_id}`, 'Open question']);
    links.push([`ev-${it.card_id}`, 'Evidence']);
  }
  if (p.adjacent.length) links.push(['other-fixes', 'Other problems']);
  return `<div class="card-bar" id="card-bar"><button type="button" class="back" id="back">← List</button><span class="card-bar-title" aria-hidden="true">${esc(p.page.title)}</span>
    <nav aria-label="On this card">${links.map(([id, l]) => `<a href="#${id}" data-to="${id}">${esc(l)}</a>`).join('')}
      <a href="#record" data-to="record" class="to-record">Record<span class="hide-sm"> review</span> ↓</a></nav></div>`;
}

function formState(p) {
  return {
    items: Object.fromEntries(p.items.map(it => [it.card_id, document.querySelector(`input[name="dec-${it.card_id}"]:checked`)?.value || '']).filter(([, v]) => v)),
    other_fix_done: document.getElementById('l-other')?.checked || false,
    draft_usefulness: document.getElementById('l-useful').value, notes: document.getElementById('l-notes').value
  };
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

let NOTES_TIMER = null, CARD_OBS = null;
function show(id, focus) {
  endTour();
  ACTIVE = id;
  const p = PAGES.find(x => x.page_id === id), pg = p.page, lc = p.live_check, rec = ledgerGet(id) || baseRec(p), fl = flags(p);
  history.replaceState(null, '', '#' + id);
  document.getElementById('layout').classList.add('has-card');
  const detail = document.getElementById('detail');
  const snapDate = esc(pg.frozen_timestamp.slice(0, 10));
  detail.innerHTML = `
    ${cardBar(p)}
    <div class="card-head">
      <h2 id="card-title" tabindex="-1">${esc(pg.title)}</h2>
      ${Store.shared ? '<div class="claimbar" id="claimbar"></div>' : ''}
    </div>
    <div class="card-meta">
      <div class="links"><span class="links-l">Wikipedia:</span>
        <a href="${esc(pg.live_url)}" target="_blank" rel="noopener">Live</a>
        <a href="${esc(pg.talk_url)}" target="_blank" rel="noopener">Talk</a>
        <a href="${esc(pg.diff_url)}" target="_blank" rel="noopener">Diff</a>
        <a href="${esc(pg.frozen_url)}" target="_blank" rel="noopener">Snapshot</a></div>
      <span class="rev-inline" id="rev-inline">Snapshot ${snapDate}</span>
      <button type="button" class="linklike small" id="l-check" title="Re-check whether Wikipedia changed since this snapshot">↻</button>
      <button type="button" class="linklike small tour-start" id="tour-start">Tour this card</button>
    </div>
    <p class="rev-warn" id="rev-warn" ${lc.changed_since_frozen ? '' : 'hidden'}>⚠ Edited since ${snapDate}. <a href="${esc(pg.diff_url)}" target="_blank" rel="noopener">Check diff ↗</a> before acting.</p>
    ${protectionNote(p)}
    ${fl.blp ? '<p class="care-note"><strong>Living person:</strong> findings are about studies, not people (<a href="https://en.wikipedia.org/wiki/Wikipedia:Biographies_of_living_persons" target="_blank" rel="noopener">WP:BLP</a>).</p>' : ''}
    ${fl.medrs ? '<p class="care-note"><strong>Health / medical:</strong> single studies and replications are usually not enough (<a href="https://en.wikipedia.org/wiki/Wikipedia:Identifying_reliable_sources_(medicine)" target="_blank" rel="noopener">WP:MEDRS</a>).</p>' : ''}
    ${retractionBlock(p)}${cardBody(p)}${otherFixesBlock(p)}${Store.shared ? '<section class="group" id="group" aria-labelledby="group-h" hidden></section>' : ''}${decisionBlock(p, rec, draftGet(id))}`;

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
  document.getElementById('form-signin')?.addEventListener('click', () => openMine());
  const bar = document.getElementById('card-bar');
  CARD_OBS?.disconnect();
  if ('IntersectionObserver' in window) {
    CARD_OBS = new IntersectionObserver(([e]) => bar.classList.toggle('stuck', !e.isIntersecting), {root: matchMedia('(max-width: 1100px)').matches ? null : detail});
    CARD_OBS.observe(document.getElementById('card-title'));
  }

  document.getElementById('back').onclick = () => { endTour(); document.getElementById('layout').classList.remove('has-card'); document.querySelector(`.card-btn[data-id="${id}"]`)?.focus(); };
  clearTimeout(NOTES_TIMER);
  const drawnFor = LS;
  const stale = () => { if (drawnFor === Store.ns() + 'page:') return false; setNamespace(); paintIdentity(); reshow(); return true; };
  const keepDraft = () => {
    if (stale()) return;
    const f = formState(p), saved = ledgerGet(id) || baseRec(p);
    const same = sameForm(f, saved);
    draftPut(id, same ? null : {...f, saved_at: new Date().toISOString()});
    document.getElementById('l-status').textContent = statusText(saved, draftGet(id)).replace(/&amp;/g, '&');
    renderList();
  };
  const syncButtons = () => {
    const f = formState(p), final = hasFinal(f) || !Object.keys(f.items).length;
    ['l-done', 'l-review'].forEach(b => { document.getElementById(b).hidden = !final; });
    document.getElementById('l-open').hidden = final;
  };
  syncButtons();
  const form = document.getElementById('record');
  form.addEventListener('change', e => { if (!e.target.closest('button')) { keepDraft(); syncButtons(); } });
  document.getElementById('l-notes').addEventListener('input', () => { clearTimeout(NOTES_TIMER); NOTES_TIMER = setTimeout(keepDraft, 600); });
  const save = async outcome => {
    clearTimeout(NOTES_TIMER);
    if (stale()) return;
    if (Store.shared && !Store.me()) {
      keepDraft();
      document.getElementById('l-status').textContent = 'Sign in under “Your reviews” to share. Answers kept as a draft.';
      return openMine();
    }
    const f = formState(p), notes = f.notes.trim();
    if (!hasFinal(f)) outcome = null;
    const missing = p.items.filter(it => !f.items[it.card_id]).length;
    const disagrees = p.items.some(it => {
      const d = f.items[it.card_id], k = itemKind(it);
      if (k === 'judgement' || k === 'optional') return false;
      const expected = k === 'edit' ? ['edit', 'talk'] : ['no_change'];
      return d && d !== 'skip' && !expected.includes(d);
    });
    const [why, toNotes] = outcome && missing ? [`Choose a decision for ${missing === 1 ? 'the remaining publication' : `all ${missing} remaining publications`} first.`, false]
      : outcome === 'done' && Object.values(f.items).includes('later') ? ['A publication is marked “Needs more checking”: request a second pass instead, or change that decision.', false]
      : disagrees && !notes ? ['You disagreed with the suggestion — add a short reason in Notes.', true]
      : outcome === 'review' && !notes ? ['Say in Notes what the second pass should check or finish.', true] : ['', false];
    const hint = document.getElementById('l-hint');
    hint.textContent = why; hint.hidden = !why;
    if (why) { keepDraft(); if (toNotes) document.getElementById('l-notes').focus(); return; }
    const r = {...(ledgerGet(id) || baseRec(p)), ...f, reviewer: Store.me()?.initials || document.getElementById('reviewer').value, updated_at: new Date().toISOString()};
    if (outcome) r.outcome = outcome; else delete r.outcome;
    ledgerPut(id, r);
    draftPut(id, null);
    document.getElementById('l-delete').hidden = false;
    Object.assign(document.getElementById('l-clear'), {textContent: 'Discard changes', title: 'Revert to your saved review'});
    const said = outcome === 'done' ? 'Saved · Done.' : outcome === 'review' ? 'Saved · Second pass.'
      : missing ? `Saved. Choose a decision for ${missing} remaining publication${missing > 1 ? 's' : ''} to complete.`
      : 'Saved (card stays open).';
    const status = document.getElementById('l-status');
    status.textContent = said;
    renderList();
    if (!Store.shared) return;
    status.textContent = said + ' Syncing…';
    const sent = await Store.push(id, r);
    await Store.refresh();
    if (ACTIVE !== id) return;
    status.textContent = said + (sent.ok ? ' Shared.' : ` Saved locally; sync failed (${sent.error}).`);
    renderAll();
  };
  document.getElementById('l-done').onclick = () => save('done');
  document.getElementById('l-review').onclick = () => save('review');
  document.getElementById('l-open').onclick = () => save(null);
  document.getElementById('l-clear').onclick = () => {
    clearTimeout(NOTES_TIMER);
    if (stale()) return;
    const saved = ledgerGet(id) || baseRec(p);
    if (!sameForm(formState(p), saved) && !confirm(saved.updated_at ? 'Discard unsaved changes and revert to your saved review?' : 'Clear your decisions and notes on this card?')) return;
    fillForm(p, saved);
    draftPut(id, null);
    document.getElementById('l-hint').hidden = true;
    syncButtons();
    document.getElementById('l-status').textContent = statusText(saved, null);
    renderList();
  };

  document.getElementById('l-delete').addEventListener('click', async () => {
    clearTimeout(NOTES_TIMER);
    if (stale()) return;
    const sharedRec = Store.shared && Store.me();
    if (!confirm(`Delete your saved review of “${pg.title}”?${sharedRec ? ' It is removed for everyone in the group.' : ''} Your decisions and notes cannot be restored.`)) return;
    const status = document.getElementById('l-status');
    status.textContent = 'Deleting…';
    const r = await Store.remove(id);
    if (!r.ok) { if (ACTIVE === id) status.textContent = `Not deleted: ${r.error}. Try again.`; return; }
    ledgerDel(id); draftPut(id, null);
    if (Store.shared) await Store.refresh();
    if (ACTIVE !== id) return renderAll();
    show(id, false);
    document.getElementById('l-status').textContent = 'Review deleted.';
  });

  const checkLive = async () => {
    const inline = document.getElementById('rev-inline'), warn = document.getElementById('rev-warn');
    inline.textContent = `Snapshot ${snapDate} · checking…`;
    try {
      const resp = await fetch(`https://en.wikipedia.org/w/api.php?action=query&prop=revisions&pageids=${pg.pageid}&rvprop=ids|timestamp&format=json&formatversion=2&origin=*`);
      const rev = (await resp.json()).query.pages[0].revisions[0];
      const same = String(rev.revid) === String(pg.frozen_revid);
      if (ACTIVE !== id) return null;
      if (ledgerGet(id)) ledgerPut(id, {...ledgerGet(id), live_revision_checked: rev.revid, live_checked_at: new Date().toISOString()});
      inline.innerHTML = same ? `Snapshot ${snapDate} · <span class="ok">✓ current</span>` : `Snapshot ${snapDate} · <span class="warntext">edited ${esc(rev.timestamp.slice(0, 10))}</span>`;
      warn.hidden = same;
      if (!same) warn.innerHTML = `⚠ Edited on ${esc(rev.timestamp.slice(0, 10))}. <a href="${esc(pg.diff_url)}" target="_blank" rel="noopener">Check diff ↗</a> before acting.`;
      return !same;
    } catch {
      if (ACTIVE === id) inline.textContent = `Snapshot ${snapDate} · check failed`;
      return null;
    }
  };
  document.getElementById('l-check').onclick = checkLive;
  paintGroup(p);
  // Fetch the latest claims for the opened card; whoever is reviewing it then shows in the banner, not as a pop-up.
  if (Store.shared) Store.refresh().then(() => { if (ACTIVE === id) { PAINTED = null; paintGroup(p); } });
  renderList();
  if (focus) document.getElementById('card-title').focus({preventScroll: true});
  checkLive();
  document.getElementById('tour-start').onclick = () => startTour();
}

// ---------- group progress on a card ----------
const ago = t => { const m = Math.round((Date.now() - Date.parse(t)) / 60000);
  return m < 1 ? 'just now' : m < 60 ? `${m}m ago` : m < 48 * 60 ? `${Math.round(m / 60)}h ago` : t.slice(0, 10); };
const decisionsText = (p, r) => p.items.map(it => (p.items.length > 1 ? `${studyName(it)}: ` : '') + (DECISIONS[r.record.items?.[it.card_id]] || 'no decision')).join('; ');
function openMine(focusId) {
  const m = document.getElementById('mine-menu');
  setTimeout(() => { m.open = true; document.getElementById(focusId || 'sid-id')?.focus(); }, 0);
}
// Others' claims this reader has already seen, as `page_id:public_id`. A claim that appears while its card is
// open pops up once; claims already there when a card opens show in the card's banner instead.
const SEEN_CLAIMS = new Set();
let PAINTED = null;
const cardOpen = () => !!ACTIVE && document.getElementById('layout').classList.contains('has-card');
// A small modal; resolves with the value of the button pressed ('' for Escape).
function claimDialog(title, html, buttons) {
  const d = document.getElementById('claim-alert'), row = document.getElementById('claim-alert-actions');
  document.getElementById('claim-alert-title').textContent = title;
  document.getElementById('claim-alert-text').innerHTML = html;
  row.innerHTML = buttons.map(([v, label, primary]) => `<button type="button" value="${v}"${primary ? ' class="primary"' : ''}>${label}</button>`).join('');
  return new Promise(res => {
    row.querySelectorAll('button').forEach(b => { b.onclick = () => d.close(b.value); });
    d.returnValue = '';
    d.onclose = () => res(d.returnValue);
    d.showModal();
    row.querySelector('.primary')?.focus();
  });
}
// Initials for running text: "AA", "AA and BB", "AA, BB and CC".
const nameList = rows => { const n = [...new Set(rows.map(r => r.initials))]; return n.length < 2 ? n.join('') : n.slice(0, -1).join(', ') + ' and ' + n.at(-1); };
const anyDialogOpen = () => !!document.querySelector('dialog[open]');
const backToList = () => document.getElementById('back')?.click();
function paintGroup(p) {
  if (!Store.shared || ACTIVE !== p.page_id) return;
  const g = groupState(p), bar = document.getElementById('claimbar'), sec = document.getElementById('group');
  if (!bar || !sec) return;
  const others = g.claims.filter(c => c.public_id !== g.mine);
  bar.innerHTML = `<button type="button" id="claim" aria-pressed="${g.claimedByMe}" class="${g.claimedByMe ? 'on' : ''}">${g.claimedByMe ? '✓ Reviewing' : 'I’m reviewing this'}</button>`
    + (others.length ? ` <span class="claim-warn" role="status">${esc(nameList(others))} ${others.length > 1 ? 'are' : 'is'} reviewing this (started ${esc(ago(others[0].started_at))})</span>` : '')
    + stateBadge(g);
  // Tell the reader about anyone who started reviewing while this card was open.
  const key = c => p.page_id + ':' + c.public_id, firstPaint = PAINTED !== p.page_id;
  const fresh = others.filter(c => !SEEN_CLAIMS.has(key(c)));
  PAINTED = p.page_id;
  if (fresh.length && (firstPaint || !cardOpen())) fresh.forEach(c => SEEN_CLAIMS.add(key(c)));
  else if (fresh.length && !anyDialogOpen()) {
    fresh.forEach(c => SEEN_CLAIMS.add(key(c)));
    const who = esc(nameList(fresh));
    claimDialog(`${nameList(fresh)} started reviewing this article`,
      `<p><strong>${who}</strong> just marked “${esc(p.page.title)}” as under review${g.claimedByMe ? ', although you are reviewing it too' : ''}.</p>
       <p>To avoid doing the same work twice, agree with ${who} who carries on, or pick another article.</p>`,
      [['list', 'Pick another article'], ['ok', 'OK', true]]).then(v => { if (v === 'list') backToList(); });
  }
  document.getElementById('claim').onclick = async () => {
    if (!Store.me()) return openMine();
    if (!g.claimedByMe) {
      // Check the latest claims before taking the article, and warn if someone else has it.
      await Store.refresh();
      const now = groupState(p).claims.filter(c => c.public_id !== g.mine);
      now.forEach(c => SEEN_CLAIMS.add(key(c)));
      if (now.length) {
        const who = esc(nameList(now));
        const v = await claimDialog(`${nameList(now)} ${now.length > 1 ? 'are' : 'is'} already reviewing this`,
          `<p><strong>${who}</strong> marked “${esc(p.page.title)}” as under review ${esc(ago(now[0].started_at))}.</p>
           <p>To avoid doing the same work twice, pick another article or check with ${who} first.</p>`,
          [['claim', 'Review it anyway'], ['list', 'Pick another article', true]]);
        if (v !== 'claim') { renderAll(); if (v === 'list') backToList(); return; }
      }
    }
    const r = await Store.claim(p.page_id, !g.claimedByMe);
    if (!r.ok) bar.insertAdjacentHTML('beforeend', ` <span class="small warntext">${esc(r.error)}</span>`);
    await Store.refresh(); renderAll();
  };
  sec.hidden = !g.reviews.length;
  if (!g.reviews.length) return;
  sec.innerHTML = `<h3 id="group-h">Group reviews (${g.reviews.length})</h3>
    <ul class="tight group-reviews">${newest(g.reviews).map(r => `<li><strong>${r.public_id === g.mine ? 'You' : esc(r.initials)}</strong>
      <span class="small">· ${esc(ago(r.updated_at))}</span> · ${esc(decisionsText(p, r))}${OUTCOME[r.record.outcome] ? ` · <strong>${OUTCOME[r.record.outcome]}</strong>` : ''}
      ${r.record.notes ? `<blockquote class="small-q">${esc(r.record.notes)}</blockquote>` : ''}</li>`).join('')}</ul>`;
}
function renderAll() {
  renderList();
  const p = PAGES.find(x => x.page_id === ACTIVE);
  if (p) paintGroup(p);
}

// ---------- ledger export & shared identity ----------
const EXPORT_KEY = 'flora-en-edit-proto:last-export';
function updateLedgerCount() {
  const drafts = PAGES.filter(hasDraft).length, done = PAGES.filter(reviewed).length;
  document.getElementById('mine-n').textContent = done ? ` (${done})` : '';
  document.getElementById('ledger-count').innerHTML = `<strong>${done} of ${PAGES.length}</strong> reviewed` +
    (drafts ? ` · <span class="badge draft">${drafts} draft${drafts > 1 ? 's' : ''}</span>` : '');
  const last = lsGet(EXPORT_KEY) || '';
  const fresh = PAGES.map(p => ledgerGet(p.page_id)).filter(r => r?.updated_at && r.updated_at > last).length;
  const el = document.getElementById('export-reminder');
  el.hidden = !fresh;
  document.getElementById('mine-menu').classList.toggle('unexported', !!fresh);
  el.textContent = `${fresh} saved review${fresh > 1 ? 's' : ''} not exported yet.`;
  if (Store.shared) {
    const unsent = Store.me() ? Store.pending().length : PAGES.filter(p => ledgerGet(p.page_id)?.updated_at).length;
    el.hidden = !unsent;
    document.getElementById('mine-menu').classList.toggle('unexported', !!unsent);
    el.innerHTML = `${unsent} review${unsent > 1 ? 's' : ''} not shared yet` +
      (Store.me() ? `. <button type="button" class="linklike" id="retry-sync">Retry</button>` : ': sign in to share.');
    document.getElementById('retry-sync')?.addEventListener('click', syncNow);
  }
}
function paintIdentity() {
  if (!Store.shared) return;
  const box = document.getElementById('mine-id'), who = Store.me();
  box.hidden = false;
  document.getElementById('initials-label').hidden = true;
  box.innerHTML = (Store.demo ? '<p class="small warntext">Demo mode: reviews stay in this browser.</p>' : '') + (who
    ? `<p class="small">Signed in as <strong class="rid">${esc(who.reviewer_id)}</strong> (others see initials only).
        <button type="button" class="linklike" id="sign-out">Sign out</button></p>` +
      (anonRecords().length ? `<p class="small">${anonRecords().length} local review${anonRecords().length > 1 ? 's' : ''} saved without an ID:
        <button type="button" id="adopt">Share as ${esc(who.reviewer_id)}</button></p>` : '')
    : `<form id="sign-in" class="id-form"><label class="small" for="sid-id">Reviewer ID</label>
        <span class="row"><input id="sid-id" placeholder="e.g. BS#1312" autocomplete="username" maxlength="9"><button type="submit">Sign in</button></span></form>
      <details class="new-id"><summary class="small">New here? Get an ID</summary>
      <form id="register" class="id-form"><span class="row"><label class="small">Initials <input id="reg-ini" maxlength="4" size="4" required></label>
        <label class="small">Number <input id="reg-num" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" size="4" placeholder="any"></label></span>
        <label class="small" for="reg-email">Email (optional, for ID reminders)</label>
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
    e.preventDefault(); msg('Creating ID…');
    const r = await Store.register(document.getElementById('reg-ini').value, document.getElementById('reg-email').value, document.getElementById('reg-num').value);
    if (!r.ok) return msg('Could not create ID: ' + r.error);
    await afterSignIn();
  });
}
async function afterSignIn() {
  setNamespace();
  const who = Store.me(), into = who && Store.nsFor(who) + 'page:', r = await Store.mine();
  if (!who || Store.me()?.public_id !== who.public_id) return;
  if (r.ok) for (const rec of r.v || []) {
    let here = null; try { here = JSON.parse(lsGet(into + rec.page_id)); } catch { /* none */ }
    if (PAGES.some(x => x.page_id === rec.page_id) && (!here || (here.updated_at || '') < rec.updated_at)) lsSet(into + rec.page_id, JSON.stringify(rec));
  }
  await syncNow(); paintIdentity(); reshow();
}
function anonRecords() {
  if (!Store.me()) return [];
  return PAGES.map(p => { try { return JSON.parse(lsGet(ANON + p.page_id)); } catch { return null; } }).filter(r => r?.updated_at);
}
async function adopt() {
  for (const rec of anonRecords()) {
    const here = ledgerGet(rec.page_id);
    if (!here || (here.updated_at || '') < rec.updated_at) {
      const r = {...rec, reviewer: Store.me().initials, updated_at: new Date().toISOString()};
      ledgerPut(rec.page_id, r); Store.queue(rec.page_id, r);
    }
    if (!draftGet(rec.page_id) && lsGet(ANON + rec.page_id + ':draft')) lsSet(LS + rec.page_id + ':draft', lsGet(ANON + rec.page_id + ':draft'));
    lsSet(ANON + rec.page_id, null); lsSet(ANON + rec.page_id + ':draft', null);
  }
  await syncNow(); paintIdentity(); reshow();
}
function reshow() {
  const p = PAGES.find(x => x.page_id === ACTIVE);
  if (p) show(p.page_id, false); else renderAll();
}
window.addEventListener('storage', e => {
  if (!Store.shared || e.key !== Store.meKey) return;
  setNamespace(); paintIdentity(); reshow();
  Store.refresh().then(renderAll);
});
async function syncNow() {
  if (Store.shared) { await Store.flush(); await Store.refresh(); }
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

// ---------- in-card tour ("Tour this card"): short notes beside the parts of the open card ----------
const TOUR_STEPS = [
  ['.card-meta', 'Check the live article', 'The card describes a saved snapshot. The snapshot note says whether the article has changed since; open Live and Diff before editing.'],
  ['.plan-head', 'AI suggestion', 'An edit to make, or why no change may be needed. Treat it as a lead to check, not an answer.'],
  ['.plan-box .flag-ai', 'Doesn’t seem right?', 'If any AI text looks wrong, tell us with this button. It does not change your review.'],
  ['.decide', 'Decide before acting', 'Questions to settle from the sources before you edit, including any close call the AI was unsure about.'],
  ['.ltabs', 'Evidence', 'The Wikipedia sentence and quotes from the papers. The second tab has full citations, free copies and the AI’s fact checks.'],
  ['.ctx-fold > summary', 'Surrounding context', 'Open this to see the paragraph around the sentence, with the sentence highlighted in yellow.'],
  ['#record-h', 'Record your review', 'Log your decision here, including when you leave the article unchanged, so nobody repeats the work.'],
];
let TOUR_AT = -1, TOUR_LIST = [];
function startTour() {
  const first = document.querySelector('#detail .item');
  if (!first) return;
  first.querySelector(':scope > details > summary > .item-head')?.closest('details').setAttribute('open', '');  // multi-study cards fold each publication
  const cmp = first.querySelector('[data-tab="cmp"]');
  if (cmp) selectTab(cmp.dataset.tabs, 'cmp');
  const inFirst = sel => sel.startsWith('#') || sel.startsWith('.card-meta') ? document.querySelector('#detail ' + sel) : first.querySelector(sel);
  TOUR_LIST = TOUR_STEPS.map(([sel, h, t]) => [inFirst(sel), h, t]).filter(([el]) => el && el.getClientRects().length);
  if (TOUR_LIST.length) tourStep(0);
}
const tourKey = e => { if (e.key === 'Escape' && TOUR_AT >= 0) { e.preventDefault(); endTour(true); } };
function endTour(refocus = false) {
  if (TOUR_AT < 0) return;
  document.querySelector('.tour-target')?.classList.remove('tour-target');
  document.getElementById('tour')?.remove();
  window.removeEventListener('resize', placeTour);
  document.getElementById('detail').removeEventListener('scroll', placeTour);
  window.removeEventListener('scroll', placeTour);
  document.removeEventListener('keydown', tourKey);
  TOUR_AT = -1;
  if (refocus) document.getElementById('tour-start')?.focus({preventScroll: true});
}
function tourStep(i) {
  const [el, h, t] = TOUR_LIST[i], last = TOUR_LIST.length - 1;
  TOUR_AT = i;
  document.querySelector('.tour-target')?.classList.remove('tour-target');
  el.classList.add('tour-target');
  let box = document.getElementById('tour');
  if (!box) {
    box = document.createElement('div');
    box.id = 'tour'; box.className = 'tour'; box.setAttribute('role', 'dialog'); box.setAttribute('aria-labelledby', 'tour-h');
    document.body.append(box);
    document.addEventListener('keydown', tourKey);
    box.addEventListener('click', e => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.tour === 'next') TOUR_AT === TOUR_LIST.length - 1 ? endTour(true) : tourStep(TOUR_AT + 1);
      if (b.dataset.tour === 'back') tourStep(TOUR_AT - 1);
      if (b.dataset.tour === 'end') endTour(true);
    });
    window.addEventListener('resize', placeTour);
    document.getElementById('detail').addEventListener('scroll', placeTour, {passive: true});
    window.addEventListener('scroll', placeTour, {passive: true});
  }
  box.innerHTML = `<p class="tour-n">${i + 1} of ${last + 1}</p><h3 id="tour-h">${esc(h)}</h3><p>${esc(t)}</p>
    <div class="tour-actions"><button type="button" class="linklike small" data-tour="end">${i === last ? 'Close' : 'Skip tour'}</button>
      <span>${i ? '<button type="button" data-tour="back">Back</button> ' : ''}<button type="button" class="primary" data-tour="next">${i === last ? 'Done' : 'Next'}</button></span></div>`;
  el.scrollIntoView({block: el.offsetHeight > innerHeight * .55 ? 'start' : 'center', behavior: 'auto'});
  placeTour();
  box.querySelector('[data-tour="next"]').focus({preventScroll: true});
}
function placeTour() {
  const box = document.getElementById('tour'), el = TOUR_LIST[TOUR_AT]?.[0];
  if (!box || !el) return;
  const r = el.getBoundingClientRect(), b = box.getBoundingClientRect(), gap = 10, pad = 16;
  let top = r.bottom + gap <= innerHeight - b.height - pad ? r.bottom + gap  // below
    : r.top - gap - b.height >= pad ? r.top - gap - b.height                 // above
    : innerHeight - b.height - pad;                                           // tall target: pin to the bottom edge
  const left = Math.min(Math.max(pad, r.left), innerWidth - b.width - pad);
  box.style.top = `${Math.max(pad, top)}px`; box.style.left = `${left}px`;
}

// ---------- on-request walkthrough (native <dialog> traps focus & handles Escape) ----------
let STEP = 0, WALKTHROUGH_RETURN = null;
function showStep(i) {
  const steps = [...document.querySelectorAll('#walkthrough .step')], last = steps.length - 1;
  STEP = Math.max(0, Math.min(i, last));
  steps.forEach((s, k) => { s.hidden = k !== STEP; });
  document.getElementById('step-count').textContent = `Step ${STEP + 1} of ${steps.length}`;
  document.getElementById('step-back').hidden = STEP === 0;
  document.getElementById('step-next').textContent = STEP === last ? 'Done' : 'Next';
  document.querySelector('#walkthrough .modal-box').scrollTop = 0;
}
function openWalkthrough() {
  endTour();
  const dlg = document.getElementById('walkthrough');
  WALKTHROUGH_RETURN = document.activeElement;
  showStep(0);
  if (!dlg.open) dlg.showModal();
  document.getElementById('step-next').focus({preventScroll: true});
}
function closeWalkthrough() {
  const dlg = document.getElementById('walkthrough');
  if (dlg.open) dlg.close();
}

// ---------- guide panel (single concise view) ----------
let GUIDE_LOADED = false;
async function loadGuide() {
  if (GUIDE_LOADED) return true;
  const box = document.getElementById('help-guide');
  try {
    const doc = new DOMParser().parseFromString(await (await fetch('guide.html')).text(), 'text/html');
    const prose = doc.querySelector('.prose');
    const demote = (from, to) => prose.querySelectorAll(from).forEach(h => { h.outerHTML = `<${to}${h.id ? ` id="${h.id}"` : ''}>${h.innerHTML}</${to}>`; });
    demote('h4', 'h5'); demote('h3', 'h4'); demote('h2', 'h3');
    prose.querySelectorAll('a[href]').forEach(a => { a.target = '_blank'; a.rel = 'noopener'; });
    box.innerHTML = prose.innerHTML + '<p class="small"><a href="guide.html" target="_blank" rel="noopener">Open guide in new tab ↗</a></p>';
    GUIDE_LOADED = true;
    return true;
  } catch {
    box.innerHTML = '<p><a href="guide.html" target="_blank" rel="noopener">Open guide in new tab ↗</a></p>';
  }
}
async function openHelp(anchor = '') {
  endTour();
  document.getElementById('help-panel').hidden = false;
  document.body.classList.add('help-open');
  document.getElementById('open-help').setAttribute('aria-expanded', 'true');
  document.getElementById('help-close').focus();
  await loadGuide();
  const box = document.getElementById('help-guide');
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
  bar.className = 'cards-switch';
  bar.setAttribute('aria-label', 'Card set');
  const opts = {current: COMPARE.base_label, new: `${COMPARE.label} (${n} articles)`, compare: `Side by side (${n} articles)`};
  const href = k => { const u = new URLSearchParams(location.search); k === 'current' ? u.delete('cards') : u.set('cards', k); return '?' + u; };
  bar.innerHTML = '<span>Cards:</span>' + Object.entries(opts).map(([k, l]) => `<a href="${href(k)}" ${k === CARDS ? 'aria-current="true"' : ''}>${esc(l)}</a>`).join('');
  bar.addEventListener('click', e => { const a = e.target.closest('a'); if (a) { e.preventDefault(); location.href = a.getAttribute('href') + location.hash; } });
  document.body.prepend(bar);
  document.body.classList.add('cards-' + CARDS);
}

async function init() {
  DATA = await (await fetch('data/suggestions.json')).json();
  PAGES = DATA.pages;
  SOURCES = DATA.sources || {};
  if (DATA.has_compare || CARDS !== 'current') {
    try { const r = await fetch('data/suggestions-compare.json'); COMPARE = r.ok ? await r.json() : null; } catch { COMPARE = null; }
  }
  if (COMPARE) {
    COMPARE.pages.forEach(q => { COMPARE_BY_ID[q.page_id] = q; });
    if (CARDS === 'new') PAGES = COMPARE.pages;
    if (CARDS === 'compare') PAGES = PAGES.filter(p => COMPARE_BY_ID[p.page_id]);
    cardSetSwitch();
  }
  PAGES.sort((a, b) => (pageRepl(a) && KORDER[pageKind(a)] < 2 ? 0 : 1) - (pageRepl(b) && KORDER[pageKind(b)] < 2 ? 0 : 1) || KORDER[pageKind(a)] - KORDER[pageKind(b)] || a.page.title.localeCompare(b.page.title));
  if (Store.demo) Demo.init(PAGES.slice(0, 4));
  PAGES.forEach(p => { p.search = [p.page.title, ...p.items.flatMap(it => [it.original.short, it.original.citation,
    it.suggestion.rationale, ...it.occurrences.map(o => o.paragraph_plain)])].join(' ').toLowerCase(); });

  const rv = document.getElementById('reviewer');
  rv.value = lsGet('flora-en-edit-proto:reviewer') || '';
  rv.onchange = e => lsSet('flora-en-edit-proto:reviewer', e.target.value);
  document.getElementById('q').addEventListener('input', renderList);

  const setFilters = on => {
    document.getElementById('layout').classList.toggle('show-filters', on);
    document.getElementById('filters').hidden = !on;
    document.getElementById('toggle-filters').setAttribute('aria-expanded', on);
  };
  document.getElementById('toggle-filters').onclick = () => setFilters(document.getElementById('filters').hidden);
  document.getElementById('close-filters').onclick = () => { setFilters(false); document.getElementById('toggle-filters').focus(); };
  document.getElementById('clear-filters').onclick = clearFilters;

  if (Store.shared) {
    document.getElementById('walkthrough-storage').innerHTML = '<strong>Edit on Wikipedia, then log here.</strong> Choose <strong>Save &amp; mark done</strong> when finished or <strong>Request second pass</strong> if someone else should check or finish. Sign in with a reviewer ID under <strong>Your reviews</strong> so the group sees your progress.';
  }

  const dlg = document.getElementById('walkthrough');
  document.getElementById('open-walkthrough').onclick = openWalkthrough;
  document.querySelectorAll('[data-open-walkthrough]').forEach(b => { b.onclick = openWalkthrough; });
  document.getElementById('walkthrough-close').onclick = closeWalkthrough;
  document.getElementById('step-back').onclick = () => showStep(STEP - 1);
  document.getElementById('step-next').onclick = () => STEP === document.querySelectorAll('#walkthrough .step').length - 1 ? closeWalkthrough() : showStep(STEP + 1);
  dlg.addEventListener('click', e => { if (e.target === dlg) closeWalkthrough(); });
  dlg.addEventListener('close', () => {
    (WALKTHROUGH_RETURN?.isConnected ? WALKTHROUGH_RETURN : document.getElementById('open-walkthrough'))?.focus();
  });

  document.getElementById('open-help').onclick = () => document.getElementById('help-panel').hidden ? openHelp() : closeHelp();
  document.getElementById('help-close').onclick = closeHelp;
  document.getElementById('help-panel').addEventListener('keydown', e => { if (e.key === 'Escape') closeHelp(); });
  document.querySelectorAll('[data-open-help]').forEach(b => { b.onclick = () => openHelp(b.dataset.openHelp || ''); });

  const mine = document.getElementById('mine-menu');
  mine.addEventListener('toggle', () => mine.classList.toggle('to-left',
    mine.getBoundingClientRect().left + mine.querySelector('.mine-panel').offsetWidth > document.documentElement.clientWidth - 8));
  document.querySelectorAll('.top .menu').forEach(menu => {
    document.addEventListener('click', e => { if (menu.open && e.target.isConnected && !menu.contains(e.target)) menu.open = false; });
    menu.addEventListener('keydown', e => { if (e.key === 'Escape') { menu.open = false; menu.querySelector('summary').focus(); } });
  });

  document.getElementById('export-json').onclick = () => { download('flora-en-ledger.json', JSON.stringify({exported_at: new Date().toISOString(), build: DATA.build_id,
    pages: PAGES.map(p => ledgerGet(p.page_id)).filter(Boolean), ...(Store.shared ? {} : {ai_flags: Store.localFlags()})}, null, 2), 'application/json'); markExported(); };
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
    document.getElementById('summary').textContent = `Imported ${n} reviews; skipped ${skipped} for unknown pages or another revision.` +
      (Store.shared ? (Store.me() ? ' Shared under your ID.' : ' Sign in to share.') : '');
    syncNow();
  };

  if (Store.shared) {
    paintIdentity();
    Store.refresh().then(() => Store.me() && Store.flush()).then(() => Store.refresh()).then(renderAll);
    // Check for new claims every 10 s while a card is open, every minute otherwise; redraw only on changes.
    const poll = async () => { const v = Store.version(); await Store.refresh(); if (Store.version() !== v) renderAll(); };
    let tick = 0;
    setInterval(() => { tick++; if (document.visibilityState === 'visible' && (cardOpen() || tick % 6 === 0)) poll(); }, 10000);
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') poll(); });
  }
  if (!PAGES.some(pageRepl)) ONLY_REPL = false;
  const h = location.hash.slice(1);
  const linked = h && PAGES.find(p => p.page_id === h);
  if (linked) { if (!pageRepl(linked)) ONLY_REPL = false; SEGMENT = 'all'; }
  buildSegments(); buildFilters(); renderList();
  if (linked) show(linked.page_id, false);
}
init();
