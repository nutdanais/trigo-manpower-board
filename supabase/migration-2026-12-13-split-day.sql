-- Migration 2026-12-13: split days, one person on two missions in one day (design/split-day-options.html, route A)
-- Run once in the Supabase SQL Editor (safe to re-run), AFTER the app update that comes with it is deployed: the
-- crew page of the new app reads the two-part card this file makes, and an older crew page would show a split
-- day as Standby. Until it has run the app works exactly as before, without Split day. A board page still open on
-- the older app saves against the old one-row-per-day key that this file replaces: reload it after the run.
-- Needs migration-2026-12-02b-crew-link.sql (the crew link) to have run first.
--
--   * assignments.part: 'day' (the whole day, as every row so far), 'am' (the morning) or 'pm' (the afternoon).
--     A person has either one 'day' row, or up to one 'am' and one 'pm' row, on a date. Each part is a mission or
--     a leave, so this also gives half-day leave. Nothing in a part is a half free (Standby for that half).
--     The key is now (employee_id, plan_date, part); assignments_part_check refuses a 'day' row next to a half
--     and a half next to a 'day' row.
--   * assignments.start_time / end_time: the half's hours. NULL means the default: the morning runs from the
--     mission's start to 12:00, the afternoon from 13:00 to the mission's end. A 'day' row leaves both NULL.
--   * deployment_history.part: the Host record keeps one row per part, so a split day is two visits.
--   * crew_build: a split day is one card of kind 'split' with "parts": [morning, afternoon], each the card the
--     part would have had alone ('mission', 'leave' or 'none') with its own hours. crew_major and crew_was look
--     inside the parts, so moving a half, or changing its host or hours, asks the person for Got it.
--   * Capacity (forecast_assignments) stays one row per person per day.
--
-- To undo (only while nobody has a split day: delete the 'am'/'pm' rows first):
--   drop trigger if exists assignments_part_check on assignments; drop function if exists public.check_assignment_part();
--   drop index if exists assignments_employee_date_part_key; alter table assignments drop column part,
--     drop column start_time, drop column end_time;
--   alter table assignments add constraint assignments_employee_id_plan_date_key unique (employee_id, plan_date);
--   drop index if exists deployment_history_employee_date_part_key; alter table deployment_history drop column part;
--   alter table deployment_history add constraint deployment_history_employee_id_plan_date_key unique (employee_id, plan_date);
--   then run the crew_build / crew_major / crew_was of migration-2026-12-02b-crew-link.sql again.

do $$
begin
  if to_regprocedure('public.crew_setting(text, integer, integer, integer)') is null then
    raise exception 'Run migration-2026-12-02b-crew-link.sql first (the crew link), then this file.';
  end if;
end $$;

-- ===== assignments: a part of the day =====
alter table assignments add column if not exists part text not null default 'day';
alter table assignments add column if not exists start_time time;
alter table assignments add column if not exists end_time time;
alter table assignments drop constraint if exists assignments_part_kind;
alter table assignments add constraint assignments_part_kind check (part in ('day', 'am', 'pm'));
alter table assignments drop constraint if exists assignments_part_hours;
alter table assignments add constraint assignments_part_hours check (
  (part = 'day' and start_time is null and end_time is null) or part <> 'day');
-- the key: one row per person, date and part (it was one row per person and date)
alter table assignments drop constraint if exists assignments_employee_id_plan_date_key;
create unique index if not exists assignments_employee_date_part_key on assignments (employee_id, plan_date, part);

/* A whole day and a half can't be on the same date for one person. Locks the person's rows of the date, so two
   writes at once can't both get past the check. */
create or replace function public.check_assignment_part() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $fn$
begin
  perform 1 from assignments where employee_id = new.employee_id and plan_date = new.plan_date for update;
  if exists (
    select 1 from assignments a
    where a.employee_id = new.employee_id and a.plan_date = new.plan_date and a.id <> new.id
      and ((new.part = 'day') <> (a.part = 'day'))
  ) then
    raise exception 'A whole day and a half day can''t be on the same date for one person (assignments_part_check)'
      using errcode = '23505';
  end if;
  return new;
end $fn$;

