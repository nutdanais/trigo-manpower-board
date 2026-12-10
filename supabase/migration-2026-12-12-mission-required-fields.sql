-- Migration 2026-12-12: the fields an Engineer must fill in when opening a new mission (Settings -> Required fields).
-- Run once in the Supabase SQL Editor (safe to re-run), then redeploy the app. Needs migration-2026-12-09-mission-details.sql
-- first (and everything before it). Until it has run the app works exactly as before: no field is required and the Settings
-- section is not offered.
--
-- Why: the team wants to decide which of the mission's columns have to be filled in when somebody opens a new mission, and to
-- change that list without a new release.
--
--   * mission_required_fields: one row per required field (the row's presence is the rule). Everybody who is signed in reads
--     the list (the New mission form needs it to know what to ask); the new area 'missionrequired' ("Mission required
--     fields": Admin and Manager edit to begin with, change it per role in Settings -> Users & roles) adds and removes rows.
--   * The field names are the app's own (ppe, remark, customerCode, prescriber, customerContacts, description, partNumber,
--     partName, system, subSystem, missionType, operation, breakpoint, agreedPace, wishedPace). A name the app does not know is
--     ignored. Nothing is required until a row is added.
--   * The rule is asked by the New mission form of the app. The database does not refuse a mission that lacks a required field:
--     the job details are saved by a second call after the mission, and missions made before the rule, by Bulk edit or by the
--     import must not be blocked.
--
-- To undo (the list is lost; nothing else changes):
--   drop table mission_required_fields; delete from role_permissions where area = 'missionrequired';

-- ===== Required fields: 1. The list =====

create table if not exists mission_required_fields (
  field       text primary key check (field ~ '^[A-Za-z]{2,40}$'),
  created_at  timestamptz not null default now(),
  created_by  text
);

-- ===== Required fields: 2. The permission =====

insert into role_permissions (role_key, area, level)
select v.role_key, v.area, v.level from (values
  ('admin','missionrequired','edit'),    ('manager','missionrequired','edit'),
  ('siteadmin','missionrequired','view'), ('engineer','missionrequired','view'), ('viewer','missionrequired','view')
) as v(role_key, area, level)
where exists (select 1 from roles r where r.key = v.role_key)
  and not exists (select 1 from role_permissions rp where rp.role_key = v.role_key and rp.area = v.area);

-- ===== Required fields: 3. Row Level Security and Realtime =====

alter table mission_required_fields enable row level security;
drop policy if exists "mission_required_fields read" on mission_required_fields;
create policy "mission_required_fields read" on mission_required_fields
  for select using ((select public.is_active()));
drop policy if exists "mission_required_fields insert" on mission_required_fields;
create policy "mission_required_fields insert" on mission_required_fields
  for insert with check ((select public.can('missionrequired', 'edit')));
drop policy if exists "mission_required_fields delete" on mission_required_fields;
create policy "mission_required_fields delete" on mission_required_fields
  for delete using ((select public.can('missionrequired', 'edit')));

do $$
begin
  alter publication supabase_realtime add table mission_required_fields;
exception when duplicate_object then null;
end $$;
