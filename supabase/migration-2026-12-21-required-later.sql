-- Migration 2026-12-21: fields required within N days (Settings -> Required fields).
-- Run once in the Supabase SQL Editor (safe to re-run), then redeploy the app. Needs migration-2026-12-12-mission-required-fields.sql
-- and migration-2026-11-09b-app-settings.sql first. Until it has run the app works exactly as before: a field is Optional or
-- required When opening, and the "Within N days" choice, the bell and the "Needs details" list are not offered.
--
-- Why: some details are not known when a mission is opened (the rate, the fee, the part number), so the team wants them filled
-- in within a set number of days instead, with the mission's engineer reminded until they are (design/required-later-fields-options.html,
-- chosen 11 Dec 2026: 1A, 2A, R1 + R3).
--
--   * mission_required_fields.stage: 'open' (asked by the New mission form, as before; every row that exists today) or 'later'
--     (the mission can be saved without it; it must be filled in within N days of the mission's first day).
--   * mission_required_fields.since: for a 'later' field, the day it was made 'later'. Only missions whose first day is on or
--     after it are checked, so switching a field on does not flag every old mission. Empty = every open mission is checked
--     (Settings -> Required fields -> "Also check older missions").
--   * Updating a row (changing its stage) needs the same right as adding one: "Mission required fields".
--   * app_settings 'required_later_days': N, a whole number of days from 1 to 90 (7 when there is no row). It is changed in
--     Settings -> Required fields, so the "Mission required fields" right may write this one key, besides Edit on Settings.
--   * The four money fields (customerRates, pieceRates, managementFee, transport) are names the app now offers; the table takes
--     any name already, so nothing changes for them here. Who may see and fill them in is still Settings -> Roles & permissions
--     ("Mission admin and rates", "Mission fee and transport").
--   * The check itself is worked out in the app from the missions, so there is no job, no notification table and nothing to clean up.
--
-- To undo (the "later" fields become required When opening again unless deleted first):
--   delete from mission_required_fields where stage = 'later';
--   alter table mission_required_fields drop column stage, drop column since;
--   drop policy "mission_required_fields update" on mission_required_fields;
--   drop policy "app_settings required later insert" on app_settings; drop policy "app_settings required later update" on app_settings;
--   alter table app_settings drop constraint app_settings_required_later_days_ok; delete from app_settings where key = 'required_later_days';

-- ===== Required later: 1. The stage of a required field =====

alter table mission_required_fields add column if not exists stage text not null default 'open';
alter table mission_required_fields add column if not exists since date;
alter table mission_required_fields drop constraint if exists mission_required_fields_stage_check;
alter table mission_required_fields add constraint mission_required_fields_stage_check check (stage in ('open', 'later'));

drop policy if exists "mission_required_fields update" on mission_required_fields;
create policy "mission_required_fields update" on mission_required_fields
  for update using ((select public.can('missionrequired', 'edit'))) with check ((select public.can('missionrequired', 'edit')));

-- ===== Required later: 2. N, the days to fill them in =====

alter table app_settings drop constraint if exists app_settings_required_later_days_ok;
alter table app_settings add constraint app_settings_required_later_days_ok check (
  key <> 'required_later_days' or (
    jsonb_typeof(value) = 'number'
    and case when (value #>> '{}') ~ '^[0-9]{1,2}$' then (value #>> '{}')::int between 1 and 90 else false end
  )
);

drop policy if exists "app_settings required later insert" on app_settings;
create policy "app_settings required later insert" on app_settings
  for insert with check (key = 'required_later_days' and (select public.can('missionrequired', 'edit')));
drop policy if exists "app_settings required later update" on app_settings;
create policy "app_settings required later update" on app_settings
  for update using (key = 'required_later_days' and (select public.can('missionrequired', 'edit')))
  with check (key = 'required_later_days' and (select public.can('missionrequired', 'edit')));
