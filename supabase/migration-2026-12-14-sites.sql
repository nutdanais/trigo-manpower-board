-- Migration 2026-12-14: Sites. A mission number's site code (the part before the year, BANGN in BANGN.26.0001) must be a site
-- somebody created in Settings -> Sites, with its full name. Run once in the Supabase SQL Editor (safe to re-run), then
-- redeploy the app. Needs migration-2026-12-13-mission-number-long-site-code.sql first (and everything before it). Until it has
-- run the app works exactly as before: any site code in the right form is accepted and the Sites section is not offered.
--
-- Why: engineers typed the site code by hand, so a typo made a new site (BANGM for BANGN) and the new sites with longer codes
-- (HEVMITH) had no list to be checked against.
--
--   * sites: one row per site, the code (2 to 10 capital letters or digits, starting with a letter) and the full name. The code
--     cannot be changed once it is made (it is inside the mission numbers); the full name can. Everybody who is signed in reads
--     the list; the new area 'sites' (Admin, Manager, Engineer and Site Admin edit to begin with, change it per role in
--     Settings -> Users & roles) adds, renames and removes sites. A site that a mission number starts with cannot be removed.
--   * Every site code already in a mission number is added once, with an empty full name, so no mission turns into a wrong number.
--     Fill the full names in Settings -> Sites, and look at the number of missions each site has: a site with one mission is
--     often a typo (fix the number, then remove the site).
--   * From the first site on, a number in the form PREFIX.YY.NNNN (or PREFIX.YY.TMPNNN) cannot be written to missions,
--     forecast_missions or mission_register unless its PREFIX is a site: a trigger, so the mission form, Fix number, Bulk edit,
--     the import and the new-year numbers are all covered. A number that is already in use is never refused (a day of it
--     edited, carried over, a second shift): only a new number, or a number changed to another, is checked; and a number not in
--     that form is left to the checks that were there before. With no site in
--     the list the rule is off.
--   * With sites in the list the shortest site code is 2 (the Settings -> Mission numbers value no longer decides: the list does).
--
-- To undo (the list is lost; nothing else changes):
--   drop trigger aab_mission_site_check on missions;  (and on forecast_missions, mission_register)
--   drop table sites;  delete from role_permissions where area = 'sites';
--   then run migration-2026-12-13 again to bring mission_prefix_length() back.

-- ===== Sites: 1. The list =====

create table if not exists sites (
  code        text primary key check (code ~ '^[A-Z][A-Z0-9]{1,9}$'),
  name        text not null default '' check (length(name) <= 120),
  created_at  timestamptz not null default now(),
  created_by  text,
  updated_at  timestamptz,
  updated_by  text
);

-- The shortest site code is the Settings value until there are sites; then the list decides (2 is the shortest a site can be).
create or replace function public.mission_prefix_length()
returns int language plpgsql stable security definer set search_path = public, pg_temp as $fn$
declare
  v int;
