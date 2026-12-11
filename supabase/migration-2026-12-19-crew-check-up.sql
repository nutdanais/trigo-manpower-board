-- Migration 2026-12-19: Crew link check-up
-- Run once in the Supabase SQL Editor (safe to re-run), after the app update that comes with it is deployed.
-- Needs migration-2026-12-02b-crew-link.sql, migration-2026-12-13-split-day.sql, migration-2026-12-14-crew-notes.sql
-- and migration-2026-12-18-crew-holiday.sql to have run first.
--
--   * crew_cards_for: someone moved or lent to another board kept the card from before. The page showed, per board and
--     day, the latest send that still had a card for the person, so a board that dropped them and sent again was
--     skipped, and once the other board sent too the person had two cards for one day. Now it takes each board's
--     latest send of the day, and shows nothing from a board whose latest send has no card for the person. It also
--     answers next_day (the next working day of the board they work on) and reminder (that board's reminder time),
--     for the "not sent yet" banner.
--   * crew_preview: Send again lists the people no longer on the board's day (moved or lent away) as a change, with
--     now = null ("Not on the plan").
--   * crew_note_people: a note to everyone on Standby reaches nobody on a non-working day (on a holiday the people with
--     nothing on are off, not on Standby). A note over several days still reaches Standby on its working days.
--
-- To undo: run crew_cards_for of migration-2026-12-02b-crew-link.sql, crew_note_people of
-- migration-2026-12-14-crew-notes.sql and crew_preview of migration-2026-12-18-crew-holiday.sql again.

/* the crew page's cards: each board's latest send of each day still to come (and yesterday's) that ever had a card
   for the person, its card if it still has one */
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
  with days as (
    -- each board and day that ever sent the person a card
    select distinct s.board_id, s.plan_date
    from crew_sends s join crew_cards c on c.send_id = s.id and c.employee_id = v_emp
    where s.plan_date >= public.crew_today() - 1
  ), latest as (
    -- that board's latest send of the day, whether or not it still has a card for the person: a board that moved or
    -- lent them away and sent again shows nothing more, instead of the card from before
    select distinct on (s.board_id, s.plan_date) s.*
    from crew_sends s join days d on d.board_id = s.board_id and d.plan_date = s.plan_date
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
    into v_cards from mine m where m.card is not null;
  return jsonb_build_object(
    'person', jsonb_build_object('name_th', v_row.name_th, 'name_en', coalesce(nullif(btrim(v_row.name_en), ''), v_row.name_th),
      'trigo_id', v_row.trigo_id, 'contract', v_row.contract),
    'board', (select name from boards where id = public.effective_board(v_emp, public.crew_today() + 1)),
    'today', public.crew_today(),
    -- the next working day of the board the person works on tomorrow, and that board's reminder time (the "not sent
    -- yet" banner names the day and says by when)
    'next_day', (select d::date from generate_series(public.crew_today() + 1, public.crew_today() + 60, interval '1 day') d
                 where not public.crew_day_off(public.effective_board(v_emp, d::date), d::date) order by d limit 1),
    'reminder', (select to_char(crew_reminder, 'HH24:MI') from boards where id = public.effective_board(v_emp, public.crew_today() + 1)),
    'cards', v_cards);
end $fn$;

/* the people a crew note reaches on a day (migration-2026-12-14-crew-notes.sql), without Standby on a non-working day */
create or replace function public.crew_note_people(p_note uuid, p_day date)
returns table (employee_id uuid)
language sql stable security definer set search_path = public, pg_temp as $fn$
  with n as (
    select * from crew_notes where id = p_note and p_day between date_from and date_to
  ), live as (
    select e.* from employees e
    where (e.added_on is null or e.added_on <= p_day)
      and (e.active or (e.deactivated_on is not null and p_day < e.deactivated_on))
  ), roster as (
    select l.* from live l, n where public.effective_board(l.id, p_day) = n.board_id
  )
  select l.id from live l, n where n.audience = 'people' and l.id = any(n.people)
  union
  select r.id from roster r, n where n.audience <> 'people' and case n.audience
    when 'board'    then true
    when 'mission'  then exists (select 1 from assignments a join missions m on m.id = a.mission_id
                                 where a.employee_id = r.id and a.plan_date = p_day and m.board_id = n.board_id
                                   and upper(btrim(m.number)) = upper(btrim(n.mission_number)))
    when 'engineer' then exists (select 1 from assignments a join missions m on m.id = a.mission_id
                                 where a.employee_id = r.id and a.plan_date = p_day and m.board_id = n.board_id
                                   and m.engineer_id = n.engineer_id)
    when 'leave'    then exists (select 1 from assignments a where a.employee_id = r.id and a.plan_date = p_day and a.zone is not null)
    when 'standby'  then not exists (select 1 from assignments a where a.employee_id = r.id and a.plan_date = p_day)
                         and not public.crew_day_off(n.board_id, p_day)
    when 'area'     then r.area_id::text = n.value
    when 'position' then r.position = n.value
    when 'contract' then r.contract = n.value
    else false end
$fn$;
revoke all on function public.crew_note_people(uuid, date) from public, anon, authenticated;

/* The Send dialog: the counts and the changes (migration-2026-12-18-crew-holiday.sql), and who is no longer on the day */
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
        where o.card is distinct from n.card) || (
        -- no longer on this board's day (moved or lent to another board): Send again takes their card away
        select coalesce(jsonb_agg(jsonb_build_object('employee_id', o.employee_id, 'change', 'major',
            'was', public.crew_was(o.card), 'now', null,
            'opened_at', (select min(v.at) from crew_views v where v.employee_id = o.employee_id and v.send_id = v_last.id and v.kind = 'open'))), '[]'::jsonb)
        from old o where o.card->>'kind' <> 'off' and not exists (select 1 from now_cards n where n.employee_id = o.employee_id)) end));
end $fn$;
