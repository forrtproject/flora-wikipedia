## Status
This page describes build `375ae86b4c06` (2026-12-05T15:59:02+00:00). It has 100 cards, one for each English Wikipedia article, covering 158 studies. The cards were prepared with AI and nobody has checked them yet, so contributors need to check them before acting. This is research material shared for review, not for publication. The dashboard does not edit Wikipedia or Wikidata, post messages or copy text into an editor.

A card shows where an edit might help, which points it could cover and which sources to read. It gives no ready-made wording: contributors decide whether to edit, and write their own text from sources they have read.

For 114 of the 158 studies the AI suggests changing the article and for 44 no change. We show the no-change suggestions too: in most of them the citation is accurate in context.

28 articles cite more than one study. Studies on the same article were assessed together, so that the suggestions for one article do not repeat or contradict each other. 59 articles have at least one suggested edit, not counting judgement calls.

Each suggestion has one of four strengths, set by a fixed rule:

- **Fix:** the article says something its cited source contradicts or does not support, or a citation sits on the wrong claim.
- **Recommended addition:** the article uses the study as evidence, a replication or reanalysis tested that claim directly and failed, found a clearly smaller effect or substantially qualified it, and the article does not say so.
- **Optional addition:** the article is accurate, and the extra information would only confirm or enrich it.
- **None:** no change is suggested.

Additions are not suggested on biographies, lists, timelines or passing mentions.

Each study was assessed once, by Claude Opus 5.5 (brief v6.1). Opus refused 3 studies on biomedical pages under its safety rules; Gemini 4 Neon assessed those, with the same brief. A test on 10 articles found that a second, independent assessment and a reconciliation changed no outcome. Where the AI could not settle one specific point that the strength or the main suggestion turns on, the card names it as a close call (77 of 158 studies). Contributors should settle these first.

A fixed rule sorts the no-change suggestions. One is shown as a judgement call if a replication tested a claim the article relies on, the article does not report it and the replication did not plainly confirm the original (19 studies). "No change needed" is kept where no edit has a point: the paper is only listed, a biography or list mentions it in passing, the article already reports the replication, or the replication tests something the article does not rely on.

We searched for legitimate free copies of every paper we had only as an abstract: on author and lab pages, in university repositories and on preprint and working-paper servers. The AI then checked each fact a suggestion relies on against the papers, and the card lists these checks with the passages quoted. An automatic check confirms that each quote appears word for word in the source; it cannot confirm that the AI read it correctly. Papers we could not obtain are listed in `papers-not-obtained.csv` in the downloads.

