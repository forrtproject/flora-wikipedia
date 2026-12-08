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

-- "Doesn't seem right" reports on a piece of AI text on a card (issue #24), kept to improve the cards and for
-- reporting. Anyone may send one; it is linked to a reviewer only when they are signed in. `target` names the
-- part of the card (suggestion, call:N, match, check:N, assessment); `ai_text` is the text the reader saw.
create table if not exists ai_flags (
  id          bigint generated always as identity primary key,
  page_id     text not null check (page_id ~ '^[0-9]{1,12}$'),
  card_id     text not null check (card_id ~ '^[A-Za-z0-9_-]{1,64}$'),
  target      text not null check (target ~ '^[a-z_]{1,20}(:[0-9]{1,3})?$'),
  ai_text     text not null default '' check (length(ai_text) <= 4000),
  comment     text not null default '' check (length(comment) <= 2000),
  build_id    text not null default '' check (length(build_id) <= 64),
  reviewer_id text references reviewers on delete set null,
  created_at  timestamptz not null default now()
);

alter table pages     enable row level security;
alter table reviewers enable row level security;
alter table reviews   enable row level security;
alter table claims    enable row level security;
alter table ai_flags  enable row level security;
revoke all on pages, reviewers, reviews, claims, ai_flags from anon, authenticated;

-- Caps that bound what a script holding the public key can do.
create or replace function _limits() returns jsonb language sql immutable as
$$ select '{"reviewers": 300, "record_bytes": 20000, "ai_flags": 5000}'::jsonb $$;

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

-- Delete the caller's own record for one page (saved by mistake, or superseded by someone else's review).
-- Returns false if there was nothing to delete.
create or replace function delete_review(p_reviewer_id text, p_page_id text) returns boolean
language plpgsql volatile security definer set search_path = public as $$
declare me text := _who(p_reviewer_id); n int;
begin
  delete from reviews where page_id = p_page_id and reviewer_id = me;
  get diagnostics n = row_count;
  return n > 0;
end $$;

-- Log a "Doesn't seem right" report. p_reviewer_id is optional; an unknown ID is refused.
create or replace function flag_ai(p_page_id text, p_card_id text, p_target text, p_ai_text text,
  p_comment text default '', p_build_id text default '', p_reviewer_id text default null) returns bigint
language plpgsql volatile security definer set search_path = public as $$
declare me text; new_id bigint;
begin
  perform _page(p_page_id);
  if nullif(trim(coalesce(p_reviewer_id, '')), '') is not null then me := _who(p_reviewer_id); end if;
  if (select count(*) from ai_flags) >= (_limits()->>'ai_flags')::int then
    raise exception 'report limit reached' using errcode = '53400'; end if;
  insert into ai_flags (page_id, card_id, target, ai_text, comment, build_id, reviewer_id)
  values (p_page_id, p_card_id, p_target, left(coalesce(p_ai_text, ''), 4000), left(trim(coalesce(p_comment, '')), 2000),
          left(coalesce(p_build_id, ''), 64), me)
  returning id into new_id;
  return new_id;
end $$;

-- All reports, for organisers' summaries. Like review notes, they are visible to anyone with the site;
-- reporters appear by initials only.
create or replace function ai_flag_list() returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', f.id, 'page_id', f.page_id, 'page_title', p.title, 'card_id', f.card_id,
           'target', f.target, 'ai_text', f.ai_text, 'comment', f.comment, 'build_id', f.build_id,
           'initials', r.initials, 'created_at', f.created_at) order by f.id), '[]')
  from ai_flags f left join pages p using (page_id) left join reviewers r using (reviewer_id)
$$;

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
  set_claim(text, text, boolean), board(), my_reviews(text), delete_review(text, text),
  flag_ai(text, text, text, text, text, text, text), ai_flag_list() to anon, authenticated;
