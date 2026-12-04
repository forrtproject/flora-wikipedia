# One run or three? A test on 10 articles (brief v6)

Run on 4 December 2026. The question was whether three runs per article are substantially better than one.
The three runs are Opus and Sol coding the article independently and Gemini 4 Neon reconciling their drafts.
List and bibliography articles were excluded, because they would get one run in any case.

## Design

- **Articles:** the first 10 of the 52 coded articles in a fixed hashed order (salt `test10`), skipping list
  and bibliography articles. That gives 13 studies. Packets are the October evidence, blinded with
  `blind_packets.py`.
- **One run:** Claude Opus 5.5 sub-agents (`drafts/test3_opus`).
- **Three runs:**
  - `gpt-6.2-sol` (high, Codex) codes each article independently (`drafts/test3_sol`).
  - Gemini 4 Neon (high, Antigravity) reconciles the Opus and Sol drafts (`drafts/test3_recon`).
  - Neon sees both drafts in random order without knowing which model wrote which (`reconcile_inputs.py`,
    `reconcile_brief.md`). It must check each difference against the sources and log how it resolved it.
- **Prompts and validator:** identical for all routes (`drafting_agent_instructions.md`). All 39 drafts validate
  without errors.
- **Comparison:** `compare_runs.py`. I checked every class change against the Wikipedia article and the
  sources. I was not blinded to the routes, and there is no human reference set: the hackathon reviews could
  not be read, because the shared store was offline.

## Results

| Article | Study | Opus | Sol | Reconciled |
|---|---|---|---|---|
| Jan Eeckhout | Eeckhout 2004 | none (judgement call) | fix | none (judgement call) |
| Action bias | Bar-Eli et al. 2007 | fix | fix | fix |
| Endowment effect | Plott & Zeiler 2005 | recommended | fix | **fix** |
| Romeo and Juliet effect | Driscoll et al. 1972 | recommended | recommended | recommended |
| More Guns, Less Crime | Lott & Mustard 1997 | none (already covered) | optional | none (already covered) |
| Multiculturalism | Putnam 2007 | optional | fix | optional |
| Choice architecture | Fox & Rottenstreich 2003 | optional | fix | **recommended** |
| Choice architecture | Johnson & Goldstein 2003 | recommended | fix | **fix** |
| Religiosity and intelligence | Gervais & Norenzayan 2012 | recommended | fix | **fix** |
| Religiosity and intelligence | Camerer et al. 2018 | none (likely no change) | fix | none (likely no change) |
| Outcome bias | Baron & Hershey 1988 | fix | fix | fix |
| Outcome bias | Lefgren et al. 2015 | optional | optional | optional |
| Organ donation | Johnson & Goldstein 2003 | optional | fix | optional |

- **Sol on its own is poorly calibrated.** It calls 10 of 13 studies a fix. Most of these are precision
  points, such as attributing a finding or naming the sample, which the brief treats as wording notes.
- **Neon does not simply follow Sol.** It rejects Sol's fixes on 6 studies and gives reasons from the sources.
- **The reconciled card differs from Opus on 4 of 13 studies.** In every case it moves the card up, and in
  every case Opus had already recorded the issue as a minor note or an uncertainty:
  - *Endowment effect*: the lead credits Plott and Zeiler with criticising a "WTAP" model. The term does not
    occur in their full text, so the statement is unsupported, and *fix* is right.
  - *Religiosity and intelligence*: "intuitive thinking tended to increase" religiosity describes a
    correlational study in causal terms. The source does not support this, so *fix* is right.
  - *Choice architecture*, Johnson & Goldstein: "donor registration rates were twice as high" is the paper's
    hypothetical online experiment; the paper itself says "revealed donation rates". Fix and wording note
    are both defensible.
  - *Choice architecture*, Fox & Rottenstreich: whether a replication that failed on the stock-market items
    qualifies or confirms the claim. Opus flagged this as its own open call.