For each replication we also looked for review articles: first works that cite both the original and the replication, then reviews and meta-analyses of the original (works OpenAlex labels as reviews, or whose title says they are a review or meta-analysis; OpenAlex's label alone misses many). We searched their text for the replication. Suggestions cite only sources that were read, and each point names a specific sentence, source or fact. Where no review covers a replication, the suggestion stays within what exists: narrowing the claim to the cited study, an attributed sentence about the replication on an article about that effect, or no change.

| Suggested action | Studies |
|---|---|
| Add context | 59 |
| Narrow a claim | 44 |
| No change | 44 |
| Remove a citation | 7 |
| Replace a source | 2 |
| upgrade_source | 2 |

| AI recommendation | Studies |
|---|---|
| Leave out of review | 44 |
| Keep for review | 114 |

## Inputs and freshness
The cards build on the complete English citation audit `search/runs/english-full-20261204/en` (FLoRA file commit `c43b6d06fe90ecb1225f6792dcb4c7d2b79cf4a8` of 2026-12-04, SHA-256 `947d60d2…`) and the citation contexts it recorded. In that audit, 571 of the 2,627 original FLoRA studies in scope had their DOI on at least one English article (963 articles and 1,167 article–study pairs in all). These are counts of DOI strings: they do not show that an article discusses a study or mentions its replication.

Article text comes from the revisions saved in the audit. On 2026-12-04 we checked the current revision of each selected article: 0 of 100 had changed since the snapshot. For a changed article, the card records whether the original DOI and the relevant paragraph are still there. Every card links to the snapshot, the current article and the difference between them.

## Which articles are covered
Every article in the audit is coded, in batches of 50. The order ignores replication outcomes: first the articles shown in the earlier card set, then articles that cite a study in prose, then entries in lists, bibliographies and hidden comments. Within each group the order is fixed and pseudo-random (SHA-256 of `flora-en-edit-prototype-20261006` plus the article–study ID). Each article is coded once, by Claude Opus 5.5 with brief v6.1; a test on 10 articles found that a second, independent coding and a reconciliation changed no outcome once the brief was tightened.

These cards cover 100 of the 963 audited articles (batches 1–2). Citations without a DOI were outside the audit, and so are outside the cards.

## Available evidence
For each study we saved Crossref, Europe PMC and OpenAlex records, the abstract and any free full text (Europe PMC XML or a PDF), with the time each was retrieved. Requests were sent one at a time and paced for each service. Review articles suggested by OpenAlex are leads: a listed review has not necessarily been read.

| Source and what was available | Count |
|---|---|
| Original: Abstract only | 48 |
| Original: Full text | 101 |
| Original: Title and details only | 9 |
| Replication: Abstract only | 36 |
| Replication: Full text | 168 |
| Replication: Title and details only | 4 |

A paper is counted once for each study it is attached to. Read the full paper before relying on it, especially where only the abstract was available.

## Earlier experiment: does full text change the suggestions?
We ran this experiment on the first build, so its numbers do not describe the current cards.

We searched free sources for the 90 papers we then had only as an abstract or as publication details. Usable text came back for 21 (8 of 47 originals and 13 of 43 replications) in 13 minutes. Most failures were paywalled APA, SAGE, Elsevier and Wiley papers; we did not try institutional access, because that step only works on macOS. Four of the files were supplementary material rather than the article, and several were working papers or author manuscripts. The identity check let these through because their titles matched.

Before any full text was read, GPT-6.1 Sol predicted from the abstracts which assessments the full text would change. Claude then reassessed 20 studies twice: once with the full text and once, as a control, without it. GPT-6.1 Sol compared each pair against the full-text files, and Claude Opus 5.5 checked four of its verdicts. No person reviewed this comparison.

Full text made a meaningful difference to 13 of the 20 studies. Most changes settled or sharpened a check: the C-Raf structure citation, for example, turned out to be supported by the paper's supplement. One study changed its suggested action: for Door-in-the-face, the replication tested a different study from the one the article describes. For Facial feedback, the suggested edit no longer needed a condition. Repeating an assessment without new evidence also changed the action for 2 studies, about as often as full text did. The predictions from abstracts missed 7 of the meaningful changes, including both of these.

**What follows.** Get the full text of every source behind a suggestion that is kept or still uncertain, starting with the replications, which hold the detail needed to match the exact study. Check that each file is the article, not a supplement. Institutional access should reach most of the papers still missing.

## Earlier comparison of AI systems
Three AI systems were given the same instructions and evidence for five pilot articles: Power posing (central effect; co-cited); Daydreaming (broad topic; current support); Francesca Gino (BLP; retracted paper list); C-Raf (biomedical; RP:CB preprint); Lara Aknin (BLP; publications list). Each result was scored from 0 to 2 on five criteria: factual support, fit to the article, specific advice, traceable sources and stated uncertainty. Claude Opus 5.5 did the scoring after reading the evidence, so the comparison may favour Claude. No person scored the results.

| AI system | Access | Mean seconds per study | Score out of 50 |
|---|---|---|---|
| Claude | Claude subscription | 72.7 | 50 |
| Codex | ChatGPT subscription | 96.0 | 47 |
| Gemini | Google sign-in | 222.6 | 41 |

Claude used Opus 5.5, Codex used GPT-6.1 Sol and Gemini used 3.8 Flash, the last two with high reasoning effort. Full settings and scores are in `route_comparison.json`.

All five Claude results passed the automatic checks first time. Codex passed four, and all five once we fixed a check that wrongly rejected DOIs already cited in the article. Gemini passed three: one result had an unexpected field, and one attempt returned nothing and worked on a retry. On two pilot articles, Gemini also stated facts or study matches that the evidence did not support.

We chose Claude for the full set because it scored highest, was fastest and most reliably spotted other problems in the article. Codex assessed the first 52 selected studies independently, as a comparison; Gemini was not used after the pilot. The instructions were then extended: the AI now sees the whole article, follows rules on secondary sources and on other problems in the article, and may not state anything from memory. All current assessments were made by Claude.

In that comparison, Claude and Codex agreed on the broad action (edit, no change or wait) for 36 of the 52 studies. Codex more often suggested waiting, usually because it could not get the sources. Most other differences were between adding context and narrowing a claim, so both suggested an edit. Codex took 114.9 seconds per study on average. Claude Opus 5.5 reviewed the substantive disagreements; its notes are in the downloads.

## Earlier spot checks
On 2026-10-06, Claude Opus 5.5 checked 12 assessments against the article text, the sources, the current revisions and Crossref. All quoted claims and original DOIs were still in the articles, and the Crossref and FLoRA titles matched closely (similarity of at least 0.8). These were AI checks of an earlier version, so they do not show that the current cards are right.

| Article | Citation context | Outcome |
|---|---|---|
| Power posing | central effect, historical attribution | agrees with card |
| Romeo and Juliet effect | central effect, false "not replicated" claim | agrees with card |
| Helminthiasis | broad topic, health framing (MEDRS) | agrees with card |
| Francesca Gino | biography (BLP), retracted-paper list | agrees with card |
| Lise Vesterlund | biography (BLP), narrowed summary | agrees with card |
| C-Raf | biomedical, RP:CB preprint | agrees with card |
| CASS4 | biomedical list context, internal inconsistency | agrees with card |
| List of Ig Nobel Prize winners | list/historical record | agrees with card |
| Lara Aknin | bibliography entry only | agrees with card |
| Big Five personality traits and culture | large-project (OSC 2015) match | agrees with card |
| Religiosity and intelligence | co-cited, multi-study original | agrees with card |
| More Guns, Less Crime | co-cited, reference-list repair | agrees with card |

The detailed readings are in `manual-inspection.json`.

## Writing and Wikipedia policies
Write your own text from sources you have read; the [contributor workflow](guide.html) explains how.

On 6 October 2026 we read [Writing articles with large language models](https://en.wikipedia.org/wiki/Wikipedia:Writing_articles_with_large_language_models) (revision 1378473005, 4 October 2026), the talk page guidelines (revision 1378840295) and the bot policy (revision 1372438517). They advise against AI-generated article text and talk-page comments, and against repetitive edits worked through from a list. Pressing save does not make generated wording your own. Policies change, so check them again before an event.

## Cost
Metered API charges: **US$0.00** (cap US$1.00). Every AI system was used through a subscription or a Google sign-in, so no metered API key was needed, and OpenAlex queries stayed within its free allowance. Subscription fees are not included. The cost record is in the downloads.

## Reproduce
For organisers rebuilding the dashboard:

```sh
bash editing-support/build.sh                 # offline rebuild from saved evidence and assessments
bash editing-support/build.sh --refresh-live  # also check current Wikipedia revision IDs
python3 editing-support/tests/test_edit_prototype.py
```

`editing-support/run_route.py` reruns the AI assessments. It can resume, and skips saved results that already parse. The instructions, settings and full AI outputs, including the earlier draft wording, are archived in `editing-support/runs/edit-prototype-en-20261204` (instruction files in `drafts/*/*.prompt.txt`, everything else in `archive/`) and are not part of the downloads.

## What still needs people
- Read the article, its talk page and the full sources before acting, and check every fact your edit relies on.
- Read secondary sources before saying anything about the overall state of the evidence.
- Confirm that a replication tested the exact study and claim, especially where its abstract does not name the original.
- Apply the rules on biographies of living people and on medical sources where they are relevant.
- Before giving participants a review list, have two people independently check each decision to keep, leave out or defer a suggestion.
- Check policies and the current article revisions again close to any event.
