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
--       management_fee    from the Mission lists                                                  (col AH)
--       transport         transportation and additional cost, free text                           (col AI)
--   * mission_notes: the running notes log of a mission (who, when), the same area reads and writes it  (col AM)
--   * mission_lists: three more kinds: management_fee, rate_profile (typed or pasted in Settings -> Mission lists) and
--     invoice_timing (seeded with the two standard remarks).
--   Dropped by the team on 8 Dec, so not here: MO/PO/QT type, PO status and PO number.
--
-- To undo (the data is lost):
--   drop table mission_notes; drop table mission_rates;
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
  management_fee text,
  transport      text,
  updated_at     timestamptz not null default now(),
  updated_by     text,
  check (jsonb_typeof(customer_rates) = 'array' and jsonb_typeof(piece_rates) = 'array')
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
  ('engineer','missioncommercial','none'), ('viewer','missioncommercial','none')
) as v(role_key, area, level)
where exists (select 1 from roles r where r.key = v.role_key)
  and not exists (select 1 from role_permissions rp where rp.role_key = v.role_key and rp.area = v.area);

-- ===== 6. Row Level Security and Realtime =====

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
  alter publication supabase_realtime add table mission_notes;
exception when duplicate_object then null;
end $$;
