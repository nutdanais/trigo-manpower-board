-- Migration 2026-12-18: the crew link on a holiday or a weekend day that has a plan
-- Run once in the Supabase SQL Editor (safe to re-run), AFTER the app update that comes with it is deployed: the
-- crew page of the new app knows the 'off' card this file makes, and an older crew page would show it as Standby.
-- Needs migration-2026-12-02b-crew-link.sql and migration-2026-12-13-split-day.sql to have run first.
--
-- The board now shows the crew link's steps on a non-working day (a weekend day of the board, or a day with the
-- Holiday switch on) once that day has missions, so a Saturday plan can be sent to the crew. What changes here:
--   * crew_day_off(board, date): the board's own answer to "is this a non-working day?", as the app works it out
--     (isNonWorkingDate in cloud.js): a row in day_overrides wins, else the board's weekend_days.
--   * crew_build: on a non-working day, a person with nothing on the plan (no mission, no leave, no half) gets a card
--     of kind 'off' (day off) instead of 'none' (Standby, "keep your phone on"). Everyone keeps a card, so someone
--     taken off a Saturday mission and sent again learns of it (a 'major' change, Got it) instead of keeping the
--     old card. The crew page shows an 'off' card only when it is such a change; otherwise the person sees their
--     next card as before.
--   * crew_preview: counts.off (the people who are off), and counts.total leaves them out.
--   * crew_status: day_off (whether the day is a non-working day; the app shows the steps on a planned holiday only
--     when crew_status says it, so before this file has run nobody on a holiday is sent a Standby card), and a send's
--     "people" (the Sent timeline) leaves out the people who are off.
--   crew_major and crew_was need nothing new: kind is part of both, so none/mission/leave <-> off is a major change.
--
-- To undo: run crew_build and crew_preview of migration-2026-12-13-split-day.sql and crew_status of
-- migration-2026-12-02b-crew-link.sql again, then drop function if exists public.crew_day_off(uuid, date).
-- 'off' cards already sent stay in crew_cards and read as Standby on the crew page until the day has passed.

create or replace function public.crew_day_off(p_board uuid, p_date date)
returns boolean language sql stable security definer set search_path = public, pg_temp as $fn$
  select coalesce(
    (select not o.is_working from day_overrides o where o.board_id = p_board and o.override_date = p_date),
    (select extract(dow from p_date)::int = any (b.weekend_days) from boards b where b.id = p_board),
    false)
$fn$;
revoke all on function public.crew_day_off(uuid, date) from public, anon, authenticated;

/* One card per person on a board's day, from the board as it is now (migration-2026-12-13-split-day.sql), and on a
   non-working day 'off' for whoever has nothing on the plan. Only crew_send and crew_preview call it. */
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
  ), cards as (
    select x.emp,
      case
        when x.am_id is null and x.pm_id is null then public.crew_part_card(x.emp, x.contract, p_date, x.day_id)
        else jsonb_build_object('kind', 'split', 'date', p_date, 'contract', x.contract, 'parts', jsonb_build_array(
          public.crew_part_card(x.emp, x.contract, p_date, x.am_id) || jsonb_build_object('part', 'am'),
          public.crew_part_card(x.emp, x.contract, p_date, x.pm_id) || jsonb_build_object('part', 'pm')))
      end as card
    from rows x
  )
  select c.emp,
    case when c.card->>'kind' = 'none' and public.crew_day_off(p_board, p_date)
      then c.card || jsonb_build_object('kind', 'off') else c.card end
  from cards c
$fn$;
revoke all on function public.crew_build(uuid, date) from public, anon, authenticated;

/* The Send dialog's counts: a split day counts as on a mission, and the people who are off are counted apart and
   not in the total. Otherwise as in migration-2026-12-13-split-day.sql. */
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
        'total', (select count(*) from now_cards where card->>'kind' <> 'off'),
        'mission', (select count(*) from now_cards where card->>'kind' in ('mission', 'split')),
        'leave', (select count(*) from now_cards where card->>'kind' = 'leave'),
        'none', (select count(*) from now_cards where card->>'kind' = 'none'),
        'off', (select count(*) from now_cards where card->>'kind' = 'off')),
      'cannot', (select coalesce(jsonb_agg(jsonb_build_object('employee_id', n.employee_id, 'why', public.crew_cannot(n.employee_id, p_board))), '[]'::jsonb)
                 from now_cards n where n.card->>'kind' <> 'off' and public.crew_cannot(n.employee_id, p_board) <> ''),
      'changes', case when v_last.id is null then '[]'::jsonb else (
        select coalesce(jsonb_agg(jsonb_build_object('employee_id', n.employee_id,
            'change', case when o.card is null or public.crew_major(o.card) <> public.crew_major(n.card) then 'major' else 'minor' end,
            'was', public.crew_was(o.card), 'now', public.crew_was(n.card),
            'opened_at', (select min(v.at) from crew_views v where v.employee_id = n.employee_id and v.send_id = v_last.id and v.kind = 'open'))), '[]'::jsonb)
        from now_cards n left join old o on o.employee_id = n.employee_id
        where o.card is distinct from n.card) end));
end $fn$;

/* The four steps. As in migration-2026-12-02b-crew-link.sql, except that it says whether the day is off (day_off:
   the board shows the steps on a planned holiday only once this file has run) and a send's "people" leaves out the
   people who are off. (The per-person list keeps them, with kind 'off': the board counts only those whose day off is a
   change, for Changes.) */
create or replace function public.crew_status(p_board uuid, p_date date)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $fn$
declare
  v_last crew_sends%rowtype;
  v_first crew_sends%rowtype;
begin
  if not public.is_active() then return null; end if;
  select * into v_last from crew_sends where board_id = p_board and plan_date = p_date order by seq desc limit 1;
  if v_last.id is null then
    return jsonb_build_object('sent', false, 'pin_set', exists (select 1 from crew_board_pins where board_id = p_board),
      'day_off', public.crew_day_off(p_board, p_date));
  end if;
  select * into v_first from crew_sends where board_id = p_board and plan_date = p_date order by seq limit 1;
  return jsonb_build_object(
    'sent', true, 'pin_set', exists (select 1 from crew_board_pins where board_id = p_board),
    'day_off', public.crew_day_off(p_board, p_date), 'seq', v_last.seq, 'send_id', v_last.id, 'sent_at', v_last.sent_at, 'sent_by', v_last.sent_by,
    'first_sent_at', v_first.sent_at, 'withdrawn', v_last.withdrawn_at is not null,
    -- every send of the day, oldest first: the Sent tile's timeline
    'sends', (select coalesce(jsonb_agg(jsonb_build_object('seq', s.seq, 'sent_at', s.sent_at, 'sent_by', s.sent_by, 'withdrawn_at', s.withdrawn_at,
                'people', (select count(*) from crew_cards c where c.send_id = s.id and c.card->>'kind' is distinct from 'off'),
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