- **On the dashboard, only one study changes class** (Fox & Rottenstreich: optional to edit). The other three
  were already *edit* cards; what changes is the main proposal (correct the sentence instead of adding the
  replication). No-change tiers are unchanged. No reconciled card loses a point that the Opus card made.

## Reading

The three-run design does improve some cards: it catches unsupported statements that Opus filed as wording
notes. The gain is in emphasis, not in facts, because the Opus card already showed each issue. Against the bar
set before the test (net correction of a material error on at least 2 of 10 articles), it passes only if a
mislabelled but recorded issue counts as material. It costs about three times the compute across three
subscriptions.

## Follow-up: brief v6.1 with second looks (same 10 articles)

Brief v6.1 (ff1c4bf) makes two changes. A sentence that its source does not support must be coded as a *fix*,
not demoted to a wording note; the brief now lists examples (a term the source never uses, causal wording for a
correlation, one kind of result presented as another, an overbroad statement). Opus can also request a second
look when the strength or main proposal turns on a call it is unsure of. A second look means Sol codes the page
independently and Neon reconciles the two drafts, as above. List and bibliography pages are never escalated.

| Article | Study | v6 Opus | v6 three runs | v6.1 Opus | Second look | v6.1 final |
|---|---|---|---|---|---|---|
| Jan Eeckhout | Eeckhout 2004 | none (judgement call) | none (judgement call) | none (judgement call) | no | = Opus |
| Action bias | Bar-Eli et al. 2007 | fix | fix | fix | no | = Opus |
| Endowment effect | Plott & Zeiler 2005 | recommended | fix | **fix** | yes | fix |
| Romeo and Juliet effect | Driscoll et al. 1972 | recommended | recommended | recommended | yes | recommended |
| More Guns, Less Crime | Lott & Mustard 1997 | none (already covered) | none (already covered) | none (already covered) | no | = Opus |
| Multiculturalism | Putnam 2007 | optional | optional | optional | yes | optional |
| Choice architecture | Fox & Rottenstreich 2003 | optional | recommended | **recommended** | yes | recommended |
| Choice architecture | Johnson & Goldstein 2003 | recommended | fix | **fix** | (page) | fix |
| Religiosity and intelligence | Gervais & Norenzayan 2012 | recommended | fix | **fix** | (page) | fix |
| Religiosity and intelligence | Camerer et al. 2018 | none (likely no change) | none (likely no change) | **fix** | yes | fix |
| Outcome bias | Baron & Hershey 1988 | fix | fix | fix | yes | fix |
| Outcome bias | Lefgren et al. 2015 | optional | optional | optional | (page) | optional |
| Organ donation | Johnson & Goldstein 2003 | optional | optional | optional | yes | optional |

- **The brief change does what the three runs did.** A single v6.1 Opus run reaches the v6 three-run result on
  12 of 13 studies. The exception is the Camerer et al. citation: the next sentence says the authors lost confidence in
  "their original 2012 findings", while their reply withdraws only The Thinker finding. v6.1 Opus calls this a fix
  and the reconciled v6.1 card agrees; the v6 reconciliation had not counted it, because only the reply's opening
  paragraph is available.
- **Opus asked for a second look on 7 of 10 articles.** None of the seven reconciled cards differs from Opus's single
  run in class, strength, tier or action. The reconciliations changed details only: one replication coded as
  qualifying rather than confirming (Organ donation; the strength stays optional), one article scope, wider claim
  quotes, and one source dropped from a draft. No reconciled draft has validation errors.
- Sol (`gpt-6.2-sol`) still calls most studies a fix under v6.1 (9 of 10 escalated studies). Neon kept Opus's
  reading on each of these.
- **Usage for the follow-up** (whole accounts, including other threads, so upper bounds): Claude Max 7-day meter
  18% → 19% (taken after the Opus agents had started), Codex weekly 23% → 24%, Antigravity Gemini weekly remaining
  63% → 62%. The 10 Opus page runs used about 0.96 million sub-agent tokens.