begin
  if to_regclass('public.sites') is not null and exists (select 1 from public.sites) then return 2; end if;
  if to_regclass('public.app_settings') is null then return 5; end if;
  select case when (value #>> '{}') ~ '^[0-9]{1,2}$' then (value #>> '{}')::int end into v
    from app_settings where key = 'mission_prefix_length';
  return case when v between 2 and 10 then v else 5 end;
end;
$fn$;
grant execute on function public.mission_prefix_length() to authenticated;

-- The sites already in use: each site code in a mission number, once, with no full name yet.
do $m$
declare
  v_tab text;
  v_re constant text := '^[A-Z][A-Z0-9]{1,9}\.[0-9]{2}\.([0-9]{4}|TMP[0-9]{3})$';
  v_min int := 5;      -- the Settings -> Mission numbers value (not mission_prefix_length(): that is 2 once there is a site)
begin
  if to_regclass('public.app_settings') is not null then
    select case when (value #>> '{}') ~ '^[0-9]{1,2}$' and (value #>> '{}')::int between 2 and 10 then (value #>> '{}')::int else 5 end
      into v_min from app_settings where key = 'mission_prefix_length';
    v_min := coalesce(v_min, 5);
  end if;
  foreach v_tab in array array['missions', 'forecast_missions', 'mission_register'] loop
    if to_regclass('public.' || v_tab) is null then continue; end if;
    execute format($q$insert into sites (code, name, created_by)
                      select distinct split_part(number, '.', 1), '', 'migration' from %I
                       where number ~ %L and length(split_part(number, '.', 1)) >= %s
                      on conflict (code) do nothing$q$, v_tab, v_re, v_min);
  end loop;
end
$m$;

-- ===== Sites: 2. The permission =====

insert into role_permissions (role_key, area, level)
select v.role_key, v.area, v.level from (values
  ('admin','sites','edit'), ('manager','sites','edit'), ('engineer','sites','edit'), ('siteadmin','sites','edit'),
  ('viewer','sites','view')
) as v(role_key, area, level)
where exists (select 1 from roles r where r.key = v.role_key)
  and not exists (select 1 from role_permissions rp where rp.role_key = v.role_key and rp.area = v.area);

-- ===== Sites: 3. Row Level Security, the guards and Realtime =====

alter table sites enable row level security;
drop policy if exists "sites read" on sites;
create policy "sites read" on sites for select using ((select public.is_active()));
drop policy if exists "sites insert" on sites;
create policy "sites insert" on sites for insert with check ((select public.can('sites', 'edit')));
drop policy if exists "sites update" on sites;
create policy "sites update" on sites for update using ((select public.can('sites', 'edit'))) with check ((select public.can('sites', 'edit')));
drop policy if exists "sites delete" on sites;
create policy "sites delete" on sites for delete using ((select public.can('sites', 'edit')));

-- a site's code is capitals and is never changed; its name is trimmed; who and when
create or replace function public.sites_before_write()
returns trigger language plpgsql as $fn$
begin
  new.name := btrim(coalesce(new.name, ''));
  if tg_op = 'INSERT' then
    new.code := upper(btrim(new.code));
    new.created_by := coalesce(new.created_by, auth.jwt() ->> 'email', 'system');
  else
    if new.code is distinct from old.code then
      raise exception 'A site code cannot be changed: it is inside the mission numbers. Add the new code and remove this one.' using errcode = 'check_violation';
    end if;
    new.updated_at := now();
    new.updated_by := coalesce(auth.jwt() ->> 'email', 'system');
  end if;
  return new;
end;
$fn$;
drop trigger if exists sites_before_write on sites;
create trigger sites_before_write before insert or update on sites for each row execute function public.sites_before_write();

-- a site that a mission number starts with is not removed
create or replace function public.sites_before_delete()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $fn$
declare
  v_tab text;
  v_n bigint;
  v_total bigint := 0;
begin
  foreach v_tab in array array['missions', 'forecast_missions', 'mission_register'] loop
    if to_regclass('public.' || v_tab) is null then continue; end if;
    execute format('select count(*) from %I where number like %L', v_tab, old.code || '.%') into v_n;
    v_total := v_total + v_n;
  end loop;
  if v_total > 0 then
    raise exception 'Site % is in use by mission numbers, so it cannot be removed. Change those numbers first.', old.code using errcode = 'foreign_key_violation';
  end if;
  return old;
end;
$fn$;
drop trigger if exists sites_before_delete on sites;
create trigger sites_before_delete before delete on sites for each row execute function public.sites_before_delete();

-- a number written to a mission table starts with a site (from the first site on)
create or replace function public.mission_site_check()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $fn$
declare
  v_code text;
  v_tab text;
  v_used boolean;
begin
  if tg_op = 'UPDATE' and new.number is not distinct from old.number then return new; end if;
  v_code := (regexp_match(coalesce(new.number, ''), '^([A-Z][A-Z0-9]{1,9})\.[0-9]{2}\.([0-9]{4}|TMP[0-9]{3})$'))[1];
  if v_code is null then return new; end if;                       -- not in the form: the checks before this decide
  if exists (select 1 from sites) and not exists (select 1 from sites where code = v_code) then
    -- a number that is already in use stays usable (a day of it edited, carried over, a second shift): only a new one is refused
    foreach v_tab in array array['missions', 'mission_register', 'forecast_missions'] loop
      if to_regclass('public.' || v_tab) is null then continue; end if;
      execute format('select exists (select 1 from %I where number = %L)', v_tab, new.number) into v_used;
      if v_used then return new; end if;
    end loop;
    raise exception 'Site % is not in the Sites list. Add it in Settings -> Sites first.', v_code using errcode = 'check_violation';
  end if;
  return new;
end;
$fn$;

drop trigger if exists aab_mission_site_check on missions;
create trigger aab_mission_site_check before insert or update of number on missions
  for each row execute function public.mission_site_check();
do $m$
begin
  if to_regclass('public.forecast_missions') is not null then
    drop trigger if exists aab_mission_site_check on forecast_missions;
    create trigger aab_mission_site_check before insert or update of number on forecast_missions
      for each row execute function public.mission_site_check();
  end if;
  if to_regclass('public.mission_register') is not null then
    drop trigger if exists aab_mission_site_check on mission_register;
    create trigger aab_mission_site_check before insert or update of number on mission_register
      for each row execute function public.mission_site_check();
  end if;
end
$m$;

do $m$
begin
  alter publication supabase_realtime add table sites;
exception when duplicate_object then null;
end
$m$;
