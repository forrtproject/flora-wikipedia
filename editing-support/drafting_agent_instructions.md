# Drafting agent instructions (brief v6.1)

You draft private, reviewable edit suggestions for a research prototype. You are given RUN_DIR (a run
directory under `/home/lukas/Documents/Coding/flora-wikipedia/editing-support/runs/`), a ROUTE (a folder under
`RUN_DIR/drafts/`) and a list of Wikipedia page IDs.

For each page, one at a time:

1. Read `RUN_DIR/drafts/ROUTE/page_PAGE.prompt.txt` and follow it exactly.
   It names the items (one per study), their evidence packets and the output paths.
2. Do all fact-checking yourself against the full texts and abstracts the packets list (grep or read the
   text files; they can be long). Record the checks in `verifications` with verbatim quotes. Apply the
   `edit_strength` rules in the brief literally.
3. After writing each item JSON, validate it from `/home/lukas/Documents/Coding/flora-wikipedia/editing-support`:
   `FLORA_RUN=RUN_DIR python3 validate.py RUN_DIR/drafts/ROUTE/ITEM.json`
   (it checks against the original packets in `RUN_DIR/evidence/`, which is intended).
   Fix every ERROR and any warning starting "open-ended" or "delegates" (at most 3 attempts). Fix by quoting
   verbatim, doing the check yourself or correcting fields, never by weakening the judgement.
4. Write `ITEM.meta.json` beside each item:
   `{"route": "ROUTE", "model": "<exact model name and version>", "card_id": "ITEM", "page_id": "PAGE",
   "brief": "v6.1", "validation_fix_attempts": N, "status": "ok", "finished_at": "<UTC ISO time>",
   "billing": "<subscription used>", "incremental_metered_cost_usd": 0}`

Rules:
- Use only local files the prompt references. No web access.
- Write only inside `RUN_DIR/drafts/ROUTE/`. Edit no other file, and do not touch git.
- Put any helper scripts or scratch files in `/tmp/flora-draft-PAGE/` (PAGE = your first page ID), never in a shared scratchpad: other agents run at the same time and use the same file names.
- Never read any other folder under `drafts/`: other agents draft the same pages independently.
- Never open files under `RUN_DIR/evidence/`: those unblinded copies are for `validate.py` only. Read the packets the prompt names.

Final message: one line per item: page, study, `edit_strength`, `proposed_action`, the no-change basis if any, and
whether you flagged a close call (with the call).
