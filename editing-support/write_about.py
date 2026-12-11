"""Generate the method and coverage page from recorded products."""
import collections
import csv

from common import AUDIT, RUN, SEARCH, load_json

STRATUM = {'central_effect': 'Effect or study article', 'broad_topic': 'Broad topic article', 'biography': 'Biography',
           'biomedical': 'Biomedical (gene, drug or protein)', 'history_list': 'History, timeline or list article',
           'list_or_bibliography': 'Bibliography or list entry only', 'co_cited': 'Original and replication both cited'}
ACTION = {'contextualise': 'Add context', 'narrow_claim': 'Narrow a claim', 'replace_source': 'Replace a source',
          'upgrade_source': 'Add a better source', 'remove_unsupported_claim': 'Remove an unsupported claim',
          'remove_citation': 'Remove a citation', 'no_change': 'No change',
          'defer': 'Wait for more evidence', 'talk_page': 'Discuss on the talk page'}
EVIDENCE = {'full_text': 'Full text', 'abstract': 'Abstract only', 'metadata_only': 'Title and details only'}


def table(header, rows):
    out = ['| ' + ' | '.join(header) + ' |', '|' + '---|' * len(header)]
    out += ['| ' + ' | '.join(str(x) for x in r) + ' |' for r in rows]
    return '\n'.join(out)


def coding_summary(c, cards):
    if c['two_runs']:
        disagree = c['two_runs'] - c['two_runs_agree']
        return [f"Each study was assessed twice independently; the two runs agreed on broad category for "
                f"{c['two_runs_agree']} of {c['two_runs']} studies, and the other {disagree} are flagged as judgement calls. "
                f"Another {c.get('no_change_flagged', 0)} no-change studies where a replication bears on a relied-upon claim "
                'are also surfaced as judgement calls.']
    close = sum(bool((card['suggestion'].get('close_call') or {}).get('flagged')) for card in cards)
    judged = c.get('no_change_tier', {}).get('judgement_call', 0)
    neon = sum(n for r, n in c.get('route', {}).items() if r.endswith('_neon'))
    fallback = (f' Opus refused {neon} studies on biomedical pages under its safety rules; Gemini 4 Neon assessed '
                'those with the same brief.') if neon else ''
    return [f"Each study was assessed once by Claude Opus 5.5 (brief v6.1).{fallback} "
            f"Where a key editorial call remained open, the card flags it as a close call ({close} of {len(cards)} studies). "
            f"A fixed rule promotes no-change suggestions to judgement calls whenever a relevant replication bears on a "
            f"claim the article states or relies on and is not already reported accurately—except confirming same-data "
            f"reproductions or confirming replications of historical or example mentions not relied on as evidence "
            f"({judged} studies)."]


