-- Shared review storage for the review-card site (issue #10).
-- Run once in the Supabase SQL editor of a new project. Safe to re-run: it replaces the functions and
-- keeps existing rows.
--
-- Access model. The site is static and ships the project's public ("anon"/publishable) key, so anyone
-- with the page can call this API. Row-level security is on for every table with no policies, so the
-- anon role cannot read or write tables directly. All access goes through the functions below, which
-- run as their owner (security definer), validate their input, and expose only public fields.
--
-- Identity. A reviewer ID such as BS#1312 (initials + four digits) is the login. It is never returned by
-- board(): other people see initials and a random public_id. Four digits stop accidental mix-ups and
-- casual impersonation, not a determined attacker (10,000 guesses); see README.md.

-- The cards on the site. Filled by pages.sql (make_pages_sql.py); the functions refuse any other page.
create table if not exists pages (
  page_id text primary key check (page_id ~ '^[0-9]{1,12}$'),
  title   text not null default ''
);

create table if not exists reviewers (
  reviewer_id text primary key check (reviewer_id ~ '^[A-Z]{1,4}#[0-9]{4}$'),
  public_id   uuid not null unique default gen_random_uuid(),
  initials    text not null check (initials ~ '^[A-Z]{1,4}$'),
  email       text check (email is null or (length(email) <= 254 and email ~ '^[^@\s]+@[^@\s]+$')),
  created_at  timestamptz not null default now()
);

-- One record per reviewer and card (page). `record` keeps the site's existing per-page record shape:
-- page_id, page_title, reviewed_revision_id, items {card_id: decision}, other_fix_done,
-- draft_usefulness, notes, outcome ('done' or 'review', shown as "second pass"; absent when no publication has a
-- final decision), reviewer (initials), live_revision_checked, live_checked_at, updated_at.
-- A card's state is the outcome of its most recent save that has one (computed in the site).
create table if not exists reviews (
  page_id     text not null check (page_id ~ '^[0-9]{1,12}$'),
  reviewer_id text not null references reviewers on delete cascade,
  record      jsonb not null,
  updated_at  timestamptz not null default now(),
  primary key (page_id, reviewer_id)
);
-- Retired with the two-person audit (replaced by "done" / "second pass" on each saved review).
drop function if exists save_audit(text, text, boolean, text);
drop table if exists audits;
alter table reviews drop column if exists decided_at;

-- "I'm reviewing this now". Shown as "Under review" for 24 hours unless switched off or a review is saved.
create table if not exists claims (
  page_id     text not null check (page_id ~ '^[0-9]{1,12}$'),
  reviewer_id text not null references reviewers on delete cascade,
  started_at  timestamptz not null default now(),
  primary key (page_id, reviewer_id)
);

-- Inline flags on AI-generated interpretation blocks (issue #24). Works without signing in;
-- reviewer_id is stored when signed in and null otherwise.
create table if not exists ai_flags (
  id          bigserial primary key,
  page_id     text not null check (page_id ~ '^[0-9]{1,12}$'),
  section_key text not null check (length(section_key) between 1 and 160),
  note        text check (note is null or length(note) <= 1000),
  reviewer_id text references reviewers on delete set null,
  created_at  timestamptz not null default now()
);
create index if not exists ai_flags_page_idx on ai_flags (page_id, created_at desc);

alter table pages     enable row level security;
alter table reviewers enable row level security;
alter table reviews   enable row level security;
alter table claims    enable row level security;
alter table ai_flags  enable row level security;
revoke all on pages, reviewers, reviews, claims, ai_flags from anon, authenticated;
revoke all on sequence ai_flags_id_seq from anon, authenticated;

-- Caps that bound what a script holding the public key can do.
create or replace function _limits() returns jsonb language sql immutable as
$$ select '{"reviewers": 300, "record_bytes": 20000, "ai_flags": 5000, "ai_flag_note_chars": 500, "ai_flag_section_chars": 120}'::jsonb $$;

create or replace function _who(p_reviewer_id text) returns text
language plpgsql stable security definer set search_path = public as $$
declare v text;
begin
  select reviewer_id into v from reviewers where reviewer_id = upper(trim(p_reviewer_id));
  if v is null then raise exception 'unknown reviewer ID' using errcode = '28000'; end if;
  return v;
end $$;

create or replace function _page(p_page_id text) returns text
language plpgsql stable security definer set search_path = public as $$
begin
  if not exists (select 1 from pages where page_id = p_page_id) then
    raise exception 'unknown page (run pages.sql for the current cards)' using errcode = '22023'; end if;
  return p_page_id;
end $$;

-- Create a reviewer ID. p_number picks the four digits (if free); otherwise a free one is drawn.
create or replace function register_reviewer(p_initials text, p_email text default null, p_number int default null)
returns jsonb language plpgsql volatile security definer set search_path = public as $$
declare ini text := upper(regexp_replace(coalesce(p_initials, ''), '[^A-Za-z]', '', 'g'));
        id text; tries int := 0;
begin
  if ini !~ '^[A-Z]{1,4}$' then raise exception 'initials must be 1 to 4 letters' using errcode = '22023'; end if;
  if (select count(*) from reviewers) >= (_limits()->>'reviewers')::int then
    raise exception 'reviewer limit reached' using errcode = '53400'; end if;
  if p_number is not null then
    if p_number not between 0 and 9999 then raise exception 'number must have four digits' using errcode = '22023'; end if;
    id := ini || '#' || lpad(p_number::text, 4, '0');
    if exists (select 1 from reviewers where reviewer_id = id) then
      raise exception 'that ID is taken' using errcode = '23505'; end if;
  else
    loop
      id := ini || '#' || lpad(floor(random() * 10000)::int::text, 4, '0');
      exit when not exists (select 1 from reviewers where reviewer_id = id);
      tries := tries + 1;
      if tries > 200 then raise exception 'no free number' using errcode = '53400'; end if;
    end loop;
  end if;
  insert into reviewers (reviewer_id, initials, email) values (id, ini, nullif(trim(p_email), ''));
  return jsonb_build_object('reviewer_id', id, 'initials', ini, 'public_id', (select public_id from reviewers where reviewer_id = id));
end $$;

create or replace function sign_in(p_reviewer_id text) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('reviewer_id', reviewer_id, 'initials', initials, 'public_id', public_id)
  from reviewers where reviewer_id = upper(trim(p_reviewer_id))
$$;

-- Save (insert or replace) the caller's record for one page. Saving ends the caller's "under review" claim.
create or replace function save_review(p_reviewer_id text, p_page_id text, p_record jsonb) returns timestamptz
language plpgsql volatile security definer set search_path = public as $$
declare me text := _who(p_reviewer_id); ini text; now_ts timestamptz := now();
begin
  perform _page(p_page_id);
  if jsonb_typeof(p_record) <> 'object' or pg_column_size(p_record) > (_limits()->>'record_bytes')::int then
    raise exception 'record too large or malformed' using errcode = '22023'; end if;
  if jsonb_typeof(coalesce(p_record->'items', '{}')) <> 'object' or exists (
       select 1 from jsonb_each_text(coalesce(p_record->'items', '{}'))
       where value not in ('edit', 'talk', 'no_change', 'later', 'skip')) then
    raise exception 'unknown decision' using errcode = '22023'; end if;
  if p_record ? 'outcome' and coalesce(p_record->>'outcome', '') not in ('done', 'review') then
    raise exception 'outcome must be done or review' using errcode = '22023'; end if;
  select initials into ini from reviewers where reviewer_id = me;
  insert into reviews (page_id, reviewer_id, record, updated_at)
  values (p_page_id, me, p_record || jsonb_build_object('page_id', p_page_id, 'reviewer', ini), now_ts)
  on conflict (page_id, reviewer_id) do update set record = excluded.record, updated_at = excluded.updated_at;
  delete from claims where page_id = p_page_id and reviewer_id = me;
  return now_ts;
end $$;

-- Delete the caller's saved review for one page (issue #10). Returns true if a review was removed.
create or replace function delete_review(p_reviewer_id text, p_page_id text) returns boolean
language plpgsql volatile security definer set search_path = public as $$
declare me text := _who(p_reviewer_id); n int;
begin
  perform _page(p_page_id);
  delete from reviews where page_id = p_page_id and reviewer_id = me;
  get diagnostics n = row_count;
  return n > 0;
end $$;

-- Flag an AI-generated interpretation block ("This doesn't seem right", issue #24).
-- Does not require sign-in: reviewer_id is validated and attached when provided, else null.
create or replace function flag_ai_interpretation(
  p_page_id text,
  p_section_key text,
  p_note text default null,
  p_reviewer_id text default null
) returns timestamptz
language plpgsql volatile security definer set search_path = public as $$
declare
  sec text := trim(coalesce(p_section_key, ''));
  txt text := nullif(trim(coalesce(p_note, '')), '');
  me  text := null;
  now_ts timestamptz := now();
begin
  perform _page(p_page_id);
  if sec = '' or length(sec) > (_limits()->>'ai_flag_section_chars')::int or sec !~ '^[A-Za-z0-9._:/-]+$' then
    raise exception 'invalid section key' using errcode = '22023'; end if;
  if txt is not null and length(txt) > (_limits()->>'ai_flag_note_chars')::int then
    raise exception 'note too long' using errcode = '22023'; end if;
  if nullif(trim(coalesce(p_reviewer_id, '')), '') is not null then
    me := _who(p_reviewer_id);
  end if;
  if (select count(*) from ai_flags) >= (_limits()->>'ai_flags')::int then
    raise exception 'flag limit reached' using errcode = '53400'; end if;
  insert into ai_flags (page_id, section_key, note, reviewer_id, created_at)
  values (p_page_id, sec, txt, me, now_ts);
  return now_ts;
end $$;

create or replace function set_claim(p_reviewer_id text, p_page_id text, p_on boolean) returns void
language plpgsql volatile security definer set search_path = public as $$
declare me text := _who(p_reviewer_id);
begin
  perform _page(p_page_id);
  if p_on then
    insert into claims (page_id, reviewer_id) values (p_page_id, me)
    on conflict (page_id, reviewer_id) do update set started_at = now();
  else
    delete from claims where page_id = p_page_id and reviewer_id = me;
  end if;
end $$;

-- Everything the list and cards need, without reviewer IDs or emails.
create or replace function board() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'reviews', coalesce((select jsonb_agg(jsonb_build_object('page_id', v.page_id, 'public_id', r.public_id,
                 'initials', r.initials, 'record', v.record - 'reviewer_id', 'updated_at', v.updated_at))
               from reviews v join reviewers r using (reviewer_id)), '[]'),
    'claims', coalesce((select jsonb_agg(jsonb_build_object('page_id', c.page_id, 'public_id', r.public_id,
                 'initials', r.initials, 'started_at', c.started_at))
               from claims c join reviewers r using (reviewer_id) where c.started_at > now() - interval '24 hours'), '[]'))
$$;

-- The caller's own records, to restore them in a new browser.
create or replace function my_reviews(p_reviewer_id text) returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(record || jsonb_build_object('updated_at', updated_at)), '[]')
  from reviews where reviewer_id = _who(p_reviewer_id)
$$;

revoke execute on function _who(text), _page(text), _limits() from public, anon, authenticated;
grant execute on function register_reviewer(text, text, int), sign_in(text), save_review(text, text, jsonb),
  delete_review(text, text), flag_ai_interpretation(text, text, text, text),
  set_claim(text, text, boolean), board(), my_reviews(text) to anon, authenticated;