drop trigger if exists assignments_part_check on assignments;
create trigger assignments_part_check
  before insert or update of part, employee_id, plan_date on assignments
  for each row execute function public.check_assignment_part();

/* The Leader leaves with their last part on the mission: a person on the morning and the afternoon of one mission who
   leaves one half is still on its crew (migration-2026-11-16 cleared the Leader on any row that left). */
create or replace function public.clear_mission_lead() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $fn$
begin
  if old.mission_id is not null
     and (tg_op = 'DELETE' or new.mission_id is distinct from old.mission_id or new.plan_date is distinct from old.plan_date)
     and not exists (select 1 from assignments a where a.employee_id = old.employee_id and a.plan_date = old.plan_date
                       and a.mission_id = old.mission_id and a.id <> old.id) then
    update missions set lead_employee_id = null
    where id = old.mission_id and lead_employee_id = old.employee_id;
  end if;
  return null;
end $fn$;

-- ===== the Host record: one row per part =====
alter table deployment_history add column if not exists part text not null default 'day';
alter table deployment_history drop constraint if exists deployment_history_part_kind;
alter table deployment_history add constraint deployment_history_part_kind check (part in ('day', 'am', 'pm'));
alter table deployment_history drop constraint if exists deployment_history_employee_id_plan_date_key;
create unique index if not exists deployment_history_employee_date_part_key on deployment_history (employee_id, plan_date, part);

-- ===== the crew card =====
/* The card one assignment row gives a person ('mission', 'leave' or 'none' for no row). For a half, its hours:
   the row's own, else the morning from the mission's start to 12:00 and the afternoon from 13:00 to its end. */
create or replace function public.crew_part_card(p_emp uuid, p_contract text, p_date date, p_assign uuid)
returns jsonb
language sql stable security definer set search_path = public, pg_temp as $fn$
  select coalesce((
    select case
      when m.id is not null then jsonb_build_object(
        'kind', 'mission', 'date', p_date, 'contract', p_contract,
        'number', case when p_contract = 'oncall' and public.crew_setting('crew_oc_number', 1, 0, 1) = 0 then null else m.number end,
        'host', m.host, 'location', h.location, 'map_url', h.map_url,
        'customer', case when p_contract = 'oncall' and public.crew_setting('crew_oc_customer', 0, 0, 1) = 0 then null else m.customer end,
        'shift', m.shift,
        'start', to_char(coalesce(a.start_time, case when a.part = 'pm' then greatest(m.start_time, time '13:00') else m.start_time end), 'HH24:MI'),
        'end', to_char(coalesce(a.end_time, case when a.part = 'am' then least(m.end_time, time '12:00') else m.end_time end), 'HH24:MI'),
        'ppe', nullif(concat_ws(' + ', nullif(btrim(h.note), ''), nullif(btrim(m.ppe), '')), ''),
        'remark', case when p_contract = 'oncall' and public.crew_setting('crew_oc_remark', 1, 0, 1) = 0 then null else nullif(btrim(m.remark), '') end,
        'engineer', case when en.id is null then null else jsonb_build_object(
          'name', coalesce(nullif(btrim(pr.display_name), ''), en.name),
          'phone', coalesce(nullif(btrim(pr.phone), ''), nullif(btrim(en.phone), ''))) end,
        'leader', case when le.id is null then null else jsonb_build_object('th', le.name_th, 'en', coalesce(nullif(btrim(le.name_en), ''), le.name_th)) end,
        'crew', case when p_contract = 'oncall' and public.crew_setting('crew_oc_crew', 0, 0, 1) = 0 then null else (
          select coalesce(jsonb_agg(jsonb_build_object('th', o.name_th, 'en', coalesce(nullif(btrim(o.name_en), ''), o.name_th)) order by o.name_th), '[]'::jsonb)
          from (select distinct oa.employee_id from assignments oa where oa.mission_id = m.id and oa.plan_date = p_date and oa.employee_id <> p_emp) x
          join employees o on o.id = x.employee_id) end,
        'crew_count', (select count(distinct oa.employee_id) from assignments oa where oa.mission_id = m.id and oa.plan_date = p_date))
      when a.zone is not null then jsonb_build_object('kind', 'leave', 'date', p_date, 'contract', p_contract, 'zone', a.zone)
    end
    from assignments a
    left join missions m on m.id = a.mission_id
    left join hosts h on h.name = m.host
    left join engineers en on en.id = m.engineer_id
    left join profiles pr on pr.id = en.profile_id
    left join employees le on le.id = m.lead_employee_id
    where a.id = p_assign
  ), jsonb_build_object('kind', 'none', 'date', p_date, 'contract', p_contract))
