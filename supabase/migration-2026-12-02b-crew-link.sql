-- Migration 2026-12-02b: the crew mission link (design/crew-mission-link-final.html)
-- Run once in the Supabase SQL Editor (safe to re-run), then redeploy the app. Until it has run the
-- app works exactly as before: no Crew steps on the board, and crew.html says it is not in use.
--
-- What it is: one fixed link (crew.html) where each person on a board, permanent or on-call, sees
-- only their own mission for their next working day. A planner presses Send to crew; that saves a
-- FIXED COPY of every person's card for the board's day, and the crew page only ever reads copies,
-- never the live board. Later edits reach the crew on the next send. Nobody signs in with an account:
-- a person types their TRIGO ID (or, with none, their mobile number) and the board's 4-digit PIN once,
-- and that browser is then set up for them.
--
--   * boards.crew_link — the switch, per board (Settings -> Boards). Off: no Send to crew, and the
--     crew page answers "not in use for your board". boards.crew_reminder — when an unsent next
--     working day turns amber on the board (17:00 to begin with).
--   * crew_board_pins — the board's PIN. Kept as it is, not hashed: four digits are no secret from a
--     hash, and planners must be able to show it. Nobody reads the table directly (no policy); the
--     planner functions below hand it to someone with Edit on the Board.
--   * crew_phones — set-up browsers. Only a sha256 of the key is stored. A key is good for 30 days
--     (Settings -> Crew link) from its last use, until the PIN change that signs every phone out (epoch), until a planner
--     clears it, or until the person is deactivated.
--   * crew_attempts — wrong sign-ins, for the try limit: 5 from one browser, or 10 for one ID, in
--     15 minutes lock that for 15 minutes (all three set in Settings -> Crew link, app_settings). Rows older than a day are deleted as new ones come in.
--   * crew_sends / crew_cards — each send is numbered 1, 2, 3... per board and day, and holds one
--     card per person (jsonb). A card that differs from the person's card in the send before is
--     marked 'major' (host, mission, shift, hours, Leader, leave or PPE: the person is asked to press
--     Got it) or 'minor' (a remark, the crew list: it updates quietly). Withdraw hides the latest send
--     until the next one.
--   * crew_views — who opened which send, and who pressed Got it. Kept 90 days.
--   * The crew page calls three functions as the public (anon) key: crew_sign_in, crew_cards_for and
--     crew_confirm. They are the only way in; every crew table is closed to the public key.
--   * Planners call crew_status (anyone active: the four steps), and, with Edit on the Board,
--     crew_preview, crew_send, crew_withdraw, crew_pin, crew_set_pin and crew_clear_phone.
--   * On-call staff's cards leave out the customer and the other crew members' names, and show the mission number
--     and the remark; each of the four is a choice in Settings -> Crew link.

-- employees.active comes from migration-2026-08-23-employee-active.sql; added here too (the same
-- definition) so this file also runs where that one has not
alter table employees add column if not exists active boolean not null default true;

-- ===== the switch and the reminder time, per board =====
alter table boards add column if not exists crew_link boolean not null default false;
alter table boards add column if not exists crew_reminder time not null default '17:00';
-- the group message a planner copies after a send, per board (Settings -> Boards); NULL = the app's default text.
-- {board} {day} {link} in the first, {day} {time} {changed} {link} in the second (after Send again).
alter table boards add column if not exists crew_message text;
alter table boards add column if not exists crew_message_again text;

-- ===== tables =====
create table if not exists crew_board_pins (
  board_id   uuid primary key references boards(id) on delete cascade,
  pin        text not null check (pin ~ '^[0-9]{4}$'),
  epoch      integer not null default 1,
  changed_at timestamptz not null default now(),
  changed_by text
);

create table if not exists crew_phones (
  token_hash   text primary key,
  employee_id  uuid not null references employees(id) on delete cascade,
  board_id     uuid not null references boards(id) on delete cascade,
  epoch        integer not null,
  created_at   timestamptz not null default now(),
  last_used_at timestamptz not null default now(),
  cleared_at   timestamptz
);
create index if not exists crew_phones_employee_idx on crew_phones(employee_id);

create table if not exists crew_attempts (
  id  bigserial primary key,
  key text not null,
  at  timestamptz not null default now()
);
create index if not exists crew_attempts_key_idx on crew_attempts(key, at);

