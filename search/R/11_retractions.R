# Retraction signals for runs whose input pairs retracted papers with their notices
# (scripts/pin_retractions.py). For each page citing a retracted paper, record whether the
# retraction is visible: the notice DOI anywhere on the page, a {{Retracted}}-family
# template on the citation, or "retract" in the surrounding prose or section heading.
# These are screening signals; none shows that the article's claim is (un)affected.
source(file.path(Sys.getenv("FLORA_PROJECT_ROOT", unset = getwd()), "R/00_config.R"))

RETRACTED_TEMPLATE <- regex("\\{\\{\\s*(retracted|retraction)\\b", ignore_case = TRUE)
RETRACT_WORD <- regex("retract", ignore_case = TRUE)
# Withdrawals of out-of-date versions (mostly Cochrane updates) and retract-and-replace
# notices do not discredit the finding; they are reported separately.
SUPERSEDED_REASONS <- c("Withdrawn as Out of Date", "Retract and Replace")
ADMIN_REASONS <- c("Removed", "Date of Article and/or Notice Unknown", "Upgrade/Update of Prior Notice(s)",
                   "Notice - Limited or No Information")
is_superseded <- function(reason) vapply(str_split(coalesce(reason, ""), ";"), function(r) {
  r <- str_remove(str_trim(r[nzchar(str_trim(r))]), "^\\+")
  any(r %in% SUPERSEDED_REASONS) && all(r %in% c(SUPERSEDED_REASONS, ADMIN_REASONS))
}, logical(1))
# Reason groups from Retraction Watch's tags; a row takes the most serious group present.
# Generic tags (investigations, misconduct without a stated form) leave the group unclear.
REASON_GROUPS <- list(
  "fabrication or manipulation" = c("Falsification/Fabrication of Data", "Falsification/Fabrication of Image",
    "Falsification/Fabrication of Results", "Manipulation of Images", "Manipulation of Results",
    "Hoax Paper", "Paper Mill", "Computer-Aided Content or Computer-Generated Content"),
  "error or unreliable results" = c("Concerns/Issues about Data", "Unreliable Results and/or Conclusions",
    "Concerns/Issues about Results and/or Conclusions", "Error in Results and/or Conclusions",
    "Error in Analyses", "Error in Data", "Unreliable Data", "Results Not Reproducible",
    "Duplication of/in Image", "Concerns/Issues about Image", "Error in Image", "Unreliable Image",
    "Original Data and/or Images not Provided and/or not Available", "Error in Methods",
    "Concerns/Issues about Methods", "Error in Materials", "Contamination of Materials",
    "Contamination of Cell Lines/Tissues", "Error in Cell Lines/Tissues", "Duplication of Data",
    "Bias Issues or Lack of Balance"),
  "ethics or publication process" = c("Plagiarism of/in Article", "Plagiarism of Text", "Plagiarism of Image",
    "Plagiarism of Data", "Euphemisms for Plagiarism", "Duplication of/in Article", "Duplication of Text",
    "Euphemisms for Duplication", "Salami Slicing", "Compromised Peer Review", "Rogue Editor",
    "Concerns/Issues about Authorship/Affiliation", "False/Forged Authorship", "False/Forged Affiliation",
    "Lack of IRB/IACUC Approval and/or Compliance", "Informed/Patient Consent - None/Withdrawn",
    "Concerns/Issues about Human Subject Welfare", "Concerns/Issues about Animal Welfare",
    "Ethical Violations by Author", "Conflict of Interest", "Copyright Claims", "Breach of Policy by Author",
    "Concerns/Issues about Referencing/Attributions", "Cites Retracted Work", "Legal Reasons and/or Threats",
    "Lack of Approval from Company/Institution", "Lack of Approval from Third Party", "Lack of Approval from Author",
    "Duplication of Content through Error by Journal/Publisher", "Error by Journal/Publisher", "Error in Text"))
REASON_LEVELS <- c(names(REASON_GROUPS), "unclear")
reason_group <- function(reason) vapply(str_split(coalesce(reason, ""), ";"), function(r) {
  r <- str_remove(str_trim(r), "^\\+")
  hit <- vapply(REASON_GROUPS, function(g) any(r %in% g), logical(1))
  if (any(hit)) names(REASON_GROUPS)[which(hit)[1]] else "unclear"
}, character(1))
STATUS_LEVELS <- c("no retraction signal detected", "'retract' elsewhere on page",
                   "flagged in citation only", "'retract' in paragraph or section heading")

strip_refs <- function(x) {
  x <- str_remove_all(x, regex("<ref\\b[^>]*/>", ignore_case = TRUE))
  x <- str_remove_all(x, regex("<ref\\b[^>]*>.*?</ref>", ignore_case = TRUE, dotall = TRUE))
  str_remove_all(x, regex("\\{\\{\\s*(retracted|retraction)\\b[^{}]*\\}\\}", ignore_case = TRUE))
}

# Citation text: the enclosing <ref> when present, else the rest of the line (list entries).
citation_window <- function(lang, pageid, pos, ref_block) {
  if (!is.na(ref_block)) return(ref_block)
  path <- file.path(WIKITEXT_DIR, lang, paste0(pageid, ".txt"))
  text <- paste(readLines(path, warn = FALSE, encoding = "UTF-8"), collapse = "\n")
  str_extract(str_sub(text, pos), "^[^\\n]*")
}

