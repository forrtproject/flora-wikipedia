# Reconciliation brief (brief v6.1): one joint suggestion from two independent drafts

Two drafting agents coded the same Wikipedia article independently, from the same evidence packets
and the same drafting brief. Your job is to produce one joint suggestion per item that is as accurate
as the evidence allows. You are not averaging and you are not voting: where the drafts differ, check
the sources and the Wikipedia article yourself and record the reading the evidence supports. That may
be Draft 1's, Draft 2's or neither.

## Inputs (per page)

- The drafting prompt: `{prompt_path}`. It contains the full drafting brief, the schema and the item
  list with the evidence packet for each item. Its rules apply to your output unchanged, including the
  `edit_strength` rules, the no-change basis order, the evidence honesty rules and the fixed terms.
  Ignore the output folder it names: write to the folder given below.
- Draft 1 and Draft 2 for each item:

{draft_list}

The drafts are in random order. Their authorship is withheld; do not guess it.

## Method

1. Read the drafting prompt, every packet and the whole Wikipedia article (`article_plain.txt`), as a
   drafting agent would. Then read both drafts.
2. List every material difference between the drafts, item by item. Material means a difference in:
   the claim sites; `article_scope` or `citation_function`; `article_use`; any field of a
   `replications_assessed` entry (`method`, `tested_result`, `bears_on_article_claim`,
   `result_vs_article_claim`, `already_on_page`, `page_quote`, `report_accurate`); `proposed_action`;
   `edit_strength`; `no_change_basis`; the content points or sources proposed; a verification verdict;
   or a factual statement that only one draft makes. Differences of wording alone are not material.
3. Resolve each material difference against the sources: the full texts and abstracts the packets list,
   and the Wikipedia article text. Then apply the brief's rules to the resolved facts. Do not prefer
   the more cautious or the more active draft as such; the evidence and the rules decide.
4. Where the drafts agree, keep their reading unless you find a clear error in the sources. Record any
   such correction like a difference.
5. Write the joint suggestion. You may reuse text and quotes from either draft, but every quote must
   still be verbatim in its source (the validator checks this).

## Output

For each item, write the joint suggestion to `{out_dir}/<item>.json`: one JSON object matching the
schema in the drafting prompt, `card_id` set to the item ID and `brief_version` set to `v6.1`.
Set `second_look.requested` to `true` if either draft requested a second look, with the drafts' reasons
combined in `reason`; it records why the page was reconciled. It is not a material difference.

Validate each file from `/home/lukas/Documents/Coding/flora-wikipedia/editing-support`:
`python3 validate.py {out_dir_rel}/<item>.json`
Fix every ERROR and any warning starting "open-ended" or "delegates" (at most 3 attempts), never by
weakening the judgement.

Then write `{out_dir}/<item>.meta.json`:

```
{{"route": "{route}", "model": "<exact model name and version>", "card_id": "<item>", "page_id": "<page>",
 "brief": "v6-reconcile", "validation_fix_attempts": N, "status": "ok", "finished_at": "<UTC ISO time>",
 "billing": "<subscription used>", "incremental_metered_cost_usd": 0,
 "reconciliation": [{{"field": "...", "draft_1": "...", "draft_2": "...", "chosen": "draft_1 | draft_2 | neither | both agreed",
                     "reason": "one or two sentences naming the source passage that decided it"}}]}}
```

List every material difference in `reconciliation`, including corrections where both drafts agreed.
An empty list means the drafts did not differ materially.

Rules: use only local files the prompt and drafts reference; no web access. Write only inside
`{out_dir}`. Do not touch git. Do not read any other folder under `drafts/`.

Final message: one line per item: page, study, joint `edit_strength`, `proposed_action`, and the number
of material differences resolved in favour of Draft 1, Draft 2 and neither.