create table if not exists crew_sends (
  id           uuid primary key default gen_random_uuid(),
  board_id     uuid not null references boards(id) on delete cascade,
  plan_date    date not null,
  seq          integer not null,
  sent_at      timestamptz not null default now(),
  sent_by      text,
  withdrawn_at timestamptz,
  withdrawn_by text,
  unique (board_id, plan_date, seq)
);

create table if not exists crew_cards (
  send_id     uuid not null references crew_sends(id) on delete cascade,
  employee_id uuid not null references employees(id) on delete cascade,
  card        jsonb not null,
  change      text check (change in ('major', 'minor')),
  was         jsonb,
  primary key (send_id, employee_id)
);
create index if not exists crew_cards_employee_idx on crew_cards(employee_id);

create table if not exists crew_views (
  id          bigserial primary key,
  employee_id uuid not null references employees(id) on delete cascade,
  send_id     uuid not null references crew_sends(id) on delete cascade,
  kind        text not null check (kind in ('open', 'confirm')),
  at          timestamptz not null default now(),
  unique (employee_id, send_id, kind)
);

-- ===== row level security: closed, except reading sends and views (the planner's live steps) =====
alter table crew_board_pins enable row level security;
alter table crew_phones     enable row level security;
alter table crew_attempts   enable row level security;
alter table crew_sends      enable row level security;
alter table crew_cards      enable row level security;
alter table crew_views      enable row level security;

drop policy if exists "crew_sends read" on crew_sends;
create policy "crew_sends read" on crew_sends for select using ((select public.is_active()));
drop policy if exists "crew_views read" on crew_views;
create policy "crew_views read" on crew_views for select using ((select public.is_active()));

revoke all on crew_board_pins, crew_phones, crew_attempts, crew_cards from anon, authenticated;
revoke insert, update, delete on crew_sends, crew_views from anon, authenticated;
revoke all on crew_sends, crew_views from anon;

do $$
begin
  alter publication supabase_realtime add table crew_sends;
exception when duplicate_object then null;
end $$;
do $$
begin
  alter publication supabase_realtime add table crew_views;
exception when duplicate_object then null;
end $$;

-- ===== helpers =====
/* today in Thailand, whatever the server's time zone */
create or replace function public.crew_today()
returns date language sql stable set search_path = public, pg_temp as $fn$
  select (now() at time zone 'Asia/Bangkok')::date
$fn$;

create or replace function public.crew_hash(p_text text)
returns text language sql immutable set search_path = public, pg_temp as $fn$
  select encode(sha256(convert_to(coalesce(p_text, ''), 'UTF8')), 'hex')
$fn$;

/* "T1047", "t-1047", "1047" -> T1047; "086-551-2390", "+66 86 551 2390" -> 0865512390 */
create or replace function public.crew_norm_id(p_text text)
returns text language sql immutable set search_path = public, pg_temp as $fn$
  select case
    when s ~ '^T[0-9]{1,6}$' then s
    when s ~ '^[0-9]{1,6}$' then 'T' || s
    when s ~ '^\+?66[0-9]{8,9}$' then '0' || regexp_replace(s, '^\+?66', '')
    when s ~ '^0[0-9]{8,9}$' then s
    else null end
  from (select upper(regexp_replace(coalesce(p_text, ''), '[\s\-\.()]', '', 'g')) as s) x
$fn$;

/* One of the crew link's settings (Settings -> Crew link, app_settings), or its default when it is not set, is out of
   range, or the database has no app_settings table. The try limit, how long a phone stays signed in, and what an
   on-call card shows. */
create or replace function public.crew_setting(p_key text, p_default integer, p_min integer, p_max integer)
returns integer language plpgsql stable security definer set search_path = public, pg_temp as $fn$
declare v integer;
begin
  begin
    select case when jsonb_typeof(value) = 'number' and (value #>> '{}') ~ '^[0-9]{1,4}$' then (value #>> '{}')::int end
      into v from app_settings where key = p_key;
  exception when undefined_table then v := null;
  end;
  return case when v between p_min and p_max then v else p_default end;
end $fn$;
revoke all on function public.crew_setting(text, integer, integer, integer) from public, anon;

/* the person a phone key belongs to, if the key is still good */
create or replace function public.crew_phone_owner(p_token text)
returns uuid language sql stable security definer set search_path = public, pg_temp as $fn$
  select p.employee_id
  from crew_phones p
  join employees e on e.id = p.employee_id
  left join crew_board_pins b on b.board_id = p.board_id
  where p.token_hash = public.crew_hash(p_token) and p.cleared_at is null
    and p.last_used_at > now() - make_interval(days => public.crew_setting('crew_session_days', 30, 1, 365))
    and b.epoch = p.epoch
    and (e.active or (e.deactivated_on is not null and public.crew_today() < e.deactivated_on))
$fn$;

/* One card per person on a board's day, from the board as it is now. Not granted to anyone: only
   crew_send and crew_preview below call it. */
create or replace function public.crew_build(p_board uuid, p_date date)
returns table (employee_id uuid, card jsonb)
language sql stable security definer set search_path = public, pg_temp as $fn$
  with roster as (
    select e.* from employees e
    where public.effective_board(e.id, p_date) = p_board
      and (e.added_on is null or e.added_on <= p_date)
      and (e.active or (e.deactivated_on is not null and p_date < e.deactivated_on))
  )
  select r.id,
    case
      when m.id is not null then jsonb_build_object(
        'kind', 'mission', 'date', p_date, 'contract', r.contract,
        'number', case when r.contract = 'oncall' and public.crew_setting('crew_oc_number', 1, 0, 1) = 0 then null else m.number end,
        'host', m.host, 'location', h.location, 'map_url', h.map_url,
        'customer', case when r.contract = 'oncall' and public.crew_setting('crew_oc_customer', 0, 0, 1) = 0 then null else m.customer end,
        'shift', m.shift, 'start', to_char(m.start_time, 'HH24:MI'), 'end', to_char(m.end_time, 'HH24:MI'),
        'ppe', nullif(concat_ws(' + ', nullif(btrim(h.note), ''), nullif(btrim(m.ppe), '')), ''),
        'remark', case when r.contract = 'oncall' and public.crew_setting('crew_oc_remark', 1, 0, 1) = 0 then null else nullif(btrim(m.remark), '') end,
        'engineer', case when en.id is null then null else jsonb_build_object(
          'name', coalesce(nullif(btrim(pr.display_name), ''), en.name),
          'phone', coalesce(nullif(btrim(pr.phone), ''), nullif(btrim(en.phone), ''))) end,
        'leader', case when le.id is null then null else jsonb_build_object('th', le.name_th, 'en', coalesce(nullif(btrim(le.name_en), ''), le.name_th)) end,
        'crew', case when r.contract = 'oncall' and public.crew_setting('crew_oc_crew', 0, 0, 1) = 0 then null else (
          select coalesce(jsonb_agg(jsonb_build_object('th', o.name_th, 'en', coalesce(nullif(btrim(o.name_en), ''), o.name_th)) order by o.name_th), '[]'::jsonb)
          from assignments oa join employees o on o.id = oa.employee_id
          where oa.mission_id = m.id and oa.plan_date = p_date and o.id <> r.id) end,
        'crew_count', (select count(*) from assignments oa where oa.mission_id = m.id and oa.plan_date = p_date))
      when a.zone is not null then jsonb_build_object('kind', 'leave', 'date', p_date, 'contract', r.contract, 'zone', a.zone)
      else jsonb_build_object('kind', 'none', 'date', p_date, 'contract', r.contract)
    end
  from roster r
  left join assignments a on a.employee_id = r.id and a.plan_date = p_date
  left join missions m on m.id = a.mission_id
  left join hosts h on h.name = m.host
  left join engineers en on en.id = m.engineer_id
  left join profiles pr on pr.id = en.profile_id
  left join employees le on le.id = m.lead_employee_id
$fn$;
revoke all on function public.crew_build(uuid, date) from public, anon, authenticated;

/* what a change is: the fields the crew acts on. A remark or the crew list is not one. */
create or replace function public.crew_major(p_card jsonb)
returns jsonb language sql immutable set search_path = public, pg_temp as $fn$
  select jsonb_build_object('kind', p_card->'kind', 'zone', p_card->'zone', 'number', p_card->'number',
    'host', p_card->'host', 'shift', p_card->'shift', 'start', p_card->'start', 'end', p_card->'end',
    'leader', p_card->'leader', 'ppe', p_card->'ppe')
$fn$;

/* the person's card in the send before, cut down to what "was" shows */
create or replace function public.crew_was(p_card jsonb)
returns jsonb language sql immutable set search_path = public, pg_temp as $fn$
  select case when p_card is null then null else jsonb_build_object('kind', p_card->'kind', 'zone', p_card->'zone',
    'host', p_card->'host', 'number', p_card->'number', 'shift', p_card->'shift', 'start', p_card->'start', 'end', p_card->'end') end
$fn$;

/* how many browsers are set up for a person and still work (the planner's "3 or more phones" check) */
create or replace function public.crew_phone_count(p_employee uuid)
returns integer language sql stable security definer set search_path = public, pg_temp as $fn$
  select count(*)::int from crew_phones p join crew_board_pins b on b.board_id = p.board_id and b.epoch = p.epoch
  where p.employee_id = p_employee and p.cleared_at is null
    and p.last_used_at > now() - make_interval(days => public.crew_setting('crew_session_days', 30, 1, 365))
$fn$;
revoke all on function public.crew_phone_count(uuid) from public, anon;

/* Can this person sign in for this board? '' if so, else why not. */
create or replace function public.crew_cannot(p_employee uuid, p_board uuid)
returns text language sql stable security definer set search_path = public, pg_temp as $fn$
  select case
    when coalesce(btrim(e.trigo_id), '') = '' and coalesce(btrim(e.phone), '') = '' then 'no_id'
    when e.board_id <> p_board and not coalesce((select b.crew_link from boards b where b.id = e.board_id), false) then 'other_board'
    else '' end
  from employees e where e.id = p_employee
$fn$;
revoke all on function public.crew_cannot(uuid, uuid) from public, anon;

-- ===== the crew page: the only three functions the public key may call =====

/* Sign in: an ID (TRIGO ID, or mobile number) and the board's PIN. p_device is a random id the
   browser keeps, for the try limit; p_token is a key the browser already holds, if any. Answers
   {token, name_th, name_en} or {error: nomatch | locked | taken | off, ...}. The answer never says
   whether it was the ID or the PIN that was wrong. */
create or replace function public.crew_sign_in(p_ident text, p_pin text, p_device text default null, p_token text default null)
returns jsonb language plpgsql volatile security definer set search_path = public, pg_temp as $fn$
declare
  v_id text := public.crew_norm_id(p_ident);
  v_dkey text := 'd:' || left(coalesce(nullif(btrim(p_device), ''), 'none'), 80);
  v_ikey text := 'i:' || coalesce(v_id, left(coalesce(p_ident, ''), 40));
  v_emp employees%rowtype;
  v_n int;
  v_pin crew_board_pins%rowtype;
  v_owner uuid;
  v_token text;
  v_until timestamptz;
  v_tries_d int := public.crew_setting('crew_tries_browser', 5, 1, 20);
  v_tries_i int := public.crew_setting('crew_tries_id', 10, 1, 50);
  v_lock interval := make_interval(mins => public.crew_setting('crew_lock_minutes', 15, 1, 240));
begin
  delete from crew_attempts where at < now() - greatest(interval '1 day', v_lock);
  select greatest(
      (select case when count(*) >= v_tries_d then max(at) end from crew_attempts where key = v_dkey and at > now() - v_lock),
      (select case when count(*) >= v_tries_i then max(at) end from crew_attempts where key = v_ikey and at > now() - v_lock))
    + v_lock into v_until;
  if v_until is not null then
    return jsonb_build_object('error', 'locked', 'until', v_until);
  end if;

  if v_id is not null then
    if v_id like 'T%' then
      select * into v_emp from employees e where upper(e.trigo_id) = v_id;
    else
      select count(*) into v_n from employees e where public.crew_norm_id(e.phone) = v_id
        and (e.active or (e.deactivated_on is not null and public.crew_today() < e.deactivated_on));
      if v_n = 1 then
        select * into v_emp from employees e where public.crew_norm_id(e.phone) = v_id
          and (e.active or (e.deactivated_on is not null and public.crew_today() < e.deactivated_on));
      end if;
    end if;
  end if;
  if v_emp.id is not null and not (v_emp.active or (v_emp.deactivated_on is not null and public.crew_today() < v_emp.deactivated_on)) then
    v_emp := null;
  end if;
  if v_emp.id is not null then
    select * into v_pin from crew_board_pins where board_id = v_emp.board_id;
  end if;
  if v_emp.id is null or v_pin.board_id is null or v_pin.pin is distinct from btrim(coalesce(p_pin, '')) then
    insert into crew_attempts (key) values (v_dkey), (v_ikey);
    select v_tries_d - count(*) into v_n from crew_attempts where key = v_dkey and at > now() - v_lock;
    return jsonb_build_object('error', 'nomatch', 'left', greatest(v_n, 0));
  end if;
  if not coalesce((select crew_link from boards where id = v_emp.board_id), false) then
    return jsonb_build_object('error', 'off');
  end if;
  v_owner := public.crew_phone_owner(p_token);
  if v_owner is not null and v_owner <> v_emp.id then
    return (select jsonb_build_object('error', 'taken', 'name_th', o.name_th, 'name_en', coalesce(nullif(btrim(o.name_en), ''), o.name_th),
      'engineer', (select c.card->'engineer' from crew_cards c join crew_sends s on s.id = c.send_id
                   where c.employee_id = o.id and c.card->'engineer' is not null order by s.plan_date desc, s.seq desc limit 1))
      from employees o where o.id = v_owner);
  end if;
  delete from crew_attempts where key = v_dkey;
  -- the key this browser held before (an old PIN, a cleared phone) is done with
  update crew_phones set cleared_at = now() where token_hash = public.crew_hash(p_token) and cleared_at is null;
  v_token := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
  insert into crew_phones (token_hash, employee_id, board_id, epoch) values (public.crew_hash(v_token), v_emp.id, v_emp.board_id, v_pin.epoch);
  return jsonb_build_object('token', v_token, 'name_th', v_emp.name_th, 'name_en', coalesce(nullif(btrim(v_emp.name_en), ''), v_emp.name_th));
end $fn$;

/* The cards for the person a phone key belongs to: the latest send for every day from yesterday on
   (a night shift that started yesterday may still be running). Logs that they opened each one. */
create or replace function public.crew_cards_for(p_token text)
returns jsonb language plpgsql volatile security definer set search_path = public, pg_temp as $fn$
declare
  v_emp uuid := public.crew_phone_owner(p_token);
  v_row employees%rowtype;
  v_cards jsonb;
  v_hash text := public.crew_hash(p_token);
begin
  if v_emp is null then
    -- a key that was good until the PIN change that signed every phone out
    if exists (select 1 from crew_phones p join crew_board_pins b on b.board_id = p.board_id
               where p.token_hash = v_hash and p.cleared_at is null and p.epoch < b.epoch) then
      return jsonb_build_object('error', 'pinchanged');
    end if;
    return jsonb_build_object('error', 'signedout');
  end if;
  update crew_phones set last_used_at = now() where token_hash = v_hash;
  select * into v_row from employees where id = v_emp;
  if not coalesce((select crew_link from boards where id = v_row.board_id), false) then
    return jsonb_build_object('error', 'off');
  end if;
  with latest as (
    select distinct on (s.board_id, s.plan_date) s.*
    from crew_sends s
    where s.plan_date >= public.crew_today() - 1
      and exists (select 1 from crew_cards c where c.send_id = s.id and c.employee_id = v_emp)
    order by s.board_id, s.plan_date, s.seq desc
  ), mine as (
    select l.*, c.card, c.change, c.was
    from latest l left join crew_cards c on c.send_id = l.id and c.employee_id = v_emp
  ), logged as (
    insert into crew_views (employee_id, send_id, kind)
    select v_emp, id, 'open' from mine where withdrawn_at is null and card is not null
    on conflict do nothing
    returning 1
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'send_id', m.id, 'date', m.plan_date, 'seq', m.seq, 'sent_at', m.sent_at,
      'withdrawn', m.withdrawn_at is not null,
      'card', case when m.withdrawn_at is null then m.card end,
      'change', case when m.withdrawn_at is null then m.change end,
      'was', case when m.withdrawn_at is null then m.was end,
      'changed_at', case when m.change is not null then m.sent_at end,
      'confirmed_at', (select v.at from crew_views v where v.employee_id = v_emp and v.send_id = m.id and v.kind = 'confirm'))
      order by m.plan_date), '[]'::jsonb)
    into v_cards from mine m where m.card is not null or m.withdrawn_at is not null;
  return jsonb_build_object(
    'person', jsonb_build_object('name_th', v_row.name_th, 'name_en', coalesce(nullif(btrim(v_row.name_en), ''), v_row.name_th),
      'trigo_id', v_row.trigo_id, 'contract', v_row.contract),
    'board', (select name from boards where id = public.effective_board(v_emp, public.crew_today() + 1)),
    'today', public.crew_today(),
    'cards', v_cards);
