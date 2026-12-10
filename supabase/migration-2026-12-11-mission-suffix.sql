-- Migration 2026-12-11: the monthly suffix of a mission (Missions phase 3, part 2).
-- Run once in the Supabase SQL Editor (safe to re-run), then redeploy the app. Needs migration-2026-12-10-mission-admin.sql
-- first (and everything before it). Until it has run the app works exactly as before: the Suffix part of a mission and the
-- Monthly suffix screen on the Missions tab are simply not offered.
--
-- Why: Etraq wants a suffix (.AA, .AB ...) for every month a mission is open, and the admins copy the row of the workbook to
-- make it. The app now keeps ONE record for the job and treats each suffix as a PERIOD of it (design/mission-list-integration.html,
-- "Monthly suffix"; the answers of 10 Dec in design/handover-missions-phase-2-3.md, section 6).
--
--   * mission_suffixes: one row per suffix of a mission number: the suffix, its month (workbook column A), its first and last
--     day, the plan "Continue / Close at month end" (column U), the "Created in Etraq" tick and a reason for a suffix started in
--     the middle of a month. One period is open at a time. Everybody signed in reads them; the area 'missionadmin' (Admin,
--     Manager and Site Admin, the one that enters the new-year numbers) changes them.
--   * start_mission_suffix(number, date, reason, suffix): the next suffix of an open mission from that date (the one in force
--     ends the day before). The mid-month "New suffix now". An explicit suffix is for a mission that already has one in Etraq.
--   * start_monthly_suffixes(month, items): the monthly routine, all or nothing. Every mission that continues gets its next
--     suffix from the 1st; every mission that closes at month end is closed (every board and shift) on its last working day.
--   * A mission closed on every board and shift ends its suffix that day; reopened, that suffix continues. A new-year number
--     ends the old number's suffix the day before and starts again at AA; a corrected or merged number takes its suffixes along.
--   Every other column stays once per mission, as the team answered on 8 Dec. The suffix is NOT shown to the crew: the board,
--   the worksheet and the LINE messages keep the yearly number.
--   The import of the workbook and the Export in its column order are not here; they come next.
--
-- To undo (the periods are lost):
--   drop trigger mission_suffix_follow_number on mission_number_history; drop trigger mission_suffix_follow_status on mission_register;
--   drop function public.mission_suffix_follow_number(); drop function public.mission_suffix_follow_status();
--   drop function public.start_monthly_suffixes(date, jsonb); drop function public.start_mission_suffix(text, date, text, text);
--   drop function public.next_mission_suffix(text); drop table mission_suffixes;

-- ===== Mission suffix: 1. The periods of a mission =====
-- One row per suffix of a mission (.AA, .AB ...). Keyed by the mission NUMBER (a mission is one number, on every board and
-- shift), so a period is not tied to one Missions list row. The open period (ends_on is null) is the suffix in force.

create table if not exists mission_suffixes (
  id              uuid primary key default gen_random_uuid(),
  number          text not null,                                   -- PREFIX.YY.NNNN, without the suffix
  suffix          text not null check (suffix ~ '^[A-Z]{2}$'),     -- AA, AB ... AZ, BA ... ZZ
  month           date not null check (extract(day from month) = 1),   -- the month it is for (workbook column A)
  starts_on       date not null,
  ends_on         date,
  plan            text not null default 'continue' check (plan in ('continue', 'close')),   -- Able to close (workbook column U)
  etraq_created   boolean not null default false,                  -- ticked once the suffix is keyed in Etraq
  etraq_marked_at timestamptz,
  etraq_marked_by text,
  reason          text,                                            -- why, for a suffix started in the middle of a month
  created_at      timestamptz not null default now(),
  created_by      text,
  updated_at      timestamptz not null default now(),
  updated_by      text,
  unique (number, suffix),
  check (ends_on is null or ends_on >= starts_on)
);
-- one suffix is in force at a time
create unique index if not exists mission_suffixes_one_open on mission_suffixes(number) where ends_on is null;
create index if not exists mission_suffixes_month_idx on mission_suffixes(month);

-- ===== Mission suffix: 2. Row Level Security and Realtime =====
-- Everybody who is signed in reads the periods (they are on the board's numbers); the Admin team (the area missionadmin, the
-- one that also enters the new-year numbers: Admin, Manager and Site Admin) changes them.

alter table mission_suffixes enable row level security;
drop policy if exists "mission_suffixes read" on mission_suffixes;
create policy "mission_suffixes read" on mission_suffixes
  for select using ((select public.is_active()));
drop policy if exists "mission_suffixes insert" on mission_suffixes;
create policy "mission_suffixes insert" on mission_suffixes
  for insert with check ((select public.can('missionadmin', 'edit')));
