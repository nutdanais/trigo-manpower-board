-- Migration 2026-12-14: crew notes, a short note from an engineer that shows on the crew's own phone (design/crew-notes-options.html:
-- route N3, live delivery, phone design P1). Run once in the Supabase SQL Editor (safe to re-run), after this app version is
-- deployed. Needs migration-2026-12-02b-crew-link.sql first (and everything before it). Until it has run the app works exactly
-- as before: Notes is not offered on the board and the crew page shows no notes.
--
-- Why: an engineer needs a way to tell one person, a mission's crew or a wider group something ("Gate 3 is closed, use Gate 5",
-- "bring your safety-passport card") that the person sees when they open their plan. The profile note (employee_notes) stays
-- what it is: a private record about the person, for planners only, never shown on the phone.
--
--   * crew_notes: one row per note. A note has a board, a first and a last day (at most 14 days), up to 300 characters, an
--     optional "must read", and an audience:
--       people   the people picked (crew_notes.people), wherever they work that day
--       mission  everyone on the board's mission with that number that day (crew_notes.mission_number), whole or half day
--       engineer everyone on that engineer's missions of the board that day (crew_notes.engineer_id)
--       leave    everyone on the board's roster on leave that day
--       standby  everyone on the board's roster with no mission and no leave that day
--       board    everyone on the board's roster that day, people on loan to it included
--       area / position / contract  everyone on the roster with that service area (an id), position or contract (crew_notes.value)
--     A group is worked out on each day, each time someone opens their page: a person moved onto the mission after the note was
--     written still gets it, and a person moved off no longer does. Named people stay fixed.
--   * crew_note_reads: who first saw a note on their phone ('open') and who pressed Got it on a must-read note ('confirm').
--     Editing the text of a must-read note asks for Got it again.
--   * Notes are live: a note shows on the phone as soon as it is saved, with no Send. Editing or withdrawing it takes effect
--     at once. Notes whose last day is more than 90 days ago are deleted, with their reads, when a note is saved.
--   * Who writes: anyone with Edit on the Board, to people, a mission's crew, an engineer's crews, leave and Standby. The whole
--     board and the area, position and contract groups need the new area 'crewnotewide' ("Crew notes to wider groups": Admin
--     and Manager to begin with; change it per role in Settings -> Users & roles). The writer, or someone with that area,
--     edits or withdraws a note.
--   * The phone reads notes through crew_notes_for(token) and presses Got it through crew_note_confirm(token, note): the only
--     two new functions the public key may call. Planners read the notes of a board's day with who has read them through
--     crew_notes_status, and write through crew_note_save and crew_note_withdraw. Both tables are closed to the public key;
--     anyone signed in may read them (the board's live read counts, as for crew_views).
--
-- To undo (every note is lost; nothing else changes):
--   drop table crew_note_reads; drop table crew_notes; delete from role_permissions where area = 'crewnotewide';
--   drop function crew_note_people(uuid, date); drop function crew_notes_for(text); drop function crew_note_confirm(text, uuid);
--   drop function crew_note_save(uuid, uuid, date, date, text, boolean, text, uuid[], text, uuid, text);
--   drop function crew_note_withdraw(uuid); drop function crew_notes_status(uuid, date);

-- ===== Crew notes: 1. The tables =====

create table if not exists crew_notes (
  id             uuid primary key default gen_random_uuid(),
  board_id       uuid not null references boards(id) on delete cascade,
  date_from      date not null,
  date_to        date not null,
  body           text not null check (char_length(btrim(body)) between 1 and 300),
  must_read      boolean not null default false,
  audience       text not null check (audience in ('people', 'mission', 'engineer', 'leave', 'standby', 'board', 'area', 'position', 'contract')),
  people         uuid[],
  mission_number text,
  engineer_id    uuid references engineers(id) on delete cascade,
  value          text,
  author_id      uuid references profiles(id) on delete set null,
  created_by     text,
  created_at     timestamptz not null default now(),
  edited_at      timestamptz,
  withdrawn_at   timestamptz,
  withdrawn_by   text,
  check (date_to >= date_from and date_to - date_from <= 13),
  check (case audience
    when 'people'   then coalesce(array_length(people, 1), 0) between 1 and 200
    when 'mission'  then coalesce(btrim(mission_number), '') <> ''
    when 'engineer' then engineer_id is not null
    when 'area'     then value is not null
    when 'position' then value in ('inspector', 'senior_inspector', 'technician', 'team_leader', 'assistant_site_engineer')
    when 'contract' then value in ('permanent', 'oncall')
    else true end)
);
create index if not exists crew_notes_board_dates_idx on crew_notes(board_id, date_from, date_to);
create index if not exists crew_notes_dates_idx on crew_notes(date_to) where withdrawn_at is null;

create table if not exists crew_note_reads (
  note_id     uuid not null references crew_notes(id) on delete cascade,
  employee_id uuid not null references employees(id) on delete cascade,
  kind        text not null check (kind in ('open', 'confirm')),
  at          timestamptz not null default now(),
  primary key (note_id, employee_id, kind)
);
create index if not exists crew_note_reads_employee_idx on crew_note_reads(employee_id);

-- ===== Crew notes: 2. The permission =====

insert into role_permissions (role_key, area, level)
select v.role_key, v.area, v.level from (values
  ('admin','crewnotewide','edit'),     ('manager','crewnotewide','edit'),
  ('siteadmin','crewnotewide','none'), ('engineer','crewnotewide','none'), ('viewer','crewnotewide','none')
) as v(role_key, area, level)
where exists (select 1 from roles r where r.key = v.role_key)
  and not exists (select 1 from role_permissions rp where rp.role_key = v.role_key and rp.area = v.area);

-- ===== Crew notes: 3. Row Level Security and Realtime =====

alter table crew_notes      enable row level security;
alter table crew_note_reads enable row level security;
drop policy if exists "crew_notes read" on crew_notes;
create policy "crew_notes read" on crew_notes for select using ((select public.is_active()));
drop policy if exists "crew_note_reads read" on crew_note_reads;
create policy "crew_note_reads read" on crew_note_reads for select using ((select public.is_active()));
revoke insert, update, delete on crew_notes, crew_note_reads from anon, authenticated;
revoke all on crew_notes, crew_note_reads from anon;

do $$
begin
  alter publication supabase_realtime add table crew_notes;
exception when duplicate_object then null;
end $$;
do $$
begin
  alter publication supabase_realtime add table crew_note_reads;
exception when duplicate_object then null;
end $$;

-- ===== Crew notes: 4. Who a note reaches on a day =====

/* The people a note reaches on one of its days. Not granted to anyone: the functions below call it. */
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
    when 'area'     then r.area_id::text = n.value
    when 'position' then r.position = n.value
    when 'contract' then r.contract = n.value
    else false end
$fn$;
revoke all on function public.crew_note_people(uuid, date) from public, anon, authenticated;

/* the note as the phone and the board show it: the audience in words the page can put together, and the writer */
create or replace function public.crew_note_json(p_note crew_notes)
returns jsonb language sql stable security definer set search_path = public, pg_temp as $fn$
  select jsonb_build_object(
    'id', p_note.id, 'board_id', p_note.board_id, 'date_from', p_note.date_from, 'date_to', p_note.date_to,
    'body', p_note.body, 'must_read', p_note.must_read, 'audience', p_note.audience,
    'mission_number', p_note.mission_number, 'engineer_id', p_note.engineer_id, 'value', p_note.value,
    'board', (select b.name from boards b where b.id = p_note.board_id),
    'engineer', (select coalesce(nullif(btrim(pr.display_name), ''), en.name) from engineers en
                 left join profiles pr on pr.id = en.profile_id where en.id = p_note.engineer_id),
    'area', case when p_note.audience = 'area' then (select s.name from service_areas s where s.id::text = p_note.value) end,
    'author', (select jsonb_build_object(
                 'name', coalesce(nullif(btrim(pr.display_name), ''), nullif(btrim(pr.full_name), ''), split_part(pr.email, '@', 1)),
                 'phone', coalesce(nullif(btrim(pr.phone), ''), (select nullif(btrim(en.phone), '') from engineers en where en.profile_id = pr.id limit 1)))
               from profiles pr where pr.id = p_note.author_id),
    'created_at', p_note.created_at, 'edited_at', p_note.edited_at)
$fn$;
revoke all on function public.crew_note_json(crew_notes) from public, anon, authenticated;

-- ===== Crew notes: 5. The crew page (the public key) =====

/* The person's notes, from today to 14 days ahead, each with the days it reaches them. Records that they saw each one. */
create or replace function public.crew_notes_for(p_token text)
returns jsonb language plpgsql volatile security definer set search_path = public, pg_temp as $fn$
declare
  v_emp uuid := public.crew_phone_owner(p_token);
  v_today date := public.crew_today();
  v_out jsonb;
begin
  if v_emp is null then return jsonb_build_object('error', 'signedout'); end if;
  if not coalesce((select b.crew_link from employees e join boards b on b.id = e.board_id where e.id = v_emp), false) then
    return jsonb_build_object('error', 'off');
  end if;
  with cand as (
    select * from crew_notes
    where withdrawn_at is null and date_to >= v_today and date_from <= v_today + 14
  ), hits as (
    select c.id, array_agg(d::date order by d) as days
    from cand c cross join lateral generate_series(greatest(c.date_from, v_today), c.date_to, interval '1 day') d
    where exists (select 1 from public.crew_note_people(c.id, d::date) p where p.employee_id = v_emp)
    group by c.id
  ), logged as (
    insert into crew_note_reads (note_id, employee_id, kind)
    select id, v_emp, 'open' from hits
    on conflict do nothing
    returning 1
  )
  select coalesce(jsonb_agg(public.crew_note_json(n) || jsonb_build_object(
      'days', to_jsonb(h.days),
      'confirmed_at', (select r.at from crew_note_reads r where r.note_id = n.id and r.employee_id = v_emp and r.kind = 'confirm'))
      order by n.must_read desc, n.created_at desc), '[]'::jsonb)
    into v_out
  from hits h join crew_notes n on n.id = h.id;
  return jsonb_build_object('notes', v_out, 'today', v_today);
end $fn$;

/* Got it on a must-read note that reaches the person on one of its days still to come */
create or replace function public.crew_note_confirm(p_token text, p_note uuid)
returns jsonb language plpgsql volatile security definer set search_path = public, pg_temp as $fn$
declare
  v_emp uuid := public.crew_phone_owner(p_token);
  v_n crew_notes%rowtype;
begin
  if v_emp is null then return jsonb_build_object('error', 'signedout'); end if;
  select * into v_n from crew_notes where id = p_note and withdrawn_at is null and must_read;
  if v_n.id is null or not exists (
    select 1 from generate_series(greatest(v_n.date_from, public.crew_today()), v_n.date_to, interval '1 day') d
    where exists (select 1 from public.crew_note_people(v_n.id, d::date) p where p.employee_id = v_emp)) then
    return jsonb_build_object('error', 'nothing');
  end if;
  insert into crew_note_reads (note_id, employee_id, kind) values (p_note, v_emp, 'confirm') on conflict do nothing;
  return jsonb_build_object('ok', true, 'at', (select at from crew_note_reads where note_id = p_note and employee_id = v_emp and kind = 'confirm'));
end $fn$;

-- ===== Crew notes: 6. Planners =====

/* Post a note (p_id null) or change one. Answers the note's id. */
create or replace function public.crew_note_save(
  p_id uuid, p_board uuid, p_from date, p_to date, p_body text, p_must boolean,
  p_audience text, p_people uuid[] default null, p_mission text default null, p_engineer uuid default null, p_value text default null)
returns uuid language plpgsql volatile security definer set search_path = public, pg_temp as $fn$
declare
  v_old crew_notes%rowtype;
  v_wide boolean := p_audience in ('board', 'area', 'position', 'contract');
  v_body text := btrim(coalesce(p_body, ''));
  v_id uuid;
begin
  if not public.can('board', 'edit') then
    raise exception 'Writing a crew note needs Edit on the Board.' using errcode = '42501';
  end if;
  if v_wide and not public.can('crewnotewide', 'edit') then
    raise exception 'Your role cannot write a crew note to that group. Ask a Manager or an Admin.' using errcode = '42501';
  end if;
  if char_length(v_body) = 0 then raise exception 'Write the note first.' using errcode = '22023'; end if;
  if char_length(v_body) > 300 then raise exception 'A crew note is at most 300 characters.' using errcode = '22023'; end if;
  if p_from is null or p_to is null or p_to < p_from then raise exception 'Check the note''s dates.' using errcode = '22023'; end if;
  if p_to - p_from > 13 then raise exception 'A crew note runs for 14 days at most.' using errcode = '22023'; end if;
  if p_to < public.crew_today() then raise exception 'That note''s last day has passed.' using errcode = '22023'; end if;
  if p_id is not null then
    select * into v_old from crew_notes where id = p_id;
    if v_old.id is null or v_old.withdrawn_at is not null then
      raise exception 'That note has been withdrawn.' using errcode = 'P0002';
    end if;
    if v_old.author_id is distinct from auth.uid() and not public.can('crewnotewide', 'edit') then
      raise exception 'Only the person who wrote a crew note, a Manager or an Admin can change it.' using errcode = '42501';
    end if;
    if v_old.audience in ('board', 'area', 'position', 'contract') and not public.can('crewnotewide', 'edit') then
      raise exception 'Your role cannot write a crew note to that group. Ask a Manager or an Admin.' using errcode = '42501';
    end if;
  end if;
  -- old notes go: 90 days after their last day, with who read them
  delete from crew_notes where date_to < public.crew_today() - 90;
  if p_id is null then
    insert into crew_notes (board_id, date_from, date_to, body, must_read, audience, people, mission_number, engineer_id, value, author_id, created_by)
    values (p_board, p_from, p_to, v_body, coalesce(p_must, false), p_audience,
            case when p_audience = 'people' then p_people end,
            case when p_audience = 'mission' then upper(btrim(p_mission)) end,
            case when p_audience = 'engineer' then p_engineer end,
            case when p_audience in ('area', 'position', 'contract') then p_value end,
            auth.uid(), (select email from profiles where id = auth.uid()))
    returning id into v_id;
    return v_id;
  end if;
  update crew_notes set date_from = p_from, date_to = p_to, body = v_body, must_read = coalesce(p_must, false), audience = p_audience,
      people = case when p_audience = 'people' then p_people end,
      mission_number = case when p_audience = 'mission' then upper(btrim(p_mission)) end,
      engineer_id = case when p_audience = 'engineer' then p_engineer end,
      value = case when p_audience in ('area', 'position', 'contract') then p_value end,
      edited_at = case when v_body <> v_old.body or coalesce(p_must, false) <> v_old.must_read then now() else v_old.edited_at end
    where id = p_id;
  -- a must-read note whose words changed, or that has just become must-read, asks for Got it again
  if coalesce(p_must, false) and (v_body <> v_old.body or not v_old.must_read) then
    delete from crew_note_reads where note_id = p_id and kind = 'confirm';
  end if;
  return p_id;
end $fn$;

/* Withdraw a note: it leaves every phone at once */
create or replace function public.crew_note_withdraw(p_id uuid)
returns void language plpgsql volatile security definer set search_path = public, pg_temp as $fn$
declare v_old crew_notes%rowtype;
begin
  select * into v_old from crew_notes where id = p_id;
  if v_old.id is null then return; end if;
  if not public.can('board', 'edit')
     or (v_old.author_id is distinct from auth.uid() and not public.can('crewnotewide', 'edit')) then
    raise exception 'Only the person who wrote a crew note, a Manager or an Admin can withdraw it.' using errcode = '42501';
  end if;
  update crew_notes set withdrawn_at = now(), withdrawn_by = (select email from profiles where id = auth.uid())
    where id = p_id and withdrawn_at is null;
end $fn$;

/* The notes of a board's day, for anyone signed in: each with who it reaches that day, when each first saw it and, on a
   must-read note, when they pressed Got it; and whether the caller may change it. */
create or replace function public.crew_notes_status(p_board uuid, p_date date)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $fn$
declare
  v_wide boolean := public.can('crewnotewide', 'edit');
  v_edit boolean := public.can('board', 'edit');
begin
  if not public.is_active() then return null; end if;
  return (select coalesce(jsonb_agg(public.crew_note_json(n) || jsonb_build_object(
      'mine', n.author_id = auth.uid(),
      'people_ids', coalesce(to_jsonb(n.people), '[]'::jsonb),
      'can_edit', v_edit and (n.author_id = auth.uid() or v_wide) and (v_wide or n.audience not in ('board', 'area', 'position', 'contract')),
      'people', (select coalesce(jsonb_agg(jsonb_build_object(
          'employee_id', p.employee_id,
          'opened_at', (select r.at from crew_note_reads r where r.note_id = n.id and r.employee_id = p.employee_id and r.kind = 'open'),
          'confirmed_at', (select r.at from crew_note_reads r where r.note_id = n.id and r.employee_id = p.employee_id and r.kind = 'confirm'))
          order by p.employee_id), '[]'::jsonb)
        from public.crew_note_people(n.id, p_date) p))
      order by n.created_at), '[]'::jsonb)
    from crew_notes n
    where n.board_id = p_board and p_date between n.date_from and n.date_to and n.withdrawn_at is null);
end $fn$;

-- ===== Crew notes: 7. Who may call what =====

revoke all on function public.crew_notes_for(text) from public;
revoke all on function public.crew_note_confirm(text, uuid) from public;
grant execute on function public.crew_notes_for(text) to anon, authenticated;
grant execute on function public.crew_note_confirm(text, uuid) to anon, authenticated;
do $$
declare f text;
begin
  foreach f in array array['crew_note_save(uuid, uuid, date, date, text, boolean, text, uuid[], text, uuid, text)',
                           'crew_note_withdraw(uuid)', 'crew_notes_status(uuid, date)'] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;