end $fn$;

/* Got it: the person read the change on their card */
create or replace function public.crew_confirm(p_token text, p_send_id uuid)
returns jsonb language plpgsql volatile security definer set search_path = public, pg_temp as $fn$
declare
  v_emp uuid := public.crew_phone_owner(p_token);
begin
  if v_emp is null then return jsonb_build_object('error', 'signedout'); end if;
  if not exists (select 1 from crew_cards where send_id = p_send_id and employee_id = v_emp and change = 'major') then
    return jsonb_build_object('error', 'nothing');
  end if;
  insert into crew_views (employee_id, send_id, kind) values (v_emp, p_send_id, 'confirm') on conflict do nothing;
  return jsonb_build_object('ok', true, 'at', (select at from crew_views where employee_id = v_emp and send_id = p_send_id and kind = 'confirm'));
end $fn$;

-- ===== planners =====

/* The four steps for a board's day, for anyone active: the latest send, and per person on the latest
   send when they first opened the day's plan, their latest change that asks to confirm and whether
   they did, and how many browsers are set up for them. */
create or replace function public.crew_status(p_board uuid, p_date date)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $fn$
declare
  v_last crew_sends%rowtype;
  v_first crew_sends%rowtype;
begin
  if not public.is_active() then return null; end if;
  select * into v_last from crew_sends where board_id = p_board and plan_date = p_date order by seq desc limit 1;
  if v_last.id is null then
    return jsonb_build_object('sent', false, 'pin_set', exists (select 1 from crew_board_pins where board_id = p_board));
  end if;
  select * into v_first from crew_sends where board_id = p_board and plan_date = p_date order by seq limit 1;
  return jsonb_build_object(
    'sent', true, 'pin_set', exists (select 1 from crew_board_pins where board_id = p_board),
    'seq', v_last.seq, 'send_id', v_last.id, 'sent_at', v_last.sent_at, 'sent_by', v_last.sent_by,
    'first_sent_at', v_first.sent_at, 'withdrawn', v_last.withdrawn_at is not null,
    -- every send of the day, oldest first: the Sent tile's timeline
    'sends', (select coalesce(jsonb_agg(jsonb_build_object('seq', s.seq, 'sent_at', s.sent_at, 'sent_by', s.sent_by, 'withdrawn_at', s.withdrawn_at,
                'people', (select count(*) from crew_cards c where c.send_id = s.id),
                'major', (select count(*) from crew_cards c where c.send_id = s.id and c.change = 'major'),
                'minor', (select count(*) from crew_cards c where c.send_id = s.id and c.change = 'minor')) order by s.seq), '[]'::jsonb)
              from crew_sends s where s.board_id = p_board and s.plan_date = p_date),
    'people', (select coalesce(jsonb_agg(x order by x->>'employee_id'), '[]'::jsonb) from (
      select jsonb_build_object(
        'employee_id', c.employee_id,
        'kind', c.card->>'kind', 'shift', c.card->>'shift', 'start', c.card->>'start', 'host', c.card->>'host',
        'cannot', public.crew_cannot(c.employee_id, p_board),
        'opened_at', (select min(v.at) from crew_views v join crew_sends s on s.id = v.send_id
                      where v.employee_id = c.employee_id and v.kind = 'open' and s.board_id = p_board and s.plan_date = p_date),
        'change_send', mc.send_id, 'change_at', mc.sent_at, 'was', mc.was,
        'confirmed_at', (select v.at from crew_views v where v.employee_id = c.employee_id and v.send_id = mc.send_id and v.kind = 'confirm'),
        'phones', public.crew_phone_count(c.employee_id)) as x
      from crew_cards c
      left join lateral (
        select cc.send_id, cc.was, s.sent_at from crew_cards cc join crew_sends s on s.id = cc.send_id
        where cc.employee_id = c.employee_id and cc.change = 'major' and s.board_id = p_board and s.plan_date = p_date
        order by s.seq desc limit 1) mc on true
      where c.send_id = v_last.id) q));