$fn$;
revoke all on function public.crew_part_card(uuid, text, date, uuid) from public, anon, authenticated;

/* One card per person on a board's day, from the board as it is now. Not granted to anyone: only
   crew_send and crew_preview call it. A person with a morning or an afternoon row gets one card of kind
   'split' whose parts are the morning's and the afternoon's cards. */
create or replace function public.crew_build(p_board uuid, p_date date)
returns table (employee_id uuid, card jsonb)
language sql stable security definer set search_path = public, pg_temp as $fn$
  with roster as (
    select e.* from employees e
    where public.effective_board(e.id, p_date) = p_board
      and (e.added_on is null or e.added_on <= p_date)
      and (e.active or (e.deactivated_on is not null and p_date < e.deactivated_on))
  ), rows as (
    select r.id as emp, r.contract,
      (select a.id from assignments a where a.employee_id = r.id and a.plan_date = p_date and a.part = 'day') as day_id,
      (select a.id from assignments a where a.employee_id = r.id and a.plan_date = p_date and a.part = 'am') as am_id,
      (select a.id from assignments a where a.employee_id = r.id and a.plan_date = p_date and a.part = 'pm') as pm_id
    from roster r
  )
  select x.emp,
    case
      when x.am_id is null and x.pm_id is null then public.crew_part_card(x.emp, x.contract, p_date, x.day_id)
      else jsonb_build_object('kind', 'split', 'date', p_date, 'contract', x.contract, 'parts', jsonb_build_array(
        public.crew_part_card(x.emp, x.contract, p_date, x.am_id) || jsonb_build_object('part', 'am'),
        public.crew_part_card(x.emp, x.contract, p_date, x.pm_id) || jsonb_build_object('part', 'pm')))
    end
  from rows x
$fn$;
revoke all on function public.crew_build(uuid, date) from public, anon, authenticated;

/* what a change is: the fields the crew acts on, in each part of a split day. A remark or the crew list is not one. */
create or replace function public.crew_major(p_card jsonb)
returns jsonb language sql immutable set search_path = public, pg_temp as $fn$
  select case when p_card->>'kind' = 'split' then jsonb_build_object('kind', 'split', 'parts',
      (select jsonb_agg(public.crew_major(p) order by i) from jsonb_array_elements(p_card->'parts') with ordinality as t(p, i)))
    else jsonb_build_object('kind', p_card->'kind', 'zone', p_card->'zone', 'number', p_card->'number',
      'host', p_card->'host', 'shift', p_card->'shift', 'start', p_card->'start', 'end', p_card->'end',
      'leader', p_card->'leader', 'ppe', p_card->'ppe') end
$fn$;

/* the person's card in the send before, cut down to what "was" shows (each part of a split day) */
create or replace function public.crew_was(p_card jsonb)
returns jsonb language sql immutable set search_path = public, pg_temp as $fn$
  select case when p_card is null then null
    when p_card->>'kind' = 'split' then jsonb_build_object('kind', 'split', 'parts',
      (select jsonb_agg(public.crew_was(p) || jsonb_build_object('part', p->'part') order by i) from jsonb_array_elements(p_card->'parts') with ordinality as t(p, i)))
    else jsonb_build_object('kind', p_card->'kind', 'zone', p_card->'zone',
      'host', p_card->'host', 'number', p_card->'number', 'shift', p_card->'shift', 'start', p_card->'start', 'end', p_card->'end') end
$fn$;

/* The Send dialog's counts: a split day counts as on a mission. Otherwise as in migration-2026-12-02b. */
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
        'mission', (select count(*) from now_cards where card->>'kind' in ('mission', 'split')),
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