drop policy if exists "mission_suffixes update" on mission_suffixes;
create policy "mission_suffixes update" on mission_suffixes
  for update using ((select public.can('missionadmin', 'edit'))) with check ((select public.can('missionadmin', 'edit')));
drop policy if exists "mission_suffixes delete" on mission_suffixes;
create policy "mission_suffixes delete" on mission_suffixes
  for delete using ((select public.can('missionadmin', 'edit')));

do $$
begin
  alter publication supabase_realtime add table mission_suffixes;
exception when duplicate_object then null;
end $$;

-- ===== Mission suffix: 3. The functions =====

/* The suffix after p_last: AA when there is none, AB after AA, BA after AZ. */
create or replace function public.next_mission_suffix(p_last text)
returns text language plpgsql immutable as $fn$
begin
  if p_last is null then return 'AA'; end if;
  if p_last !~ '^[A-Z]{2}$' then
    raise exception 'A suffix is two capital letters, like AA.' using errcode = 'check_violation';
  end if;
  if p_last = 'ZZ' then
    raise exception 'There is no suffix after ZZ.' using errcode = 'check_violation';
  end if;
  if right(p_last, 1) = 'Z' then return chr(ascii(left(p_last, 1)) + 1) || 'A'; end if;
  return left(p_last, 1) || chr(ascii(right(p_last, 1)) + 1);
end;
$fn$;

/* Starts the next suffix of an open mission on p_starts_on and ends the one in force the day before. p_suffix is for a mission
   that already has a suffix in Etraq (the first time it is entered here): it must come after the last one. */
create or replace function public.start_mission_suffix(p_number text, p_starts_on date, p_reason text default null, p_suffix text default null)
returns text language plpgsql security definer set search_path = public, pg_temp as $fn$
declare
  v_number text := btrim(coalesce(p_number, ''));
  v_by text := coalesce(auth.jwt() ->> 'email', 'system');
  v_last text;
  v_new text;
  o mission_suffixes%rowtype;
begin
  if not (select public.can('missionadmin', 'edit')) then
    raise exception 'Your role cannot start suffixes.' using errcode = 'insufficient_privilege';
  end if;
  if p_starts_on is null then
    raise exception 'Choose the date the new suffix starts.' using errcode = 'check_violation';
  end if;
  if not exists (select 1 from mission_register where number = v_number and status = 'open') then
    raise exception 'Mission % is not open on the Missions list.', v_number using errcode = 'no_data_found';
  end if;
  perform pg_advisory_xact_lock(hashtext('mission_suffix:' || v_number));
  select suffix into v_last from mission_suffixes where number = v_number order by suffix collate "C" desc limit 1;
  v_new := coalesce(nullif(upper(btrim(coalesce(p_suffix, ''))), ''), public.next_mission_suffix(v_last));
  if v_new !~ '^[A-Z]{2}$' then
    raise exception 'A suffix is two capital letters, like AA.' using errcode = 'check_violation';
  end if;
  if v_last is not null and v_new collate "C" <= v_last collate "C" then
    raise exception 'The suffix must come after % (the last one of %): % does not.', v_last, v_number, v_new using errcode = 'check_violation';
  end if;
  if exists (select 1 from mission_suffixes where number = v_number and ends_on is not null and ends_on >= p_starts_on) then
    raise exception 'The new suffix of % must start after the last one ended.', v_number using errcode = 'check_violation';
  end if;
  select * into o from mission_suffixes where number = v_number and ends_on is null for update;
  if found then
    if p_starts_on <= o.starts_on then
      raise exception 'The new suffix of % must start after the current one (from %).', v_number, o.starts_on using errcode = 'check_violation';
    end if;
    update mission_suffixes set ends_on = p_starts_on - 1, updated_at = now(), updated_by = v_by where id = o.id;
  end if;
  insert into mission_suffixes (number, suffix, month, starts_on, reason, created_by, updated_by)
  values (v_number, v_new, date_trunc('month', p_starts_on)::date, p_starts_on, nullif(btrim(coalesce(p_reason, '')), ''), v_by, v_by);
  return v_new;
end;
$fn$;

/* The monthly routine. p_items: [{"number": "BANGN.26.0007", "plan": "continue"}, {"number": "...", "plan": "close", "finish": "2026-11-30"}].
   A mission that continues gets its next suffix from the 1st of p_month (a mission that opens later in the month, from its
   first day), unless it already has the suffix of that month. A mission that closes at month end is closed on its last
   working day, with every board and shift, and its suffix ends that day. All or nothing.
   Returns {"started": n, "closed": m}. */