end $fn$;

/* What Send to crew would send: the counts, who cannot sign in, and (after a first send) what
   changed since the latest send and who had already opened it. Edit on the Board. */
create or replace function public.crew_preview(p_board uuid, p_date date)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $fn$
declare
  v_last crew_sends%rowtype;
begin
  if not public.can('board', 'edit') then raise exception 'Sending to the crew needs Edit on the Board.' using errcode = '42501'; end if;
  select * into v_last from crew_sends where board_id = p_board and plan_date = p_date order by seq desc limit 1;
  return (
    with now_cards as (select * from public.crew_build(p_board, p_date)),
    old as (select c.employee_id, c.card from crew_cards c where c.send_id = v_last.id)
    select jsonb_build_object(
      'last_seq', v_last.seq, 'last_sent_at', v_last.sent_at, 'withdrawn', v_last.withdrawn_at is not null,
      'pin_set', exists (select 1 from crew_board_pins where board_id = p_board),
      'counts', jsonb_build_object(
        'total', (select count(*) from now_cards),
        'mission', (select count(*) from now_cards where card->>'kind' = 'mission'),
        'leave', (select count(*) from now_cards where card->>'kind' = 'leave'),
        'none', (select count(*) from now_cards where card->>'kind' = 'none')),
      'cannot', (select coalesce(jsonb_agg(jsonb_build_object('employee_id', n.employee_id, 'why', public.crew_cannot(n.employee_id, p_board))), '[]'::jsonb)
                 from now_cards n where public.crew_cannot(n.employee_id, p_board) <> ''),
      'changes', case when v_last.id is null then '[]'::jsonb else (
        select coalesce(jsonb_agg(jsonb_build_object('employee_id', n.employee_id,
            'change', case when o.card is null or public.crew_major(o.card) <> public.crew_major(n.card) then 'major' else 'minor' end,
            'was', public.crew_was(o.card), 'now', public.crew_was(n.card),
            'opened_at', (select min(v.at) from crew_views v where v.employee_id = n.employee_id and v.send_id = v_last.id and v.kind = 'open'))), '[]'::jsonb)
        from now_cards n left join old o on o.employee_id = n.employee_id
        where o.card is distinct from n.card) end));
