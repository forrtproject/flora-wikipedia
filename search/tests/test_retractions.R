# Synthetic run: checks the retraction-signal classifier in R/11_retractions.R.
script <- sub("^--file=", "", grep("^--file=", commandArgs(), value = TRUE)[1])
root <- normalizePath(file.path(dirname(script), ".."))
tmp <- tempfile("retraction-tests-"); dir.create(tmp)
Sys.setenv(FLORA_PROJECT_ROOT = root, FLORA_RUN_DIR = tmp, FLORA_LANG = "en", FLORA_OFFLINE = "1")
source(file.path(root, "R/05_audit.R"))
check <- function(ok, name) { if (!isTRUE(ok)) stop(name); cat("PASS:", name, "\n") }
dir.create(file.path(WIKITEXT_DIR, "en"), recursive = TRUE)
pages <- c(
  `1` = "== Findings ==\n\nPeople do X.<ref>{{cite journal|doi=10.1234/prose}}</ref> The study was later retracted.\n",
  `2` = "== Findings ==\n\nPeople do Y.<ref>{{cite journal|doi=10.1234/tag}}{{Retracted|doi=10.1234/tagnotice}}</ref>\n",
  `3` = "== Findings ==\n\nPeople do Z.<ref>{{cite journal|doi=10.1234/none}}</ref>\n",
  `4` = "== Further reading ==\n* {{cite journal|doi=10.1234/old}}\n",
  `5` = "== Selected works ==\n* {{cite journal|doi=10.1234/list}} {{retracted|doi=10.1234/listnotice}}\n* Other\n\n== Retractions ==\n\nOne paper was retracted in 2020.\n")
for (id in names(pages)) writeLines(pages[[id]], file.path(WIKITEXT_DIR, "en", paste0(id, ".txt")))
flora <- tibble(pair_id = 1:5, doi_o_norm = c("10.1234/prose", "10.1234/tag", "10.1234/none", "10.1234/old", "10.1234/list"),
  doi_r_norm = c("10.1234/prosenotice", "10.1234/tagnotice", "10.0000/retraction-watch-notice-missing-9", "10.1234/oldnotice", "10.1234/listnotice"),
  outcome = "retracted", type = "retraction", source = "Retraction Watch",
  self_identified_replication = NA, replication_intent_confidence = NA_character_,
  title_o = paste("Paper", 1:5), subject = c("(SOC) Psychology;", "", "", "", ""),
  retraction_reason = c("Fake Data;", "Fake Data;", "Fake Data;", "Withdrawn as Out of Date;", "Error in Data;"),
  notice_doi_missing = c(FALSE, FALSE, TRUE, FALSE, FALSE))
write_parquet(flora, file.path(DATA_DIR, "flora_normalised.parquet"))
hits <- tibble(lang = "en", doi_query = flora$doi_o_norm, doi = flora$doi_o_norm, pageid = 1:5,
  page_title = paste("Page", 1:5), url_hit = "", n_hits = 1L, queried_at = "")
write_parquet(hits, file.path(DATA_DIR, "exturlusage_en.parquet"))
write_parquet(tibble(lang = "en", pageid = 1:5, title = paste("Page", 1:5), revid = 100L + 1:5,
  revision_timestamp = "", retrieved_at = ""), file.path(DATA_DIR, "wikitext_meta.parquet"))
build_audit(); build_contexts()
write_json(list(language = "en"), file.path(OUTPUT_DIR, "summary.json"), auto_unbox = TRUE)
source(file.path(root, "R/11_retractions.R"))
out <- read.csv(file.path(OUTPUT_DIR, "retraction_signals.csv"))
status <- setNames(out$status, out$doi_o_norm)
check(status[["10.1234/prose"]] == "'retract' in paragraph or section heading", "prose mention detected")
check(status[["10.1234/tag"]] == "flagged in citation only" && out$template_on_citation[out$doi_o_norm == "10.1234/tag"],
      "template inside ref is not prose")
check(status[["10.1234/none"]] == "no retraction signal detected" && !out$notice_doi_on_page[out$doi_o_norm == "10.1234/none"],
      "placeholder notice never counts as co-citation")
check(out$kind[out$doi_o_norm == "10.1234/old"] == "superseded or replaced", "out-of-date withdrawal separated")
check(identical(reason_group(c("Plagiarism of Text;+Falsification/Fabrication of Data;", "Error in Data;Plagiarism of Text;",
  "Lack of IRB/IACUC Approval and/or Compliance;", "Investigation by ORI;Misconduct by Author;", NA)),
  c("fabrication or manipulation", "error or unreliable results", "ethics or publication process", "unclear", "unclear")),
  "reason group takes the most serious tag")
check(status[["10.1234/list"]] == "flagged in citation only", "list-entry template detected; later section ignored")
s <- read_json(file.path(OUTPUT_DIR, "summary.json"), simplifyVector = TRUE)
check(s$retractions$retraction$page_paper_combinations == 4 && s$retractions$retraction_social_science$page_paper_combinations == 1,
      "summary splits kind and social science")
idx <- read.csv(file.path(OUTPUT_DIR, "retraction_index.csv"))
check(nrow(idx) == 5 && idx$kind[idx$doi == "10.1234/old"] == "superseded or replaced" &&
      idx$notice_dois[idx$doi == "10.1234/none"] %in% c("", NA), "index lists every retracted DOI without placeholders")
unlink(tmp, recursive = TRUE)
cat("All retraction tests passed\n")