create or replace function public.start_monthly_suffixes(p_month date, p_items jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $fn$
declare
  it jsonb;
  v_month date;
  v_number text;
  v_plan text;
  v_finish date;
  v_first date;
  v_start date;
  v_started int := 0;
  v_closed int := 0;
  o mission_suffixes%rowtype;
  r record;
begin
  if not (select public.can('missionadmin', 'edit')) then
    raise exception 'Your role cannot start suffixes.' using errcode = 'insufficient_privilege';
  end if;
  if p_month is null then
    raise exception 'Choose the month.' using errcode = 'check_violation';
  end if;
  v_month := date_trunc('month', p_month)::date;
  for it in select * from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) loop
    v_number := btrim(coalesce(it ->> 'number', ''));
    v_plan := coalesce(nullif(it ->> 'plan', ''), 'continue');
    if v_plan not in ('continue', 'close') then
      raise exception 'The plan of % is Continue or Close at month end.', v_number using errcode = 'check_violation';
    end if;
    if not exists (select 1 from mission_register where number = v_number and status = 'open') then
      raise exception 'Mission % is not open on the Missions list.', v_number using errcode = 'no_data_found';
    end if;
    if v_plan = 'close' then
      v_finish := nullif(it ->> 'finish', '')::date;
      if v_finish is null then
        raise exception 'Choose the last working day of %.', v_number using errcode = 'check_violation';
      end if;
      for r in select id from mission_register where number = v_number and status = 'open' loop
        perform public.close_mission(r.id, v_finish, 'Closed at month end from the monthly suffix');
      end loop;
      v_closed := v_closed + 1;
    else
      select * into o from mission_suffixes where number = v_number and ends_on is null;
      if found and o.month >= v_month then continue; end if;
      select min(opened_on) into v_first from mission_register where number = v_number;
      v_start := greatest(v_month, coalesce(v_first, v_month));
      if date_trunc('month', v_start)::date <> v_month then continue; end if;
      perform public.start_mission_suffix(v_number, v_start, null, null);
      v_started := v_started + 1;
    end if;
  end loop;
  return jsonb_build_object('started', v_started, 'closed', v_closed);
end;
$fn$;

grant execute on function public.next_mission_suffix(text)                       to authenticated;
grant execute on function public.start_mission_suffix(text, date, text, text)    to authenticated;
grant execute on function public.start_monthly_suffixes(date, jsonb)             to authenticated;

-- ===== Mission suffix: 4. Keeping the periods in step =====

/* A mission closed on every board and shift ends the suffix in force on its last working day (and marks it "close");
   reopened, the suffix its closing ended continues. */
create or replace function public.mission_suffix_follow_status()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $fn$
begin
  if new.status = 'closed' then
    if not exists (select 1 from mission_register where number = new.number and status = 'open') then
      update mission_suffixes
         set ends_on = greatest(starts_on, coalesce(new.closed_on, current_date)), plan = 'close', updated_at = now()
       where number = new.number and ends_on is null;
    end if;
  elsif new.status = 'open' then
    if not exists (select 1 from mission_suffixes where number = new.number and ends_on is null) then
      update mission_suffixes set ends_on = null, plan = 'continue', updated_at = now()
       where id = (select id from mission_suffixes where number = new.number order by suffix collate "C" desc limit 1)
         and plan = 'close';
    end if;
  end if;
  return null;
end;
$fn$;

drop trigger if exists mission_suffix_follow_status on mission_register;
create trigger mission_suffix_follow_status
  after update of status on mission_register
  for each row when (old.status is distinct from new.status)
  execute function public.mission_suffix_follow_status();

/* A number that changes (renumber_missions, replace_mission_number and merge_mission_number all write a history row):
   - the new year's number (the YY part changes): the old number's suffix ends the day before the new number starts, and
     the new number starts again at AA;
   - a corrected or merged number (the same year): the suffixes follow the number. Merged into a mission that has suffixes of
     its own, those win and the old number's are dropped. */
create or replace function public.mission_suffix_follow_number()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $fn$
begin
  if split_part(new.old_number, '.', 2) is distinct from split_part(new.new_number, '.', 2) then
    update mission_suffixes
       set ends_on = greatest(starts_on, new.valid_from - 1), updated_at = now()
     where number = new.old_number and ends_on is null;
  elsif exists (select 1 from mission_suffixes where number = new.new_number) then
    delete from mission_suffixes where number = new.old_number;
  else
    update mission_suffixes set number = new.new_number, updated_at = now() where number = new.old_number;
  end if;
  return null;
end;
$fn$;

drop trigger if exists mission_suffix_follow_number on mission_number_history;
create trigger mission_suffix_follow_number
  after insert on mission_number_history
  for each row execute function public.mission_suffix_follow_number();
