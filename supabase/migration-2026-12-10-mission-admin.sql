-- Migration 2026-12-10: the admin and invoicing details of a mission (Missions phase 3, part 1).
-- Run once in the Supabase SQL Editor (safe to re-run), then redeploy the app. Needs migration-2026-12-09-mission-details.sql
-- first. Until it has run the app works exactly as before: the Admin & invoicing tab of a mission is simply not offered.
--
-- Why: the admins' Mission List workbook also holds the paperwork and the money of each job. The meeting of 8 Dec 2026
-- kept 13 of those columns (design/handover-missions-phase-2-3.md, section 5). The monthly suffix, the Month and
-- Continue / Close columns and the import of the workbook are NOT here: they come with the next part.
--
--   * mission_register gets the admin fields. Like the job details they are once per MISSION: the app saves a change
--     on every register row with the same number.
--       data_entry        IN USED / UNUSED, kept as the workbook has it, no rule attached        (col D)
--       mo_status         MO / PO / QT status, free text                                        (col V)
--       finance_docs      which documents went to finance: a list of MO signed, PO, QT, Cost estimate (col AK)
--       finance_remark    the remark that ends that list                                        (col AK)
--       invoicing_type    Hourly / Piece price / Credit hours / Not to be invoiced              (col AF)
--       rate_profile      the profile in Etraq, from the Mission lists                          (col AJ)
--       risk_analysis     "Yes: 1 audit per shift per day" unless the mission differs           (col AL)
--       invoice_timing    the two standard remarks of the workbook, from the Mission lists      (part of col AM)
--   * mission_rates: the MONEY, one row per register row, in its own table because Row Level Security hides rows and
--     not columns. Only the area 'missioncommercial' reads it (Admin, Manager and Site Admin; Settings -> Roles &
--     permissions can move that).
--       customer_rates    [{label, amount, currency, unit}]  Rate for customer, one row per role   (col AE)
--       piece_rates       [{label, amount, currency, unit}]  Rate/Piece, asked for with Piece price (col AG)
--   * mission_fees: the management fee and the transportation and additional cost, one row per register row, in a table
--     of their own so that they have an area of their own, 'missionfees' (Admin, Manager and Site Admin edit, Engineer
--     reads; the team asked on 10 Dec that Engineers can see them, and Settings -> Roles & permissions can change that).
--       management_fee    from the Mission lists, or typed                                        (col AH)
--       transport         transportation and additional cost, free text                           (col AI)
--   * mission_notes: the running notes log of a mission (who, when), the same area as the rates reads and writes it  (col AM)
--   * mission_lists: three more kinds: management_fee, rate_profile (typed or pasted in Settings -> Mission lists) and
--     invoice_timing (seeded with the two standard remarks).
--   Dropped by the team on 8 Dec, so not here: MO/PO/QT type, PO status and PO number.
--
-- To undo (the data is lost):
--   drop table mission_notes; drop table mission_fees; drop table mission_rates;
--   alter table mission_register drop column data_entry, drop column mo_status, drop column finance_docs, ...;

-- ===== 1. The admin fields on the register =====

alter table mission_register add column if not exists data_entry     text;
alter table mission_register add column if not exists mo_status      text;
alter table mission_register add column if not exists finance_docs   jsonb not null default '[]'::jsonb;
alter table mission_register add column if not exists finance_remark text;
alter table mission_register add column if not exists invoicing_type text;
alter table mission_register add column if not exists rate_profile   text;
alter table mission_register add column if not exists risk_analysis  text default 'Yes: 1 audit per shift per day';
alter table mission_register add column if not exists invoice_timing text;

alter table mission_register drop constraint if exists mission_register_data_entry_check;
alter table mission_register add constraint mission_register_data_entry_check
  check (data_entry is null or data_entry in ('IN USED', 'UNUSED'));
alter table mission_register drop constraint if exists mission_register_invoicing_type_check;
alter table mission_register add constraint mission_register_invoicing_type_check
  check (invoicing_type is null or invoicing_type in ('Hourly', 'Piece price', 'Credit hours', 'Not to be invoiced'));
alter table mission_register drop constraint if exists mission_register_finance_docs_check;
alter table mission_register add constraint mission_register_finance_docs_check
  check (jsonb_typeof(finance_docs) = 'array');

-- ===== 2. The money, in its own table =====

create table if not exists mission_rates (
  register_id    uuid primary key references mission_register(id) on delete cascade,
  customer_rates jsonb not null default '[]'::jsonb,
  piece_rates    jsonb not null default '[]'::jsonb,
  updated_at     timestamptz not null default now(),
  updated_by     text,
  check (jsonb_typeof(customer_rates) = 'array' and jsonb_typeof(piece_rates) = 'array')
);