end $fn$;

/* Send to crew: a new fixed copy of every person's card for the board's day. Edit on the Board, and
   the board's crew link on with a PIN set. */
create or replace function public.crew_send(p_board uuid, p_date date)
returns jsonb language plpgsql volatile security definer set search_path = public, pg_temp as $fn$
declare
  v_prev crew_sends%rowtype;
  v_id uuid;
  v_seq int;
  v_by text := (select email from profiles where id = auth.uid());
begin
  if not public.can('board', 'edit') then raise exception 'Sending to the crew needs Edit on the Board.' using errcode = '42501'; end if;
  if not coalesce((select crew_link from boards where id = p_board), false) then
    raise exception 'The crew link is off for this board (Settings -> Boards).' using errcode = '22023';
  end if;
  if not exists (select 1 from crew_board_pins where board_id = p_board) then
    raise exception 'Set the board PIN before sending.' using errcode = '22023';
  end if;
  if p_date < public.crew_today() then
    raise exception 'A past day cannot be sent to the crew.' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtext('crew_send:' || p_board::text || p_date::text));
  select * into v_prev from crew_sends where board_id = p_board and plan_date = p_date order by seq desc limit 1;
  v_seq := coalesce(v_prev.seq, 0) + 1;
  insert into crew_sends (board_id, plan_date, seq, sent_by) values (p_board, p_date, v_seq, v_by) returning id into v_id;
  insert into crew_cards (send_id, employee_id, card, change, was)
  select v_id, n.employee_id, n.card,
    case when v_prev.id is null or o.card is not distinct from n.card then null
         when o.card is null or public.crew_major(o.card) <> public.crew_major(n.card) then 'major'
         else 'minor' end,
    case when v_prev.id is not null and o.card is distinct from n.card then public.crew_was(o.card) end
  from public.crew_build(p_board, p_date) n
  left join crew_cards o on o.send_id = v_prev.id and o.employee_id = n.employee_id;
  delete from crew_views where at < now() - interval '90 days';
  return jsonb_build_object('send_id', v_id, 'seq', v_seq,
    'major', (select count(*) from crew_cards where send_id = v_id and change = 'major'),
    'minor', (select count(*) from crew_cards where send_id = v_id and change = 'minor'));