retraction_signals <- function() {
  flora <- read_parquet(file.path(DATA_DIR, "flora_normalised.parquet"))
  long <- read_parquet(file.path(OUTPUT_DIR, "audit_long.parquet"))
  contexts <- read_parquet(file.path(OUTPUT_DIR, "citation_contexts.parquet")) |>
    filter(doi_role == "original")
  meta <- read_parquet(file.path(DATA_DIR, "wikitext_meta.parquet"))
  missing_notice <- flora$doi_r_norm[flora$notice_doi_missing %in% c(TRUE, "TRUE")]

  notice <- long |> group_by(lang, pageid, page_title, doi_o_norm) |>
    summarise(notice_doi_on_page = any(r_also_cited & !doi_r_norm %in% missing_notice),
              .groups = "drop")

  occ <- contexts |> distinct(lang, pageid, doi, match_pos, .keep_all = TRUE)
  occ$citation <- vapply(seq_len(nrow(occ)), function(i)
    citation_window(occ$lang[i], occ$pageid[i], occ$match_pos[i], occ$ref_block[i]), character(1))
  occ <- occ |> mutate(
    template_on_citation = str_detect(coalesce(citation, ""), RETRACTED_TEMPLATE),
    prose_mentions_retraction = str_detect(strip_refs(coalesce(paragraph, "")), RETRACT_WORD),
    section_mentions_retraction = str_detect(coalesce(section, ""), RETRACT_WORD))
  per_cite <- occ |> group_by(lang, pageid, doi_o_norm = doi) |>
    summarise(n_occurrences = n(),
              template_on_citation = any(template_on_citation),
              prose_mentions_retraction = any(prose_mentions_retraction),
              section_mentions_retraction = any(section_mentions_retraction),
              sections = paste(unique(na.omit(section)), collapse = " | "), .groups = "drop")

  page_word <- notice |> distinct(lang, pageid) |> mutate(page_mentions_retraction = map2_lgl(lang, pageid,
    function(l, p) {
      text <- paste(readLines(file.path(WIKITEXT_DIR, l, paste0(p, ".txt")), warn = FALSE,
                              encoding = "UTF-8"), collapse = "\n")
      str_detect(strip_refs(text), RETRACT_WORD)
    }))

  paper <- flora |> group_by(doi_o_norm) |>
    summarise(across(any_of(c("title_o", "author_o", "journal_o", "year_o", "subject",
                              "retraction_reason", "retraction_date")), first),
              notice_dois = paste(setdiff(unique(doi_r_norm), missing_notice), collapse = "; "),
              .groups = "drop")
  # Lookup of every retracted DOI in scope, for the editing-support packets and cards.
  write_csv(paper |> mutate(kind = if_else(is_superseded(retraction_reason), "superseded or replaced", "retraction"),
                            reason_group = reason_group(retraction_reason)) |> rename(doi = doi_o_norm),
            file.path(OUTPUT_DIR, "retraction_index.csv"))

  out <- notice |>
    left_join(per_cite, by = c("lang", "pageid", "doi_o_norm")) |>
    left_join(page_word, by = c("lang", "pageid")) |>
    left_join(paper, by = "doi_o_norm") |>
    left_join(meta |> select(lang, pageid, revid), by = c("lang", "pageid")) |>
    mutate(across(c(template_on_citation, prose_mentions_retraction, section_mentions_retraction),
                  ~ coalesce(.x, FALSE)),
           social_science = str_detect(coalesce(subject, ""), fixed("(SOC)")),
           kind = if_else(is_superseded(retraction_reason), "superseded or replaced", "retraction"),
           reason_group = reason_group(retraction_reason),
           status = case_when(
             prose_mentions_retraction | section_mentions_retraction ~ STATUS_LEVELS[4],
             template_on_citation | notice_doi_on_page ~ STATUS_LEVELS[3],
             page_mentions_retraction ~ STATUS_LEVELS[2],
             TRUE ~ STATUS_LEVELS[1]),
           page_url = paste0("https://", lang, ".wikipedia.org/wiki/", vapply(page_title,
             function(x) URLencode(gsub(" ", "_", x), reserved = TRUE), character(1))),
           revision_url = if_else(!is.na(revid), paste0("https://", lang,
             ".wikipedia.org/w/index.php?oldid=", revid), NA_character_)) |>
    arrange(kind != "retraction", match(status, STATUS_LEVELS), match(reason_group, REASON_LEVELS),
            desc(social_science), page_title, doi_o_norm)
  write_csv(out, file.path(OUTPUT_DIR, "retraction_signals.csv"))

  tab <- function(d) as.list(table(factor(d$status, levels = STATUS_LEVELS)))
  part <- function(d) list(page_paper_combinations = nrow(d),
    retracted_papers = n_distinct(d$doi_o_norm), pages = n_distinct(d$pageid), status = tab(d),
    reason_group = as.list(table(factor(d$reason_group, levels = REASON_LEVELS))))
  summary <- read_json(file.path(OUTPUT_DIR, "summary.json"), simplifyVector = TRUE)
  finding <- filter(out, kind == "retraction")
  summary$retractions <- list(all = part(out), superseded_or_replaced = part(filter(out, kind != "retraction")),
    retraction = part(finding), retraction_social_science = part(filter(finding, social_science)))
  write_json(summary, file.path(OUTPUT_DIR, "summary.json"), auto_unbox = TRUE, pretty = TRUE)
  cli_alert_success("Retraction signals: {nrow(out)} page-paper combinations; wrote retraction_signals.csv")
  invisible(out)
}

retraction_signals()