/* the management fee and the transportation cost: apart from the rates so that who sees them is its own setting */
create table if not exists mission_fees (
  register_id    uuid primary key references mission_register(id) on delete cascade,
  management_fee text,
  transport      text,
  updated_at     timestamptz not null default now(),
  updated_by     text
);

-- ===== 3. The notes log =====

create table if not exists mission_notes (
  id          uuid primary key default gen_random_uuid(),
  register_id uuid not null references mission_register(id) on delete cascade,
  body        text not null check (btrim(body) <> ''),
  created_at  timestamptz not null default now(),
  created_by  text
);
create index if not exists mission_notes_register_idx on mission_notes (register_id);

-- ===== 4. Three more lists =====

alter table mission_lists drop constraint if exists mission_lists_kind_check;
alter table mission_lists add constraint mission_lists_kind_check
  check (kind in ('system', 'subsystem', 'mission_type', 'operation', 'management_fee', 'rate_profile', 'invoice_timing'));

insert into mission_lists (kind, value, sort) values
  ('invoice_timing', 'URGENT INV CASE', 1),
  ('invoice_timing', 'INV process follow customer schedule', 2)
on conflict (kind, parent, value) do nothing;

-- ===== 5. The permission: who sees and changes the paperwork and the money =====

insert into role_permissions (role_key, area, level)
select v.role_key, v.area, v.level from (values
  ('admin','missioncommercial','edit'),   ('manager','missioncommercial','edit'), ('siteadmin','missioncommercial','edit'),
  ('engineer','missioncommercial','none'), ('viewer','missioncommercial','none'),
  ('admin','missionfees','edit'),         ('manager','missionfees','edit'),       ('siteadmin','missionfees','edit'),
  ('engineer','missionfees','view'),      ('viewer','missionfees','none')
) as v(role_key, area, level)
where exists (select 1 from roles r where r.key = v.role_key)
  and not exists (select 1 from role_permissions rp where rp.role_key = v.role_key and rp.area = v.area);

-- ===== 6. Row Level Security and Realtime =====

alter table mission_fees enable row level security;
drop policy if exists "mission_fees read" on mission_fees;
create policy "mission_fees read" on mission_fees
  for select using ((select public.can('missionfees', 'view')));
drop policy if exists "mission_fees insert" on mission_fees;
create policy "mission_fees insert" on mission_fees
  for insert with check ((select public.can('missionfees', 'edit')));
drop policy if exists "mission_fees update" on mission_fees;
create policy "mission_fees update" on mission_fees
  for update using ((select public.can('missionfees', 'edit'))) with check ((select public.can('missionfees', 'edit')));
drop policy if exists "mission_fees delete" on mission_fees;
create policy "mission_fees delete" on mission_fees
  for delete using ((select public.can('missionfees', 'edit')));

alter table mission_rates enable row level security;
drop policy if exists "mission_rates read" on mission_rates;
create policy "mission_rates read" on mission_rates
  for select using ((select public.can('missioncommercial', 'view')));
drop policy if exists "mission_rates insert" on mission_rates;
create policy "mission_rates insert" on mission_rates
  for insert with check ((select public.can('missioncommercial', 'edit')));
drop policy if exists "mission_rates update" on mission_rates;
create policy "mission_rates update" on mission_rates
  for update using ((select public.can('missioncommercial', 'edit'))) with check ((select public.can('missioncommercial', 'edit')));
drop policy if exists "mission_rates delete" on mission_rates;
create policy "mission_rates delete" on mission_rates
  for delete using ((select public.can('missioncommercial', 'edit')));

alter table mission_notes enable row level security;
drop policy if exists "mission_notes read" on mission_notes;
create policy "mission_notes read" on mission_notes
  for select using ((select public.can('missioncommercial', 'view')));
drop policy if exists "mission_notes insert" on mission_notes;
create policy "mission_notes insert" on mission_notes
  for insert with check ((select public.can('missioncommercial', 'edit')));
drop policy if exists "mission_notes delete" on mission_notes;
create policy "mission_notes delete" on mission_notes
  for delete using ((select public.can('missioncommercial', 'edit')));

do $$
begin
  alter publication supabase_realtime add table mission_rates;
exception when duplicate_object then null;
end $$;
do $$
begin
  alter publication supabase_realtime add table mission_fees;
exception when duplicate_object then null;
end $$;
do $$
begin
  alter publication supabase_realtime add table mission_notes;
exception when duplicate_object then null;
end $$;