end $fn$;

/* Withdraw: hide the latest send until the next one */
create or replace function public.crew_withdraw(p_board uuid, p_date date)
returns void language plpgsql volatile security definer set search_path = public, pg_temp as $fn$
begin
  if not public.can('board', 'edit') then raise exception 'Withdrawing needs Edit on the Board.' using errcode = '42501'; end if;
  update crew_sends set withdrawn_at = now(), withdrawn_by = (select email from profiles where id = auth.uid())
  where id = (select id from crew_sends where board_id = p_board and plan_date = p_date order by seq desc limit 1)
    and withdrawn_at is null;
end $fn$;

/* the board's PIN, for someone with Edit on the Board (null if none is set) */
create or replace function public.crew_pin(p_board uuid)
returns text language plpgsql stable security definer set search_path = public, pg_temp as $fn$
begin
  if not public.can('board', 'edit') then raise exception 'Showing the PIN needs Edit on the Board.' using errcode = '42501'; end if;
  return (select pin from crew_board_pins where board_id = p_board);
end $fn$;

/* set or change the board's PIN. p_signout: every phone set up on the board must sign in again. */
create or replace function public.crew_set_pin(p_board uuid, p_pin text, p_signout boolean default false)
returns void language plpgsql volatile security definer set search_path = public, pg_temp as $fn$
declare
  v_old text := (select pin from crew_board_pins where board_id = p_board);