def about_md(data):
    c = data['counts']
    sel = load_json(RUN / 'selection.json')
    audit, flora = load_json(AUDIT / 'output' / 'summary.json'), load_json(AUDIT / 'data' / 'flora_source.json')
    cards, pages = data['cards'], data['pages']
    revised_pages = sum(bool(p['live_check'].get('changed_since_frozen')) for p in pages)
    src_levels = collections.Counter()
    for card in cards:
        src_levels['Original: ' + EVIDENCE[card['original']['evidence_level']]] += 1
        for r in card['replications']:
            src_levels['Replication: ' + EVIDENCE[r['evidence_level']]] += 1

    n = c['items']
    nochange = c['proposed_action'].get('no_change', 0)
    defer = c['proposed_action'].get('defer', 0)
    talk = c['proposed_action'].get('talk_page', 0)
    edits = n - nochange - defer - talk
    actions = (f"For {edits} of the {n} studies the AI suggests changing the article"
               + ''.join(f", for {v} {label}" for v, label in ((talk, 'opening a talk-page discussion'),
                                                               (defer, 'waiting for more evidence')) if v)
               + f" and for {nochange} no change.")
    refs = [card for card in cards if card.get('reference_fixes')]
    if refs:
        ref_only = sum(card['suggestion']['proposed_action'] == 'no_change' for card in refs)
        actions += (f" A wrong reference (DOI, authors, title, journal, volume or pages) also counts as a suggested edit: "
                    f"the AI found reference errors for {len(refs)} studies, for {ref_only} of them where the cited "
                    "text itself needs no change.")

    L = ['## Overview',
         f"Build `{data['build_id']}` ({data['built_at'][:10]}) covers **{len(pages)} English Wikipedia articles** "
         f"and **{n} cited studies** ({c['pages_with_edit']} articles have at least one suggested edit; "
         f"{c['pages_with_several_studies']} cite more than one study, assessed together). {actions}", '',
         'These cards are private research material, prepared with AI and not yet checked by people. The site is '
         'read-only with respect to Wikipedia and never provides ready-made article prose: contributors verify the '
         'sources and write edits in their own words (see the [Contributor guide](guide.html)).', '',
         table(['Suggested action', 'Studies'],
               [(ACTION.get(k, k), v) for k, v in sorted(c['proposed_action'].items())]), '',
         '## Coverage and inputs',
         f"Cards build on the English Wikipedia citation audit (`search/{AUDIT.relative_to(SEARCH)}`, FLoRA commit "
         f"`{flora['upstream_file_commit'][:10]}` of {flora['upstream_file_commit_time'][:10]}). Across English "
         f"Wikipedia, {audit['originals_detected']:,} of {audit['scope_originals']:,} FLoRA originals in scope "
         f"appeared by DOI on {audit['original_citing_pages']:,} articles ({audit['article_original_combinations']:,} "
         'article–study pairs). Citations without a DOI are outside the audit.', '']

    if 'quotas' not in sel:
        done = sorted({p['batch'] for p in sel['pages'] if p['pageid'] in {str(q['page_id']) for q in pages}})
        batch_str = f" (batches {done[0]}–{done[-1]})" if len(done) > 1 else f" (batch {done[0]})" if done else ''
        L += [f"This build covers **{len(pages)} of {len(sel['pages'])}** audited articles{batch_str}, processed in "
              'outcome-blind batches (prose citations before lists and bibliographies, deterministic order independent '
              'of replication outcomes).', '']
    else:
        feats = list(csv.DictReader((RUN / 'packet_features.csv').open()))
        pages_by_kind = collections.Counter()
        seen = set()
        for f in feats:
            if f['pageid'] not in seen:
                seen.add(f['pageid'])
                pages_by_kind[f['page_kind']] += 1
        selected_by_kind = collections.Counter(p['stratum'] for p in pages)
        L += ['Articles were sampled across article types in an outcome-blind pseudo-random order:', '',
              table(['Article group', 'Target', 'Selected', 'In audit'],
                    [(STRATUM[k], q, selected_by_kind.get(k, 0), pages_by_kind.get(k, 'n/a'))
                     for k, q in sel['quotas'].items()]), '']

    L += [f"Snapshots were last checked against live English Wikipedia on {cards[0]['live_check']['checked_at'][:10]} "
          f"({revised_pages} of {len(pages)} had changed since). Opening a card checks the live revision again.", '',
          '## How cards are prepared',
          *coding_summary(c, cards), '',
          'For each paper, we retrieved Crossref, Europe PMC and OpenAlex metadata, abstracts, and legitimate free full '
          'texts (open-access copies, preprints and repository manuscripts). Automatic checks verify that every quoted '
          'passage appears verbatim in the saved text and every cited DOI comes from retrieved sources or the article; '
          'they cannot verify that the AI interpreted a paper correctly.', '',
          'Boyce, Mathur and Frank (2023, doi:10.1098/rsos.231240) pooled 176 student replications from a Stanford '
          "methods course; per-study results come from the authors' coded dataset (`osf.io/xwn9m`) and are counted only "
          'where a replication had at least 80% power for the original effect in the same design.', '',
          'The Reproducibility Project: Psychology (Open Science Collaboration 2015, doi:10.1126/science.aac4716) reports '
          "only aggregate results; each study's result comes from the project's master data file (`osf.io/fgjvw`) and "
          "the replication team's own final report on OSF.", '',
          f"Cards also list any paper cited on the page that the Retraction Watch database (published by Crossref) "
          f"records as retracted, with the stated reasons and whether the page marks the retraction "
          f"({sum(any(r['kind'] == 'retraction' for r in p.get('retractions', [])) for p in pages)} of {len(pages)} "
          "articles cite one); the Retractions filter finds them.", '',
          f"Cards of protected articles say so ({sum(bool(p.get('protection')) for p in pages)} of {len(pages)} "
          "articles when the site was built): new accounts cannot edit them directly and propose changes on the talk "
          "page instead, or, under pending changes, their edits wait for review.", '',
          'For each replication we also searched citing reviews and meta-analyses (by OpenAlex type and title) for '
          'mentions of the replication. Where no review covers it, suggestions stay within what primary sources support '
          '(narrowing an overstated claim, a short attributed sentence on an effect article, or no change).', '',
          table(['Source and reading depth', 'Count'], sorted(src_levels.items())), '',
          '## Policy and code',
          'See the [Contributor guide](guide.html) for Wikipedia policy rules (`WP:NOLLM`, `WP:AITALK`, `WP:MEATBOT`, '
          '`WP:BLP`, `WP:MEDRS`, `WP:COI`). Pipeline scripts and audit data are in the '
          '[forrtproject/flora-wikipedia](https://github.com/forrtproject/flora-wikipedia) repository.']
    return '\n'.join(L) + '\n'
