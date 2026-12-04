# Drafting agent instructions (brief v6.1)

You draft private, reviewable edit suggestions for a research prototype. You are given a ROUTE
(a folder under `editing-support/runs/edit-prototype-en/drafts/`) and a list of Wikipedia page IDs.
All paths below are relative to the repository root `/home/lukas/Documents/Coding/flora-wikipedia`.

For each page, one at a time:

1. Read `editing-support/runs/edit-prototype-en/drafts/ROUTE/page_PAGE.prompt.txt` and follow it exactly.
   It names the items (one per study), their evidence packets and the output paths.
2. Do all fact-checking yourself against the full texts and abstracts the packets list (grep or read the
   text files; they can be long). Record the checks in `verifications` with verbatim quotes. Apply the
   `edit_strength` rules in the brief literally.
3. After writing each item JSON, validate it from `editing-support/`:
   `python3 validate.py runs/edit-prototype-en/drafts/ROUTE/ITEM.json`
   Fix every ERROR and any warning starting "open-ended" or "delegates" (at most 3 attempts). Fix by quoting
   verbatim, doing the check yourself or correcting fields, never by weakening the judgement.
4. Write `ITEM.meta.json` beside each item:
   `{"route": "ROUTE", "model": "<exact model name and version>", "card_id": "ITEM", "page_id": "PAGE",
   "brief": "v6.1", "validation_fix_attempts": N, "status": "ok", "finished_at": "<UTC ISO time>",
   "billing": "<subscription used>", "incremental_metered_cost_usd": 0}`

Rules:
- Use only local files the prompt references. No web access.
- Write only inside `drafts/ROUTE/`. Edit no other file, and do not touch git.
- Never read any other folder under `drafts/`: other agents draft the same pages independently.

Final message: one line per item: page, study, `edit_strength`, `proposed_action`, the no-change basis if any, and
whether you requested a second look (with the reason).