begin
  if not public.can('board', 'edit') then raise exception 'Changing the PIN needs Edit on the Board.' using errcode = '42501'; end if;
  if coalesce(p_pin, '') !~ '^[0-9]{4}$' then raise exception 'The PIN is 4 digits.' using errcode = '22023'; end if;
  if p_pin in ('0000', '1234') then raise exception 'That PIN is too easy to guess.' using errcode = '22023'; end if;
  if p_pin = v_old then raise exception 'That is the current PIN.' using errcode = '22023'; end if;
  insert into crew_board_pins (board_id, pin, changed_by) values (p_board, p_pin, (select email from profiles where id = auth.uid()))
  on conflict (board_id) do update set pin = excluded.pin, changed_at = now(), changed_by = excluded.changed_by,
    epoch = crew_board_pins.epoch + case when p_signout then 1 else 0 end;
end $fn$;

/* free a person's phones (a new or shared phone). Edit on the Board or on Manpower. */
create or replace function public.crew_clear_phone(p_employee uuid)
returns integer language plpgsql volatile security definer set search_path = public, pg_temp as $fn$
declare v_n int;
begin
  if not (public.can('board', 'edit') or public.can('emplist', 'edit')) then
    raise exception 'Clearing a phone needs Edit on the Board or on Manpower.' using errcode = '42501';
  end if;
  update crew_phones set cleared_at = now() where employee_id = p_employee and cleared_at is null;
  get diagnostics v_n = row_count;
  return v_n;
