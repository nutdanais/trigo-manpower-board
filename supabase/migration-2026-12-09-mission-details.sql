-- Migration 2026-12-09: the job details of a mission (Missions phase 2), the Mission lists and the host contacts.
-- Run once in the Supabase SQL Editor (safe to re-run), then redeploy the app. Until it has run the app works exactly
-- as before: the Job details tab on a mission, Settings -> Mission lists and the host contacts are simply not offered.
-- Needs migration-2026-11-09-mission-register.sql first.
--
-- Why: the admins keep these in their Mission List workbook, and the engineers fill most of them at the start of a
-- job. The meeting of 8 Dec 2026 went through the 41 columns: this is the "Phase 2" half (design/handover-missions-phase-2-3.md).
--
--   * mission_register gets one column (or list) per job detail. They are once per MISSION, not per day: the app saves a
--     change on every register row with the same number, so Day and Night, and a mission on two boards, agree.
--       customer_code     Etraq customer code: 6 digits, P and 9 digits, or TH and 6 digits                      (col E)
--       prescriber        who asked for the job (the customer, unless it is someone else)       (col J)
--       parts             [{no, name, note}]  one part per row                                   (cols G, H)
--       description       the problem / activity, long text                                      (col I)
--       system, sub_system, mission_type, operation   picked from the Mission lists              (cols L, M, N, P)
--       breakpoint_qty / breakpoint_unit / breakpoint_tbc   a quantity with its unit, or TBC     (col O)
--       agreed_pace, wished_pace   [{for, pace}] pieces per hour, or "N/A", one row per part     (cols Z, AA)
--       customer_contacts [{name, email}]                                                         (col AB)
--       wi_status         Uploaded / Waiting / N/A, new missions start on Waiting               (col X)
--     Dropped by the team on 8 Dec, so not here: Defect category (K) and Work Instruction revision (Y).
--   * hosts.contacts [{name, email}]: the host's contacts, shared by every mission at that host  (col AC)
--   * mission_lists: the lists behind the dropdowns (kind system / subsystem / mission_type / operation; a sub-system has
--     its System in `parent`). Anyone signed in reads them; Admin and Manager change them, through the new area
--     'missionlists' (Settings -> Roles & permissions can move it). Seeded with the usual mission type and the four
--     types of operation; the System and Sub-system lists start empty (they are typed or pasted in Settings).
--   * Who edits the job details: the 'missions' area (Engineer and up, Site Admin), as for Close mission.
--
-- To undo (the data in these columns is lost):
--   alter table mission_register drop column customer_code, drop column prescriber, drop column parts, ...;
--   alter table hosts drop column contacts;  drop table mission_lists;

-- ===== 1. The job details on the register =====

alter table mission_register add column if not exists customer_code     text;
alter table mission_register add column if not exists prescriber        text;
alter table mission_register add column if not exists parts             jsonb   not null default '[]'::jsonb;
alter table mission_register add column if not exists description       text;
alter table mission_register add column if not exists system            text;
alter table mission_register add column if not exists sub_system        text;
alter table mission_register add column if not exists mission_type      text    default 'INSPECTION - corrective sorting & basic rework / containment';
alter table mission_register add column if not exists operation         text;
alter table mission_register add column if not exists breakpoint_qty    numeric;
alter table mission_register add column if not exists breakpoint_unit   text;
alter table mission_register add column if not exists breakpoint_tbc    boolean not null default false;
alter table mission_register add column if not exists agreed_pace       jsonb   not null default '[]'::jsonb;
alter table mission_register add column if not exists wished_pace       jsonb   not null default '[]'::jsonb;
alter table mission_register add column if not exists customer_contacts jsonb   not null default '[]'::jsonb;
alter table mission_register add column if not exists wi_status         text    not null default 'Waiting';

alter table mission_register drop constraint if exists mission_register_customer_code_check;
alter table mission_register add constraint mission_register_customer_code_check
  check (customer_code is null or customer_code ~ '^([0-9]{6}|P[0-9]{9}|TH[0-9]{6})$');
alter table mission_register drop constraint if exists mission_register_wi_status_check;
alter table mission_register add constraint mission_register_wi_status_check
  check (wi_status in ('Uploaded', 'Waiting', 'N/A'));
alter table mission_register drop constraint if exists mission_register_breakpoint_check;
alter table mission_register add constraint mission_register_breakpoint_check
  check (breakpoint_qty is null or breakpoint_qty >= 0);
-- the three lists are lists, whatever the client sends
alter table mission_register drop constraint if exists mission_register_lists_check;
alter table mission_register add constraint mission_register_lists_check
  check (jsonb_typeof(parts) = 'array' and jsonb_typeof(agreed_pace) = 'array'
     and jsonb_typeof(wished_pace) = 'array' and jsonb_typeof(customer_contacts) = 'array');

-- ===== 2. The host contacts =====

alter table hosts add column if not exists contacts jsonb not null default '[]'::jsonb;
alter table hosts drop constraint if exists hosts_contacts_check;
alter table hosts add constraint hosts_contacts_check check (jsonb_typeof(contacts) = 'array');

-- ===== 3. The Mission lists =====

create table if not exists mission_lists (
  id         uuid primary key default gen_random_uuid(),
  kind       text not null check (kind in ('system', 'subsystem', 'mission_type', 'operation')),
  value      text not null check (btrim(value) <> ''),
  -- a sub-system belongs to a System (the value of a 'system' row); empty for every other kind
  parent     text not null default '',
  sort       int  not null default 0,
  -- a value that is no longer offered but stays on the missions that already have it
  active     boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by text,
  unique (kind, parent, value),
  check ((kind = 'subsystem') or parent = '')
);

insert into mission_lists (kind, value, sort) values
  ('mission_type', 'INSPECTION - corrective sorting & basic rework / containment', 1),
  ('operation', 'Sort', 1),
  ('operation', 'Rework', 2),
  ('operation', 'Sort & Rework', 3),
  ('operation', 'Other', 4)
on conflict (kind, parent, value) do nothing;

-- ===== 4. The permission: who changes the lists =====

insert into role_permissions (role_key, area, level)
select v.role_key, v.area, v.level from (values
  ('admin','missionlists','edit'),   ('manager','missionlists','edit'),
  ('engineer','missionlists','view'), ('siteadmin','missionlists','view'), ('viewer','missionlists','view')
) as v(role_key, area, level)
where exists (select 1 from roles r where r.key = v.role_key)
  and not exists (select 1 from role_permissions rp where rp.role_key = v.role_key and rp.area = v.area);

-- ===== 5. Row Level Security and Realtime =====

alter table mission_lists enable row level security;
drop policy if exists "mission_lists read" on mission_lists;
create policy "mission_lists read" on mission_lists
  for select using ((select public.is_active()));
drop policy if exists "mission_lists insert" on mission_lists;
create policy "mission_lists insert" on mission_lists
  for insert with check ((select public.can('missionlists', 'edit')));
drop policy if exists "mission_lists update" on mission_lists;
create policy "mission_lists update" on mission_lists
  for update using ((select public.can('missionlists', 'edit'))) with check ((select public.can('missionlists', 'edit')));
drop policy if exists "mission_lists delete" on mission_lists;
create policy "mission_lists delete" on mission_lists
  for delete using ((select public.can('missionlists', 'edit')));

do $$
begin
  alter publication supabase_realtime add table mission_lists;
exception when duplicate_object then null;
end $$;