-- ===== Mission admin: 7. A merged number keeps its notes and rates =====
-- Fix number can merge two spellings of one job (merge_mission_number): the Missions list row of the old number is
-- deleted, and with it, through the foreign keys, its rates, fees and notes. They now move to the row that stays first (the
-- rates and fees only when that row has none). The function is otherwise the one of migration-2026-11-19-mission-hosts.sql.
create or replace function public.merge_mission_number(p_old text, p_new text)
returns int language plpgsql security definer set search_path = public, pg_temp as $fn$
declare
  v_old text := btrim(coalesce(p_old, ''));
  v_new text := upper(regexp_replace(coalesce(p_new, ''), '\s', '', 'g'));
  v_by text := coalesce(auth.jwt() ->> 'email', 'system');
  v_from date;
  v_merged int := 0;
  v_clash int := 0;
  v_lead uuid;
  v_hosts text[];
  v_stamps boolean := to_regclass('public.plan_day_stamps') is not null;
  v_fc boolean := to_regclass('public.forecast_missions') is not null;
  v_site text := '[A-Z][A-Z0-9]{' || (public.mission_prefix_length() - 1) || '}';
  r_old mission_register%rowtype;
  r_new mission_register%rowtype;
  d record;
begin
  if not (select public.can('missions', 'edit')) then
    raise exception 'Your role cannot change mission numbers.' using errcode = 'insufficient_privilege';
  end if;
  if v_new !~ ('^' || v_site || '\.[0-9]{2}\.[0-9]{4}$') then
    raise exception 'Mission number % is not in the form PREFIX.YY.NNNN.', v_new using errcode = 'check_violation';
  end if;
  if v_new = v_old then return 0; end if;
  if not exists (select 1 from mission_register where number = v_old) then
    raise exception 'Mission % is not in the Missions list.', v_old using errcode = 'no_data_found';
  end if;
  -- every place (board and shift) the new number is on must be a place the old number is on too
  if exists (select 1 from mission_register n
              where n.number = v_new
                and not exists (select 1 from mission_register o where o.number = v_old and o.board_id = n.board_id and o.shift = n.shift))
     or exists (select 1 from missions n
                 where n.number = v_new
                   and not exists (select 1 from mission_register o where o.number = v_old and o.board_id = n.board_id and o.shift = n.shift)) then
    raise exception 'Mission number % is also used on another board or shift, so the two are not merged.', v_new using errcode = 'unique_violation';
  end if;
  if v_fc then
    execute 'select count(*) from forecast_missions a join forecast_missions b
               on b.board_id = a.board_id and b.plan_date = a.plan_date and b.shift = a.shift and b.number = $2 and b.host = a.host
             where a.number = $1' into v_clash using v_old, v_new;
    if v_clash > 0 then
      raise exception 'Both % and % are on % forecast day(s). Merge those forecast days first.', v_old, v_new, v_clash using errcode = 'check_violation';
    end if;
  end if;
  -- merging into a closed mission reopens it: allowed to whoever may edit missions, as reopen_mission is

  -- renaming a day is not a change to its plan: keep the days' edit stamps as they were
  if v_stamps then
    create temp table if not exists _merge_stamps (board_id uuid, plan_date date, last_edited_at timestamptz, last_edited_by text) on commit drop;
    delete from _merge_stamps where true;
    insert into _merge_stamps
      select s.board_id, s.plan_date, s.last_edited_at, s.last_edited_by from plan_day_stamps s
       where exists (select 1 from missions m where m.board_id = s.board_id and m.plan_date = s.plan_date and m.number in (v_old, v_new));
  end if;

  -- a place where only the old number is: its Missions list row simply takes the new number
  update mission_register o set number = v_new, updated_at = now(), updated_by = v_by
   where o.number = v_old
     and not exists (select 1 from mission_register n where n.number = v_new and n.board_id = o.board_id and n.shift = o.shift);

  -- a place where both are: one job
  for r_old in select * from mission_register where number = v_old loop
    -- every host the job has been at, from both Missions list rows and every day of both: one customer, several hosts
    select coalesce(array_agg(distinct h order by h), '{}') into v_hosts from (
      select unnest(hosts) as h from mission_register where board_id = r_old.board_id and shift = r_old.shift and number in (v_old, v_new)
      union all select host from mission_register where board_id = r_old.board_id and shift = r_old.shift and number in (v_old, v_new)
      union all select host from missions where board_id = r_old.board_id and shift = r_old.shift and number in (v_old, v_new)
    ) s where h is not null and btrim(h) <> '';
    -- a day that has both cards at the SAME host is one card; at two hosts it stays two cards (one mission, two hosts)
    for d in select md.id as old_id, mt.id as new_id
               from missions md
               join missions mt on mt.board_id = md.board_id and mt.plan_date = md.plan_date and mt.shift = md.shift and mt.number = v_new and mt.host = md.host
              where md.board_id = r_old.board_id and md.shift = r_old.shift and md.number = v_old loop
      select lead_employee_id into v_lead from missions where id = d.old_id;
      update assignments set mission_id = d.new_id where mission_id = d.old_id;
      update missions m
         set lead_employee_id = coalesce(m.lead_employee_id, v_lead),
             hidden = m.hidden and x.hidden,
             highlight = coalesce(m.highlight, x.highlight),
             highlight_note = case when m.highlight is null then x.highlight_note else m.highlight_note end
        from missions x
       where m.id = d.new_id and x.id = d.old_id;
      delete from missions where id = d.old_id;
      v_merged := v_merged + 1;
    end loop;
    -- the rest of its days here take the new number
    update missions set number = v_new where board_id = r_old.board_id and shift = r_old.shift and number = v_old;
    select * into r_new from mission_register where number = v_new and board_id = r_old.board_id and shift = r_old.shift;
    update mission_register r
       set opened_on  = least(r_new.opened_on, r_old.opened_on),
           last_on    = greatest(r_new.last_on, r_old.last_on),
           hosts      = v_hosts,
           host       = case when coalesce(r_old.last_on, r_old.opened_on) >= coalesce(r_new.last_on, r_new.opened_on) then r_old.host else r_new.host end,
           customer   = case when coalesce(r_old.last_on, r_old.opened_on) >= coalesce(r_new.last_on, r_new.opened_on) then r_old.customer else r_new.customer end,
           start_time = case when coalesce(r_old.last_on, r_old.opened_on) >= coalesce(r_new.last_on, r_new.opened_on) then r_old.start_time else r_new.start_time end,
           end_time   = case when coalesce(r_old.last_on, r_old.opened_on) >= coalesce(r_new.last_on, r_new.opened_on) then r_old.end_time else r_new.end_time end,
           engineer_id = case when coalesce(r_old.last_on, r_old.opened_on) >= coalesce(r_new.last_on, r_new.opened_on) then r_old.engineer_id else r_new.engineer_id end,
           ppe        = case when coalesce(r_old.last_on, r_old.opened_on) >= coalesce(r_new.last_on, r_new.opened_on) then r_old.ppe else r_new.ppe end,
           remark     = case when coalesce(r_old.last_on, r_old.opened_on) >= coalesce(r_new.last_on, r_new.opened_on) then r_old.remark else r_new.remark end,
           status     = case when r_old.status = 'open' or r_new.status = 'open' then 'open' else 'closed' end,
           closed_on  = case when r_old.status = 'open' or r_new.status = 'open' then null else greatest(r_new.closed_on, r_old.closed_on) end,
           closed_by  = case when r_old.status = 'open' or r_new.status = 'open' then null else r_new.closed_by end,
           closed_at  = case when r_old.status = 'open' or r_new.status = 'open' then null else r_new.closed_at end,
           close_note = case when r_old.status = 'open' or r_new.status = 'open' then null else r_new.close_note end,
           updated_at = now(), updated_by = v_by
     where r.id = r_new.id;
    -- the notes and rates of the Missions list row that goes follow the row that stays (migration-2026-12-10); the rates only
    -- when the one that stays has none of its own
    if to_regclass('public.mission_notes') is not null then
      update mission_notes set register_id = r_new.id where register_id = r_old.id;
      update mission_rates set register_id = r_new.id
       where register_id = r_old.id and not exists (select 1 from mission_rates x where x.register_id = r_new.id);
      update mission_fees set register_id = r_new.id
       where register_id = r_old.id and not exists (select 1 from mission_fees x where x.register_id = r_new.id);
    end if;
    delete from mission_register where id = r_old.id;
  end loop;

  -- every other day of the old number (the places with no twin)
  update missions set number = v_new where number = v_old;
  if v_fc then
    execute 'update forecast_missions set number = $1 where number = $2' using v_new, v_old;
  end if;
  update deployment_history set mission_number = v_new where mission_number = v_old;
  select min(opened_on) into v_from from mission_register where number = v_new;
  insert into mission_number_history (old_number, new_number, valid_from, entered_by)
  values (v_old, v_new, coalesce(v_from, current_date), v_by);
  if v_stamps then
    update plan_day_stamps s set last_edited_at = st.last_edited_at, last_edited_by = st.last_edited_by
      from _merge_stamps st where st.board_id = s.board_id and st.plan_date = s.plan_date;
    delete from plan_day_stamps s
     where s.carried_at is null and s.forecast_merged_at is null
       and exists (select 1 from missions m where m.board_id = s.board_id and m.plan_date = s.plan_date and m.number = v_new)
       and not exists (select 1 from _merge_stamps st where st.board_id = s.board_id and st.plan_date = s.plan_date);
  end if;
  return v_merged;
end;
$fn$;

grant execute on function public.merge_mission_number(text, text) to authenticated;