end $fn$;

/* the Crew link row of a person's Profile */
create or replace function public.crew_person(p_employee uuid)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $fn$
begin
  if not public.is_active() then return null; end if;
  return jsonb_build_object(
    'phones', public.crew_phone_count(p_employee),
    'first_set_up', (select min(created_at) from crew_phones p where p.employee_id = p_employee and p.cleared_at is null),
    'last_open', (select jsonb_build_object('at', v.at, 'date', s.plan_date) from crew_views v join crew_sends s on s.id = v.send_id
                  where v.employee_id = p_employee and v.kind = 'open' order by v.at desc limit 1),
    'last_confirm', (select v.at from crew_views v where v.employee_id = p_employee and v.kind = 'confirm' order by v.at desc limit 1));
end $fn$;

/* deactivating someone clears their phones */
create or replace function public.crew_clear_on_deactivate()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $fn$
begin
  if old.active and not new.active then
    update crew_phones set cleared_at = now() where employee_id = new.id and cleared_at is null;
  end if;
  return null;
end $fn$;
drop trigger if exists employees_crew_clear on employees;
create trigger employees_crew_clear after update of active on employees
  for each row execute function public.crew_clear_on_deactivate();

-- ===== who may call what =====
revoke all on function public.crew_phone_owner(text) from public, anon, authenticated;
revoke all on function public.crew_sign_in(text, text, text, text) from public;
revoke all on function public.crew_cards_for(text) from public;
revoke all on function public.crew_confirm(text, uuid) from public;
grant execute on function public.crew_sign_in(text, text, text, text) to anon, authenticated;
grant execute on function public.crew_cards_for(text) to anon, authenticated;
grant execute on function public.crew_confirm(text, uuid) to anon, authenticated;
do $$
declare f text;
begin
  foreach f in array array['crew_status(uuid, date)', 'crew_preview(uuid, date)', 'crew_send(uuid, date)', 'crew_withdraw(uuid, date)',
                           'crew_pin(uuid)', 'crew_set_pin(uuid, text, boolean)', 'crew_clear_phone(uuid)', 'crew_person(uuid)'] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;
