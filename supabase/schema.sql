-- Manpower Management Board — Supabase schema
-- Run this in the Supabase SQL editor (Project > SQL Editor > New query > paste > Run).
-- Safe to run more than once — every statement below skips anything already in place.

create extension if not exists "pgcrypto";
-- "=" on uuid inside a GiST index, for employee_loans_no_overlap; Supabase keeps
-- extensions in their own schema when it has one
do $$
begin
  if exists (select 1 from pg_namespace where nspname = 'extensions') then
    create extension if not exists btree_gist with schema extensions;
  else
    create extension if not exists btree_gist;
  end if;
end $$;

-- ===== Reference tables =====

create table if not exists boards (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  weekend_days int[] not null default '{0,6}',   -- days of week that are weekend (0=Sun..6=Sat)
  created_at timestamptz not null default now()
);

-- One row per engineer a mission can be assigned to. Since 2026-09-06 these
-- belong to sign-in accounts (profile_id, added further down once profiles
-- exists) and the name and phone come from there; the columns here stay as the
-- fallback for an engineer record made before accounts existed, or for one
-- nobody has linked to an account yet.
create table if not exists engineers (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  phone text,
  color text not null default '#9ca3af'
);

create table if not exists service_areas (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  color text not null default '#9ca3af'
);
-- the area's home base on the map: a Google Maps link and the pin read from it ('link'), put there by a
-- planner ('placed') or the middle of its hosts ('hosts'). Both coordinates or neither.
-- See migration-2026-12-02-area-pins.sql.
alter table service_areas add column if not exists map_url text;
alter table service_areas add column if not exists lat double precision;
alter table service_areas add column if not exists lng double precision;
alter table service_areas add column if not exists pin_source text;
alter table service_areas drop constraint if exists service_areas_pin_pair;
alter table service_areas add constraint service_areas_pin_pair check ((lat is null) = (lng is null));
alter table service_areas drop constraint if exists service_areas_pin_range;
alter table service_areas add constraint service_areas_pin_range check (lat is null or (lat between -90 and 90 and lng between -180 and 180));
alter table service_areas drop constraint if exists service_areas_pin_source_check;
alter table service_areas add constraint service_areas_pin_source_check
  check (pin_source is null or (pin_source in ('link', 'placed', 'hosts') and lat is not null));
-- the Manpower map's reach rings around the base, per area, in km (NULL = 10 and 20; inner below outer)
alter table service_areas add column if not exists ring_inner_km integer;
alter table service_areas add column if not exists ring_outer_km integer;
alter table service_areas drop constraint if exists service_areas_rings_check;
alter table service_areas add constraint service_areas_rings_check check (
  (ring_inner_km is null or ring_inner_km between 1 and 300) and (ring_outer_km is null or ring_outer_km between 1 and 300)
  and (ring_inner_km is null or ring_outer_km is null or ring_inner_km < ring_outer_km));

-- ===== Per-board, per-date overrides (force a date working or non-working) =====
-- is_working=false: a normally-working day taken off (holiday)
-- is_working=true:  a normally-weekend day that is worked (special occasion)

create table if not exists day_overrides (
  board_id uuid not null references boards(id) on delete cascade,
  override_date date not null,
  is_working boolean not null,
  note text,
  created_at timestamptz not null default now(),
  primary key (board_id, override_date)
);

-- ===== Employees: one board at a time (enforces "one card, one place") =====

create table if not exists employees (
  id uuid primary key default gen_random_uuid(),
  -- the Thai name: required, and the one the app shows by default; name_en is the optional English
  -- spelling (Excel exports in English). See migration-2026-10-05-employee-english-name.sql.
  name_th text not null,
  name_en text,
  contract text not null check (contract in ('permanent', 'oncall')),
  position text check (position in ('inspector', 'senior_inspector', 'technician', 'team_leader', 'assistant_site_engineer')),
  phone text,
  start_date date,   -- first day of work; optional, drives Years of Service in the Excel export
  -- the day this person was added to the app; headcount/Standby/utilization count them only from
  -- this date on. NULL = always counted (people who predate the column). See migration-2026-10-02b.
  added_on date default ((now() at time zone 'Asia/Bangkok')::date),
  -- the first day this person is NOT on the roster, set when they are deactivated and cleared when they
  -- are reactivated; they count on the days before it. NULL on a deactivated person = no date known
  -- (counted on every past day, as before). See migration-2026-10-26.
  deactivated_on date,
  -- why they are off the roster: NULL = inactive for now (or active), 'resigned' = a leaver. The leaving date
  -- is deactivated_on. Cleared on reactivating. More reasons later: widen the check. See migration-2026-11-04.
  exit_reason text,
  -- the TRIGO ID (T + digits, e.g. T329), kept apart from the full name; unique when set. See migration-2026-10-03.
  trigo_id text,
  -- an on-call person's contract terms: 'daily', 'monthly' or NULL (not set). Only shown, never counted;
  -- cleared when the person is permanent. See migration-2026-11-27-oncall-terms.sql.
  oncall_terms text,
  area_id uuid references service_areas(id) on delete restrict,
  board_id uuid not null references boards(id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table employees drop constraint if exists employees_exit_reason_check;
alter table employees add constraint employees_exit_reason_check check (exit_reason is null or exit_reason in ('resigned'));
alter table employees drop constraint if exists employees_oncall_terms_check;
alter table employees add constraint employees_oncall_terms_check check (oncall_terms is null or oncall_terms in ('daily', 'monthly'));
create unique index if not exists employees_trigo_id_key
  on employees (upper(trigo_id)) where trigo_id is not null and trigo_id <> '';

-- ===== Missions: scoped to one board + one date =====

create table if not exists missions (
  id uuid primary key default gen_random_uuid(),
  board_id uuid not null references boards(id) on delete cascade,
  plan_date date not null,
  number text not null,
  host text not null,
  customer text not null,
  shift text not null check (shift in ('day', 'night')),
  start_time time not null default '08:00',
  end_time time not null default '17:00',
  ppe text,
  remark text,
  hidden boolean not null default false,
  -- highlighted on the board: 'new' customer, 'focus' activity, 'short' (not enough
  -- manpower) or 'other' with a short note (migration-2026-10-28-mission-highlight.sql,
  -- migration-2026-10-28b-highlight-not-enough-manpower.sql)
  highlight text,
  highlight_note text,
  engineer_id uuid references engineers(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists missions_board_date_idx on missions(board_id, plan_date);
-- one mission number per board + date + shift + host (Day and Night can coexist, and so can one mission at two
-- hosts on the same day: migration-2026-11-19-mission-hosts.sql). The key used to be without the host.
alter table missions drop constraint if exists missions_unique_number_shift;
do $$
begin
  alter table missions add constraint missions_unique_number_shift_host unique (board_id, plan_date, number, shift, host);
-- an existing constraint reports duplicate_table (its backing index), not
-- duplicate_object — catching only the latter broke this file's promise to be
-- safe to run more than once
exception when duplicate_object or duplicate_table then null;
end $$;
-- dropped and re-added, so a re-run also widens an older list of reasons
alter table missions drop constraint if exists missions_highlight_kind;
alter table missions add constraint missions_highlight_kind check (highlight in ('new', 'focus', 'short', 'other'));
do $$
begin
  alter table missions add constraint missions_highlight_note_len check (char_length(highlight_note) <= 40);
exception when duplicate_object then null;
end $$;

-- ===== Assignments: where an employee is on a given date =====
-- One row per employee per date (their mission OR their zone), or a morning and an afternoon row on a
-- split day (assignments.part, the Split days section near the end of this file).
-- Because employees.board_id is the single source of truth for which board
-- an employee belongs to, this table can never place one card on two boards.

create table if not exists assignments (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references employees(id) on delete cascade,
  plan_date date not null,
  mission_id uuid references missions(id) on delete cascade,
  zone text check (zone in ('annual', 'sick', 'business', 'unpaid', 'exchange')),  -- standby is computed, not a stored zone
  updated_at timestamptz not null default now(),
  unique (employee_id, plan_date),
  check (
    (mission_id is not null and zone is null) or
    (mission_id is null and zone is not null)
  )
);
create index if not exists assignments_date_idx on assignments(plan_date);

-- ===== The Leader of a mission's crew (migration-2026-11-16-mission-crew-head.sql) =====
-- One column on the mission, so a crew has at most one head. The head must be on the
-- mission that day, and is cleared when they leave it (moved, leave, Standby, lent, deleted).
alter table missions add column if not exists lead_employee_id uuid references employees(id) on delete set null;
-- a carried-over card of a mission that has several hosts keeps the previous day's host but asks to be confirmed
-- (the "Confirm host" chip on the card) until somebody confirms or changes it (migration-2026-11-19-mission-hosts.sql)
alter table missions add column if not exists host_unconfirmed boolean not null default false;

create or replace function public.check_mission_lead() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $fn$
begin
  if new.lead_employee_id is not null and not exists (
    select 1 from assignments a
    where a.employee_id = new.lead_employee_id and a.plan_date = new.plan_date and a.mission_id = new.id
  ) then
    raise exception 'The Leader must be on this mission''s crew (missions_lead_on_crew)'
      using errcode = '23514';
  end if;
  return new;
end $fn$;

drop trigger if exists missions_lead_on_crew on missions;
create trigger missions_lead_on_crew
  before insert or update of lead_employee_id, plan_date on missions
  for each row execute function public.check_mission_lead();

create or replace function public.clear_mission_lead() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $fn$
begin
  if old.mission_id is not null
     and (tg_op = 'DELETE' or new.mission_id is distinct from old.mission_id or new.plan_date is distinct from old.plan_date) then
    update missions set lead_employee_id = null
    where id = old.mission_id and lead_employee_id = old.employee_id;
  end if;
  return null;
end $fn$;

drop trigger if exists assignments_clear_mission_lead on assignments;
create trigger assignments_clear_mission_lead
  after update or delete on assignments
  for each row execute function public.clear_mission_lead();

-- ===== Employee loans: lend someone to another board for a few days =====
-- An employee still belongs to ONE board (employees.board_id); a loan says
-- where they work on the dates it covers (both included). The day after it
-- ends they are back on their own board. See migration-2026-10-20.
-- One loan per person per day: employee_loans_no_overlap refuses a loan that
-- shares a day with another of theirs (migration-2026-10-27).
create table if not exists employee_loans (
  id          uuid primary key default gen_random_uuid(),
  employee_id uuid not null references employees(id) on delete cascade,
  to_board_id uuid not null references boards(id) on delete cascade,
  start_date  date not null,
  end_date    date not null,
  note        text,
  created_by  text,
  created_at  timestamptz not null default now(),
  constraint employee_loans_dates check (end_date >= start_date),
  constraint employee_loans_no_overlap
    exclude using gist (employee_id with =, daterange(start_date, end_date, '[]') with &&)
);
create index if not exists employee_loans_employee_idx on employee_loans (employee_id, start_date);
create index if not exists employee_loans_board_idx on employee_loans (to_board_id, start_date);

/* The board someone works on that day: the loan covering it, else their own.
   employee_loans_no_overlap keeps loans from overlapping; a database that has
   not run migration-2026-10-27 yet may still hold two, and then the newest wins. */
create or replace function public.effective_board(p_employee uuid, p_date date)
returns uuid language sql stable set search_path = public, pg_temp as $fn$
  select coalesce(
    (select l.to_board_id from employee_loans l
      where l.employee_id = p_employee and p_date between l.start_date and l.end_date
      order by l.created_at desc limit 1),
    (select e.board_id from employees e where e.id = p_employee))
$fn$;

-- ===== Deployment history: durable log for the employee Host Record tab =====
-- Independent of assignments' lifecycle on purpose — hiding or deleting a
-- mission deletes its assignment rows (see the assignments table's own
-- comment / migration-2026-08-31), but the fact that an employee once worked
-- a given host should survive that. One row per (employee, date), written the
-- moment an employee is assigned to a mission, snapshotting host/number/
-- customer as plain text rather than a foreign key. Never deleted by the
-- board's hide/unassign/delete flows — see cloud.js's _writeDeploymentHistory.

create table if not exists deployment_history (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references employees(id) on delete cascade,
  plan_date date not null,
  mission_number text not null,
  host text not null,
  customer text,
  board_id uuid references boards(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (employee_id, plan_date)
);
create index if not exists deployment_history_employee_idx on deployment_history(employee_id);

-- ===== Employee notes: free-text remarks for the employee Note tab =====
-- Independent of deployment_history on purpose — a note is about the person,
-- not about a date or a mission, so it isn't tied to any assignment lifecycle.
-- One row per note (not one row per employee), newest first, so the tab reads
-- as a running log rather than a single field that gets overwritten.

create table if not exists employee_notes (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references employees(id) on delete cascade,
  note text not null,
  created_by text,
  created_at timestamptz not null default now()
);
create index if not exists employee_notes_employee_idx on employee_notes(employee_id);

-- ===== Hosts: the master record behind the Host List tab =====
-- A host exists on the board as free text (missions.host, and the snapshot in
-- deployment_history.host); this table is where anything ABOUT that host is
-- stored — its location and a Google Maps link. Keyed by the name rather than
-- by an id on purpose, so it stays purely additive: a host with no row here
-- still appears in the Host List, assembled from mission/deployment rows
-- alone. See migration-2026-09-02-hosts.sql for the full reasoning.

create table if not exists hosts (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  location text,
  map_url text,
  -- which service area the host sits in; drives the Host List's Service area
  -- column and the area pill on every mission card for that host
  area_id uuid references service_areas(id) on delete set null,
  -- a real site the team no longer serves: kept in the Host List with all of
  -- its history, only dropped from the New Mission host picker. A duplicate or
  -- a typo is NOT archived — it is merged into the real host (cloud.mergeHost),
  -- which rewrites the name on its mission and deployment rows.
  archived boolean not null default false,
  note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- the host's pin on the Map: read from map_url ('link') or put there by a planner ('placed').
-- Both coordinates or neither. See migration-2026-12-01-host-pins.sql.
alter table hosts add column if not exists lat double precision;
alter table hosts add column if not exists lng double precision;
alter table hosts add column if not exists pin_source text;
alter table hosts drop constraint if exists hosts_pin_pair;
alter table hosts add constraint hosts_pin_pair check ((lat is null) = (lng is null));
alter table hosts drop constraint if exists hosts_pin_range;
alter table hosts add constraint hosts_pin_range check (lat is null or (lat between -90 and 90 and lng between -180 and 180));
alter table hosts drop constraint if exists hosts_pin_source_check;
alter table hosts add constraint hosts_pin_source_check
  check (pin_source is null or (pin_source in ('link', 'placed') and lat is not null));

-- ===== Plan-day marker: "Lock board" state per (board, date) =====
-- The app no longer auto-seeds a future day from the previous working day (that
-- was the source of the "adjusted board disappears on login" bug — a load that
-- wrote to the database). Carry-forward is now an explicit user action only
-- (Carry over / Reset Board). This table's sole remaining job is the board lock:
-- locked_by/locked_at are set when a planner locks a finished day (view-only for
-- everyone) and cleared on unlock. (initialized_at is a harmless leftover column;
-- rows are created only by locking now.)

create table if not exists plan_days (
  board_id  uuid not null references boards(id) on delete cascade,
  plan_date date not null,
  initialized_at timestamptz not null default now(),
  locked_by text,
  locked_at timestamptz,
  primary key (board_id, plan_date)
);

-- ===== Users, roles and permissions =====
-- Everything below to the RLS section is also shipped as
-- migration-2026-09-04b-user-management.sql, for a project that already
-- has data. The two files are kept identical on purpose.

-- ===== Roles =====
-- `protected` marks the row the app refuses to weaken (admin). It is a data
-- flag rather than a hardcoded name so the guard trigger below has one thing
-- to read, but nothing creates a second protected role today.

create table if not exists roles (
  key       text primary key,
  label     text not null,
  rank      int  not null default 100,
  protected boolean not null default false
);

insert into roles (key, label, rank, protected) values
  ('admin',    'Admin',    10, true),
  ('manager',  'Manager',  20, false),
  ('engineer', 'Engineer', 30, false),
  ('viewer',   'Viewer',   40, false)
on conflict (key) do nothing;

-- ===== The permission matrix =====
-- One row per (role, area). `area` is a flat key shared by the client, this
-- table and the RLS policies below — see the seed block for the full list.
-- Levels form a ladder: none < view < edit.

create table if not exists role_permissions (
  role_key text not null references roles(key) on delete cascade,
  area     text not null,
  level    text not null default 'none' check (level in ('none','view','edit')),
  primary key (role_key, area)
);

-- ===== Profiles: the app's own record of a sign-in account =====
-- `status` answers "may they in at all", `role_key` answers "what may they
-- touch" — two separate axes on purpose, so approving a pending request as an
-- Engineer is one natural action rather than a magic role value.

create table if not exists profiles (
  id           uuid primary key references auth.users(id) on delete cascade,
  email        text not null unique,
  full_name    text,
  -- the short name the board shows: "Somchai.P". Worked out from the email
  -- address (every TRIGO address is first.last) by fill_display_name() below,
  -- and kept in step with it, but editable — clear it and the automatic name
  -- comes back.
  display_name text,
  -- the number a mission card dials for this person. Theirs to keep up to date
  -- under Settings → My account, which is why it is here and not on engineers.
  phone        text,
  role_key     text not null default 'viewer' references roles(key) on delete restrict,
  status       text not null default 'pending' check (status in ('pending','active','disabled')),
  requested_at timestamptz not null default now(),
  approved_at  timestamptz,
  approved_by  text,
  -- stamped by the app at boot (touch_last_seen). auth.users.last_sign_in_at is
  -- the real thing but it is not readable from the browser, and an admin
  -- deciding who to disable needs "when was this person last here".
  last_seen_at timestamptz,
  -- set whenever an admin issues a password (there is no email here, so every
  -- password starts life known to the admin who handed it over). The app sends
  -- the person to the "set a new password" screen until they clear it.
  must_change_password boolean not null default false,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
-- for a database created before 2026-09-05
alter table profiles add column if not exists must_change_password boolean not null default false;
-- for a database created before 2026-09-06
alter table profiles add column if not exists display_name text;
alter table profiles add column if not exists phone text;
create index if not exists profiles_status_idx on profiles(status);
alter table profiles add column if not exists last_seen_at timestamptz;

-- The link between an engineer record — the colour on every mission card, the
-- name the Overview counts by — and the account of the person it belongs to.
-- Once linked, the name and phone shown for that engineer come from the
-- account. Declared here rather than on the create table near the top of
-- this file, because profiles does not exist that early. The unique index is
-- partial so the engineers who have no account yet are not fighting over null.
alter table engineers add column if not exists profile_id uuid references profiles(id) on delete set null;
create unique index if not exists engineers_profile_id_key on engineers(profile_id) where profile_id is not null;

-- ===== Who may request access =====
-- Empty table = no restriction, which is what keeps this from bricking a
-- project where someone clears it by accident.

create table if not exists allowed_email_domains (
  domain text primary key
);
insert into allowed_email_domains (domain) values ('trigo-group.com') on conflict do nothing;

-- ===== Seed the default matrix =====
-- Only ever fills in rows that are missing, so re-running this file never
-- undoes a change an admin has made in Settings → Roles & permissions.

insert into role_permissions (role_key, area, level)
select v.role_key, v.area, v.level from (values
  -- tabs & menus
  ('admin','board','edit'),      ('manager','board','edit'),      ('engineer','board','edit'),      ('viewer','board','view'),
  ('admin','overview','view'),   ('manager','overview','view'),   ('engineer','overview','view'),   ('viewer','overview','view'),
  -- Org Chart tab: a read-only re-view of the same missions/assignments the
  -- Overview reads (no write keys off it), so view for everyone like overview.
  ('admin','orgchart','view'),   ('manager','orgchart','view'),   ('engineer','orgchart','view'),   ('viewer','orgchart','view'),
  ('admin','emplist','edit'),    ('manager','emplist','edit'),    ('engineer','emplist','edit'),    ('viewer','emplist','view'),
  ('admin','hostlist','edit'),   ('manager','hostlist','edit'),   ('engineer','hostlist','edit'),   ('viewer','hostlist','view'),
  ('admin','settings','edit'),   ('manager','settings','edit'),   ('engineer','settings','edit'),   ('viewer','settings','none'),
  -- deleting a board takes its missions and employees with it: Admin only
  ('admin','boarddelete','edit'), ('manager','boarddelete','none'), ('engineer','boarddelete','none'), ('viewer','boarddelete','none'),
  ('admin','users','edit'),      ('manager','users','none'),      ('engineer','users','none'),      ('viewer','users','none'),
  -- overview sections. ov.history (History + Engineer workload) and
  -- ov.byEngineer are the per-engineer performance picture — management data
  -- rather than today's operational plan — so they start Admin/Manager only.
  ('admin','ov.status','view'),      ('manager','ov.status','view'),      ('engineer','ov.status','view'),      ('viewer','ov.status','view'),
  ('admin','ov.kpi','view'),         ('manager','ov.kpi','view'),         ('engineer','ov.kpi','view'),         ('viewer','ov.kpi','view'),
  ('admin','ov.actionQueue','view'), ('manager','ov.actionQueue','view'), ('engineer','ov.actionQueue','view'), ('viewer','ov.actionQueue','view'),
  ('admin','ov.byBoard','view'),     ('manager','ov.byBoard','view'),     ('engineer','ov.byBoard','view'),     ('viewer','ov.byBoard','view'),
  ('admin','ov.loans','view'),       ('manager','ov.loans','view'),       ('engineer','ov.loans','view'),       ('viewer','ov.loans','view'),
  ('admin','ov.history','view'),     ('manager','ov.history','view'),     ('engineer','ov.history','none'),     ('viewer','ov.history','none'),
  ('admin','ov.byEngineer','view'),  ('manager','ov.byEngineer','view'),  ('engineer','ov.byEngineer','none'),  ('viewer','ov.byEngineer','none'),
  ('admin','ov.dayNight','view'),    ('manager','ov.dayNight','view'),    ('engineer','ov.dayNight','view'),    ('viewer','ov.dayNight','view'),
  ('admin','ov.hostRisk','view'),    ('manager','ov.hostRisk','view'),    ('engineer','ov.hostRisk','view'),    ('viewer','ov.hostRisk','view'),
  ('admin','ov.byArea','view'),      ('manager','ov.byArea','view'),      ('engineer','ov.byArea','view'),      ('viewer','ov.byArea','view'),
  ('admin','ov.leave','view'),       ('manager','ov.leave','view'),       ('engineer','ov.leave','view'),       ('viewer','ov.leave','view'),
  -- forward planning (migration-2026-09-24): the Capacity tab and the forecast layer
  ('admin','capacity','edit'),   ('manager','capacity','edit'),   ('engineer','capacity','edit'),   ('viewer','capacity','view'),
  ('admin','forecast','edit'),   ('manager','forecast','edit'),   ('engineer','forecast','edit'),   ('viewer','forecast','view')
) as v(role_key, area, level)
where not exists (
  select 1 from role_permissions rp where rp.role_key = v.role_key and rp.area = v.area
);

-- ===== Helper functions =====
-- All `security definer`: a policy ON profiles that reads profiles would
-- recurse forever otherwise. `stable` + the (select ...) wrapper at the call
-- sites lets Postgres evaluate each one once per statement instead of once per
-- row. search_path is pinned because a security-definer function that resolves
-- names through the caller's search_path is a privilege-escalation hole.

create or replace function public.is_active()
returns boolean language sql stable security definer set search_path = public, pg_temp as $fn$
  select exists (select 1 from profiles p where p.id = auth.uid() and p.status = 'active');
$fn$;

create or replace function public.my_role()
returns text language sql stable security definer set search_path = public, pg_temp as $fn$
  select p.role_key from profiles p where p.id = auth.uid() and p.status = 'active';
$fn$;

/* The single source of truth for "may this person do this". The client has a
   JS twin of exactly this ladder (see `can()` in app.js) so the UI and the
   database can never disagree about what a role means. */
create or replace function public.can(p_area text, p_need text default 'view')
returns boolean language sql stable security definer set search_path = public, pg_temp as $fn$
  select coalesce((
    select (case rp.level  when 'edit' then 2 when 'view' then 1 else 0 end)
        >= (case p_need    when 'edit' then 2 when 'view' then 1 else 0 end)
    from profiles p
    join role_permissions rp on rp.role_key = p.role_key and rp.area = p_area
    where p.id = auth.uid() and p.status = 'active'
  ), false);
$fn$;

/* Self-service, and deliberately narrow: a person may set their own name and
   nothing else. Role and status are not parameters, so this cannot be turned
   into a way to promote yourself. A blank display name is not an error — it
   hands the field back to fill_display_name() below, which is how somebody
   resets to the automatic "Somchai.P". */
drop function if exists public.update_my_profile(text);
/* An argument that is not given at all leaves that field as it was; an
   argument given as "" clears it. The distinction matters twice:

     * emptying the Display name box has to mean something — it hands the
       field back to the trigger above, which fills the automatic name in
       again. That is a "" from the form, not a missing argument.
     * an older client that calls this with the name alone should not thereby
       wipe the phone number and display name it does not know about. */
create or replace function public.update_my_profile(
  p_full_name text default null, p_display_name text default null, p_phone text default null)
returns void language sql security definer set search_path = public, pg_temp as $fn$
  update profiles
     set full_name    = case when p_full_name    is null then full_name
                             else nullif(btrim(p_full_name), '') end,
         display_name = case when p_display_name is null then display_name
                             else nullif(btrim(p_display_name), '') end,
         phone        = case when p_phone        is null then phone
                             else nullif(btrim(p_phone), '') end,
         updated_at   = now()
   where id = auth.uid();
$fn$;

/* One column, stamped once per sign-in. Deliberately not part of
   update_my_profile: it is written on every boot, and keeping it separate
   means the display-name path stays a deliberate user action. */
create or replace function public.touch_last_seen()
returns void language sql security definer set search_path = public, pg_temp as $fn$
  update profiles set last_seen_at = now() where id = auth.uid();
$fn$;

/* Cleared once the person has chosen their own password. Takes no arguments
   and reads auth.uid() itself, so it can only ever clear the caller's flag. */
create or replace function public.clear_must_change_password()
returns void language sql security definer set search_path = public, pg_temp as $fn$
  update profiles
     set must_change_password = false,
         updated_at = now()
   where id = auth.uid();
$fn$;

grant execute on function public.is_active()               to authenticated;
grant execute on function public.my_role()                 to authenticated;
grant execute on function public.can(text, text)           to authenticated;
grant execute on function public.update_my_profile(text, text, text) to authenticated;
grant execute on function public.touch_last_seen()         to authenticated;
grant execute on function public.clear_must_change_password() to authenticated;

-- ===== Display names, and engineers linked to accounts =====

/* "somchai.prasert@trigo-group.com" -> "Somchai.P". The email address is the
   first source, not the last: every TRIGO address is first name + "." + last
   name, so it is the one spelling of a person that is always there and always
   in the same shape — a name box is whatever somebody typed into it, if they
   typed anything. The rules, in order:

     * an address whose local part splits into two or more pieces on . _ or -
       -> first piece + "." + initial of the last, capitalised on the way
       through (an address is written in lower case, a name is not)
     * unless that first piece is a single character: "n.sirinapanont@" is an
       initial, not a first name, so the full name gets the next word
     * a full name of two or more words -> first word + "." + initial of the
       last, left exactly as the person typed it, so "McDonald" does not come
       back as "Mcdonald"
     * a one-word full name -> that word, unchanged (many Thai accounts have one)
     * nothing but a one-piece address -> that piece, capitalised

   left() counts characters rather than bytes, so a Thai initial survives. */
create or replace function public.derive_display_name(p_full_name text, p_email text default null)
returns text language plpgsql immutable set search_path = public, pg_temp as $fn$
declare
  mail text[];
  name text[];
  n    int;
begin
  -- the address, split on the separators a local part uses
  mail := string_to_array(
            btrim(regexp_replace(
              translate(split_part(coalesce(p_email, ''), '@', 1), '._-', '   '),
              '\s+', ' ', 'g')), ' ');
  n := coalesce(array_length(mail, 1), 0);
  if n > 1 and length(mail[1]) > 1 then
    return initcap(mail[1]) || '.' || upper(left(mail[n], 1));
  end if;

  -- the typed name, for an address that is not first.last (or is an initial)
  name := string_to_array(
            regexp_replace(btrim(coalesce(p_full_name, '')), '\s+', ' ', 'g'), ' ');
  if coalesce(array_length(name, 1), 0) > 1 then
    return name[1] || '.' || upper(left(name[array_length(name, 1)], 1));
  end if;
  if name[1] is not null and name[1] <> '' then return name[1]; end if;

  -- a one-piece address ("info@…", or a nickname) is still better than nothing
  if n = 1 and mail[1] <> '' then return initcap(mail[1]); end if;
  return null;
end;
$fn$;

/* Keeps display_name automatic without making it read-only.
     * blank (or blanked) -> derive it. This is how a person resets to the
       automatic name: clear the box and save.
     * still holding the automatic value while the full name changes -> follow
       the full name. Somebody correcting their spelling should not be left
       with a display name built from the typo.
     * anything else -> leave it alone. A name typed on purpose is not
       overwritten, which is the whole point of the column being editable. */
create or replace function public.fill_display_name()
returns trigger language plpgsql set search_path = public, pg_temp as $fn$
begin
  new.display_name := nullif(btrim(coalesce(new.display_name, '')), '');

  if tg_op = 'UPDATE'
     and new.display_name is not distinct from old.display_name
     and old.display_name is not distinct from public.derive_display_name(old.full_name, old.email)
     and (new.full_name is distinct from old.full_name or new.email is distinct from old.email) then
    new.display_name := null;
  end if;

  if new.display_name is null then
    new.display_name := public.derive_display_name(new.full_name, new.email);
  end if;
  return new;
end;
$fn$;

drop trigger if exists fill_display_name on profiles;
create trigger fill_display_name
  before insert or update on profiles
  for each row execute function public.fill_display_name();

/* Who the Engineer box offers, and the only way a browser can read anyone
   else's profile: name and role, never the email or the status of an account.
   "From Engineer upwards" is read off roles.rank — the same ladder the Users
   pane sorts by — so a role added later sits where its rank puts it instead of
   having to be named here. Viewer (rank 40) falls below the line. */
create or replace function public.engineer_directory()
returns table (id uuid, display_name text, full_name text, phone text, role_key text, rank int, engineer_id uuid)
language sql stable security definer set search_path = public, pg_temp as $fn$
  select p.id,
         coalesce(nullif(btrim(p.display_name), ''), public.derive_display_name(p.full_name, p.email)),
         p.full_name,
         p.phone,
         p.role_key,
         r.rank,
         (select e.id from engineers e where e.profile_id = p.id)
    from profiles p
    join roles r on r.key = p.role_key
   where (select public.is_active())
     and p.status = 'active'
     and r.rank <= coalesce((select r2.rank from roles r2 where r2.key = 'engineer'), 30)
   order by 2;
$fn$;

/* Picking somebody from that list on a mission has to end in an engineers row,
   because engineer_id is what a mission stores and what the colour, the
   filters and the Overview all read. Rather than make every planner visit
   Settings first, the first mission for a new engineer creates their record
   here: named after their display name, with the first unused colour from the
   board's own palette so two engineers do not arrive the same grey.

   security definer, because it is called from two places with different
   permissions — the mission form (Board-edit) and Settings → Engineer
   (Settings-edit) — so both are accepted explicitly, and the account has to be
   one the directory above would have offered either way. */
create or replace function public.ensure_engineer_for_profile(p_profile_id uuid)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $fn$
declare
  v_id    uuid;
  v_name  text;
  v_color text;
  palette text[] := array['#a8d98a','#7fb8ec','#e57fb1','#f6a06b','#f7dd6c',
                          '#f28ba0','#8fd4c8','#b8a6e8','#e8c39e','#9ec5a8'];
begin
  if not ((select public.can('board', 'edit')) or (select public.can('settings', 'edit'))) then
    raise exception 'Your role cannot add engineers.' using errcode = 'insufficient_privilege';
  end if;

  select e.id into v_id from engineers e where e.profile_id = p_profile_id;
  if v_id is not null then return v_id; end if;

  select coalesce(nullif(btrim(p.display_name), ''), public.derive_display_name(p.full_name, p.email))
    into v_name
    from profiles p
    join roles r on r.key = p.role_key
   where p.id = p_profile_id
     and p.status = 'active'
     and r.rank <= coalesce((select r2.rank from roles r2 where r2.key = 'engineer'), 30);
  if v_name is null then
    raise exception 'That account is not an active engineer.' using errcode = 'check_violation';
  end if;

  select c into v_color from unnest(palette) c
   where not exists (select 1 from engineers e where lower(e.color) = lower(c))
   limit 1;

  insert into engineers (name, phone, color, profile_id)
  values (v_name, '', coalesce(v_color, '#9ca3af'), p_profile_id)
  returning id into v_id;
  return v_id;
end;
$fn$;

/* A linked engineer record follows the account's display name, on the same
   "only while it was still the automatic answer" rule as display_name itself —
   so renaming an engineer by hand in Settings sticks, and a person changing
   their own display name does not leave the board showing the old one. */
create or replace function public.sync_engineer_name()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $fn$
begin
  if new.display_name is distinct from old.display_name then
    update engineers
       set name = new.display_name
     where profile_id = new.id
       and name = old.display_name;
  end if;
  return new;
end;
$fn$;

drop trigger if exists sync_engineer_name on profiles;
create trigger sync_engineer_name
  after update of display_name on profiles
  for each row execute function public.sync_engineer_name();

grant execute on function public.derive_display_name(text, text)      to authenticated;
grant execute on function public.engineer_directory()                 to authenticated;
grant execute on function public.ensure_engineer_for_profile(uuid)    to authenticated;

-- ===== auth.users triggers =====

/* The @trigo-group.com rule. A table trigger rather than a client-side check
   or an Auth Hook: it covers sign-up, admin invite and any future OAuth alike,
   and it works on every Supabase plan (Auth Hooks are gated on some). */
create or replace function public.enforce_email_domain()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $fn$
declare
  d text;
begin
  if new.email is null then return new; end if;
  -- an empty allow-list means "no restriction" — so clearing the table by
  -- accident opens sign-up back up rather than locking everyone out
  if not exists (select 1 from public.allowed_email_domains) then return new; end if;
  d := split_part(lower(new.email), '@', 2);
  if not exists (select 1 from public.allowed_email_domains a where a.domain = d) then
    raise exception 'Access is limited to % addresses.',
      (select string_agg('@' || domain, ' or ' order by domain) from public.allowed_email_domains)
      using errcode = 'check_violation';
  end if;
  return new;
end;
$fn$;

/* Every auth user gets a profile the moment they exist, pending by default —
   so a new sign-up shows up in Settings → Users waiting for approval, and an
   invited user is approved by the admin who invited them. */
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $fn$
begin
  insert into public.profiles (id, email, full_name, status)
  values (
    new.id,
    lower(new.email),
    nullif(btrim(coalesce(new.raw_user_meta_data ->> 'full_name', '')), ''),
    'pending'
  )
  on conflict (id) do nothing;
  return new;
end;
$fn$;

create or replace function public.sync_profile_email()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $fn$
begin
  update public.profiles set email = lower(new.email), updated_at = now() where id = new.id;
  return new;
end;
$fn$;

drop trigger if exists enforce_email_domain on auth.users;
create trigger enforce_email_domain
  before insert on auth.users
  for each row execute function public.enforce_email_domain();

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

drop trigger if exists on_auth_user_email_changed on auth.users;
create trigger on_auth_user_email_changed
  after update of email on auth.users
  for each row when (old.email is distinct from new.email)
  execute function public.sync_profile_email();

-- ===== Lock-out guards =====
-- The UI also renders the Admin column read-only and hides the self-demote
-- buttons, but these triggers are what make it true: the same rules cannot be
-- worked around with the anon key from a browser console.

create or replace function public.guard_last_admin()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $fn$
declare
  losing_admin boolean;
begin
  -- NEW is unassigned on DELETE, so the two cases are kept strictly apart
  -- rather than relying on AND short-circuiting inside one expression.
  if tg_op = 'DELETE' then
    losing_admin := (old.role_key = 'admin' and old.status = 'active');
  else
    losing_admin := (old.role_key = 'admin' and old.status = 'active')
                and not (new.role_key = 'admin' and new.status = 'active');
  end if;

  if losing_admin and not exists (
    select 1 from public.profiles p
    where p.id <> old.id and p.role_key = 'admin' and p.status = 'active'
  ) then
    raise exception 'This is the only active admin — promote someone else first.'
      using errcode = 'check_violation';
  end if;

  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$fn$;

drop trigger if exists guard_last_admin on profiles;
create trigger guard_last_admin
  before update or delete on profiles
  for each row execute function public.guard_last_admin();

/* Admin is the role that can always get back in. The rule enforced here is
   narrow on purpose: no area may be switched off for Admin, Users must stay at
   `edit` (that is the pane the matrix itself lives in), and an Admin row cannot
   be deleted out from under the check. Areas that are legitimately read-only
   for everyone — the Overview sections — stay at `view`. */
create or replace function public.guard_admin_permissions()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $fn$
declare
  r_role  text;
  r_area  text;
  r_level text;
begin
  if tg_op = 'DELETE' then
    if old.role_key = 'admin' then
      raise exception 'The Admin role keeps access to every area — its permissions cannot be removed.'
        using errcode = 'check_violation';
    end if;
    return old;
  end if;

  r_role  := new.role_key;
  r_area  := new.area;
  r_level := new.level;

  if r_role = 'admin' then
    if r_level = 'none' then
      raise exception 'The Admin role keeps access to every area — "%" cannot be switched off.', r_area
        using errcode = 'check_violation';
    end if;
    if r_area = 'users' and r_level <> 'edit' then
      raise exception 'Admin must keep full access to Users, or nobody could change these settings again.'
        using errcode = 'check_violation';
    end if;
  end if;
  return new;
end;
$fn$;

drop trigger if exists guard_admin_permissions on role_permissions;
create trigger guard_admin_permissions
  before insert or update or delete on role_permissions
  for each row execute function public.guard_admin_permissions();

/* A protected role (admin) may be relabelled or reordered — that is cosmetic —
   but it can never be deleted, renamed at the key level, or quietly
   unprotected, because everything else here keys off `admin` by name. */
create or replace function public.guard_protected_roles()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $fn$
begin
  if not old.protected then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;
  if tg_op = 'DELETE' then
    raise exception 'The % role is built in and cannot be removed.', old.key
      using errcode = 'check_violation';
  end if;
  if new.key <> old.key or new.protected is distinct from old.protected then
    raise exception 'The % role is built in — its name and protection cannot change.', old.key
      using errcode = 'check_violation';
  end if;
  return new;
end;
$fn$;

drop trigger if exists guard_protected_roles on roles;
create trigger guard_protected_roles
  before update or delete on roles
  for each row execute function public.guard_protected_roles();


-- ===== Forward planning (staleness stamps, Capacity, Forecast) =====
-- Also shipped as migration-2026-09-24-forward-planning.sql for a project that
-- already has data; the two are kept identical. See that file's header for why
-- forecasts live in their own tables rather than a status column.

-- ===== 1. Plan-day stamps =====

create table if not exists plan_day_stamps (
  board_id           uuid not null references boards(id) on delete cascade,
  plan_date          date not null,
  last_edited_at     timestamptz,   -- bumped by trigger on any missions/assignments change
  last_edited_by     text,
  carried_from       date,          -- set when Carry over / Reset / Review changes runs
  carried_at         timestamptz,
  forecast_merged_at timestamptz,   -- set when a forecast for this day is reviewed & merged
  forecast_merged_by text,
  primary key (board_id, plan_date)
);

/* One upsert, shared by both triggers below. The board check matters: deleting
   a board cascades to its missions, and by the time those row triggers fire
   the board row is already gone — inserting a stamp that references it would
   fail the foreign key and, with it, the whole board delete. Same for an
   employee delete cascading to assignments (no board to find: skip). */
create or replace function public._bump_plan_day_stamp(p_board_id uuid, p_plan_date date, p_by text)
returns void language plpgsql security definer set search_path = public, pg_temp as $fn$
begin
  if p_board_id is null or p_plan_date is null then return; end if;
  if not exists (select 1 from boards b where b.id = p_board_id) then return; end if;
  insert into plan_day_stamps (board_id, plan_date, last_edited_at, last_edited_by)
  values (p_board_id, p_plan_date, now(), p_by)
  on conflict (board_id, plan_date) do update
    set last_edited_at = excluded.last_edited_at,
        last_edited_by = excluded.last_edited_by;
end;
$fn$;
revoke execute on function public._bump_plan_day_stamp(uuid, date, text) from public, anon, authenticated;

/* A trigger rather than max(updated_at) because a DELETE has to count too:
   unassigning someone deletes their row, which would leave nothing behind to
   take a max over. OLD and NEW are only touched in the operations that have
   them — NEW is unassigned on DELETE. */
create or replace function public.bump_plan_day_stamp()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $fn$
declare
  v_by    text := coalesce(auth.jwt() ->> 'email', 'system');
begin
  if tg_table_name = 'missions' then
    if tg_op in ('UPDATE', 'DELETE') then
      perform public._bump_plan_day_stamp(old.board_id, old.plan_date, v_by);
    end if;
    if tg_op = 'INSERT' then
      perform public._bump_plan_day_stamp(new.board_id, new.plan_date, v_by);
    elsif tg_op = 'UPDATE' and (new.board_id is distinct from old.board_id or new.plan_date is distinct from old.plan_date) then
      perform public._bump_plan_day_stamp(new.board_id, new.plan_date, v_by);
    end if;
  else  -- assignments: the board the employee works on that day (effective_board: a loan, else their own)
    if tg_op in ('UPDATE', 'DELETE') then
      perform public._bump_plan_day_stamp(public.effective_board(old.employee_id, old.plan_date), old.plan_date, v_by);
    end if;
    if tg_op = 'INSERT' or (tg_op = 'UPDATE' and (new.employee_id is distinct from old.employee_id or new.plan_date is distinct from old.plan_date)) then
      perform public._bump_plan_day_stamp(public.effective_board(new.employee_id, new.plan_date), new.plan_date, v_by);
    end if;
  end if;
  return null;   -- AFTER trigger: the return value is ignored
end;
$fn$;

drop trigger if exists plan_day_stamp on missions;
create trigger plan_day_stamp
  after insert or update or delete on missions
  for each row execute function public.bump_plan_day_stamp();
drop trigger if exists plan_day_stamp on assignments;
create trigger plan_day_stamp
  after insert or update or delete on assignments
  for each row execute function public.bump_plan_day_stamp();

/* Written by the app after a carry (Carry over, Reset Board, Review changes).
   An RPC rather than a plain upsert so carried_at is the SERVER's clock — it is
   compared against last_edited_at, which the trigger above stamps with now(),
   and a browser clock a few minutes out would make that comparison lie. */
create or replace function public.stamp_carry(p_board_id uuid, p_plan_date date, p_carried_from date)
returns void language plpgsql security definer set search_path = public, pg_temp as $fn$
begin
  if not (select public.can('board', 'edit')) then
    raise exception 'Your role cannot change the board.' using errcode = 'insufficient_privilege';
  end if;
  insert into plan_day_stamps (board_id, plan_date, carried_from, carried_at)
  values (p_board_id, p_plan_date, p_carried_from, now())
  on conflict (board_id, plan_date) do update
    set carried_from = excluded.carried_from,
        carried_at   = excluded.carried_at;
end;
$fn$;

/* Written when a planner has reviewed a day's forecast and merged what they
   wanted of it. Hides the "Forecast for this day" banner for good; the
   forecast rows themselves are kept, read-only, for reference. */
create or replace function public.stamp_forecast_merge(p_board_id uuid, p_plan_date date)
returns void language plpgsql security definer set search_path = public, pg_temp as $fn$
begin
  if not (select public.can('board', 'edit')) then
    raise exception 'Your role cannot change the board.' using errcode = 'insufficient_privilege';
  end if;
  insert into plan_day_stamps (board_id, plan_date, forecast_merged_at, forecast_merged_by)
  values (p_board_id, p_plan_date, now(), coalesce(auth.jwt() ->> 'email', 'unknown'))
  on conflict (board_id, plan_date) do update
    set forecast_merged_at = excluded.forecast_merged_at,
        forecast_merged_by = excluded.forecast_merged_by;
end;
$fn$;

-- ===== 2. Capacity demand =====

-- One row per board, date, HOST and shift: the site the people are needed
-- at, by the same name the Host list and every mission use.
create table if not exists capacity_demand (
  id         uuid primary key default gen_random_uuid(),
  board_id   uuid not null references boards(id) on delete cascade,
  plan_date  date not null,
  host       text not null,
  shift      text not null check (shift in ('day', 'night')),
  headcount  int  not null check (headcount >= 0),
  note       text,
  updated_by text,
  updated_at timestamptz not null default now(),
  unique (board_id, plan_date, host, shift)
);
-- The first draft of this table was keyed by customer. A database that ran
-- that draft keeps its rows; the column (and its unique key) is renamed.
do $$
begin
  if exists (select 1 from information_schema.columns
              where table_schema = 'public' and table_name = 'capacity_demand' and column_name = 'customer')
     and not exists (select 1 from information_schema.columns
              where table_schema = 'public' and table_name = 'capacity_demand' and column_name = 'host') then
    alter table capacity_demand rename column customer to host;
  end if;
  if exists (select 1 from pg_constraint where conname = 'capacity_demand_board_id_plan_date_customer_shift_key') then
    alter table capacity_demand rename constraint capacity_demand_board_id_plan_date_customer_shift_key
      to capacity_demand_board_id_plan_date_host_shift_key;
  end if;
end $$;
create index if not exists capacity_demand_date_idx on capacity_demand(plan_date);

-- ===== 3. Forecast layer =====

create table if not exists forecast_missions (
  id          uuid primary key default gen_random_uuid(),
  board_id    uuid not null references boards(id) on delete cascade,
  plan_date   date not null,
  number      text not null,
  host        text not null,
  customer    text not null,
  shift       text not null check (shift in ('day', 'night')),
  start_time  time not null default '08:00',
  end_time    time not null default '17:00',
  ppe         text,
  remark      text,
  engineer_id uuid references engineers(id) on delete set null,
  created_by  text,
  updated_by  text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
-- one forecast card per board + date + number + shift + host. An older database has the key without the host: one mission at two hosts on a day is two forecast cards too
alter table forecast_missions drop constraint if exists forecast_missions_board_id_plan_date_number_shift_key;
do $$
begin
  alter table forecast_missions add constraint forecast_missions_unique_number_shift_host unique (board_id, plan_date, number, shift, host);
exception when duplicate_object or duplicate_table then null;
end $$;
create index if not exists forecast_missions_board_date_idx on forecast_missions(board_id, plan_date);

-- One row per employee per date, like assignments: a forecast placement is a
-- soft hold, and the unique key is what makes a second engineer's placement of
-- the same person a visible collision instead of a silent double-booking.
create table if not exists forecast_assignments (
  id                  uuid primary key default gen_random_uuid(),
  employee_id         uuid not null references employees(id) on delete cascade,
  plan_date           date not null,
  forecast_mission_id uuid references forecast_missions(id) on delete cascade,
  zone                text check (zone in ('annual', 'sick', 'business', 'unpaid', 'exchange')),
  held_by             text,          -- email of the engineer who placed the hold
  updated_at          timestamptz not null default now(),
  unique (employee_id, plan_date),
  check ((forecast_mission_id is not null and zone is null) or
         (forecast_mission_id is null and zone is not null))
);
create index if not exists forecast_assignments_date_idx on forecast_assignments(plan_date);

-- Every time someone takes a person out of ANOTHER engineer's hold. Stays
-- unacknowledged — a red flag on the losing mission — until somebody
-- acknowledges it, so an engineer who was offline when it happened still sees it.
create table if not exists forecast_hold_events (
  id                       uuid primary key default gen_random_uuid(),
  employee_id              uuid not null references employees(id) on delete cascade,
  plan_date                date not null,
  from_forecast_mission_id uuid references forecast_missions(id) on delete cascade,  -- null if the hold was a leave zone
  from_zone                text,
  from_held_by             text not null,   -- the engineer who lost the person
  to_forecast_mission_id   uuid references forecast_missions(id) on delete set null,
  to_zone                  text,
  taken_by                 text not null,   -- the engineer who moved them
  taken_at                 timestamptz not null default now(),
  acknowledged_at          timestamptz,
  acknowledged_by          text
);
create index if not exists forecast_hold_events_open_idx on forecast_hold_events(from_held_by) where acknowledged_at is null;
create index if not exists forecast_hold_events_mission_idx on forecast_hold_events(from_forecast_mission_id);

/* The only way the app places, moves or removes a person in a forecast. One
   function so the move and the "you took someone's hold" record happen in the
   same transaction — a second, separate insert could fail after the move had
   already happened, and the losing engineer would never be told.

   p_mission_id / p_zone: exactly one of them to place someone, neither to
   take them off the forecast (back to standby). An event is only written when
   the existing hold belongs to someone else: re-arranging your own holds is
   not news to anybody, and neither is a hold nobody owns ('migrated'). */
create or replace function public.set_forecast_assignment(
  p_employee_id uuid, p_plan_date date, p_mission_id uuid default null, p_zone text default null)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $fn$
declare
  v_me    text := lower(coalesce(auth.jwt() ->> 'email', 'unknown'));
  v_old   forecast_assignments%rowtype;
  v_event uuid;
begin
  if not (select public.can('forecast', 'edit')) then
    raise exception 'Your role cannot change forecasts.' using errcode = 'insufficient_privilege';
  end if;
  if p_mission_id is not null and p_zone is not null then
    raise exception 'A forecast placement is a mission or a leave type, not both.' using errcode = 'check_violation';
  end if;
  if p_mission_id is not null and not exists (
    select 1 from forecast_missions fm join employees e on e.board_id = fm.board_id
     where fm.id = p_mission_id and fm.plan_date = p_plan_date and e.id = p_employee_id
  ) then
    raise exception 'That forecast mission is not on this employee''s board for this date.' using errcode = 'check_violation';
  end if;

  select * into v_old from forecast_assignments
   where employee_id = p_employee_id and plan_date = p_plan_date
   for update;

  if found and v_old.forecast_mission_id is not distinct from p_mission_id
           and v_old.zone is not distinct from p_zone then
    return jsonb_build_object('changed', false);
  end if;

  -- 'migrated' marks a hold the data migration could not attribute to
  -- anyone: there is nobody to tell, so taking it is not an event
  if found and v_old.held_by is not null and lower(v_old.held_by) <> v_me
           and lower(v_old.held_by) <> 'migrated' then
    insert into forecast_hold_events (employee_id, plan_date, from_forecast_mission_id, from_zone,
                                      from_held_by, to_forecast_mission_id, to_zone, taken_by)
    values (p_employee_id, p_plan_date, v_old.forecast_mission_id, v_old.zone,
            v_old.held_by, p_mission_id, p_zone, v_me)
    returning id into v_event;
  end if;

  if p_mission_id is null and p_zone is null then
    delete from forecast_assignments where employee_id = p_employee_id and plan_date = p_plan_date;
  else
    insert into forecast_assignments (employee_id, plan_date, forecast_mission_id, zone, held_by, updated_at)
    values (p_employee_id, p_plan_date, p_mission_id, p_zone, v_me, now())
    on conflict (employee_id, plan_date) do update
      set forecast_mission_id = excluded.forecast_mission_id,
          zone                = excluded.zone,
          held_by             = excluded.held_by,
          updated_at          = excluded.updated_at;
  end if;

  return jsonb_build_object('changed', true, 'event_id', v_event,
                            'taken_from', case when v_event is not null then v_old.held_by end);
end;
$fn$;

/* Anyone who may edit forecasts may acknowledge a lost hold — the engineer who
   lost the person is the usual one, but a manager clearing the flag for a
   colleague on leave is fine too. who/when are stamped server-side. */
create or replace function public.acknowledge_hold_events(p_ids uuid[])
returns int language plpgsql security definer set search_path = public, pg_temp as $fn$
declare
  n int;
begin
  if not (select public.can('forecast', 'edit')) then
    raise exception 'Your role cannot change forecasts.' using errcode = 'insufficient_privilege';
  end if;
  update forecast_hold_events
     set acknowledged_at = now(),
         acknowledged_by = lower(coalesce(auth.jwt() ->> 'email', 'unknown'))
   where id = any(p_ids) and acknowledged_at is null;
  get diagnostics n = row_count;
  return n;
end;
$fn$;

-- ===== 4. Confirm horizon backstop =====

/* Calendar days, Bangkok time (current_date alone is UTC, which is 7 hours
   behind the planners). Deliberately looser than the app's rule of "next
   working day" so a long holiday such as Songkran never blocks a real plan. */
create or replace function public.within_confirm_horizon(p_date date)
returns boolean language sql stable set search_path = public, pg_temp as $fn$
  select p_date <= (now() at time zone 'Asia/Bangkok')::date + 10
$fn$;

grant execute on function public.stamp_carry(uuid, date, date)                     to authenticated;
grant execute on function public.stamp_forecast_merge(uuid, date)                  to authenticated;
grant execute on function public.set_forecast_assignment(uuid, date, uuid, text)   to authenticated;
grant execute on function public.acknowledge_hold_events(uuid[])                   to authenticated;
grant execute on function public.within_confirm_horizon(date)                      to authenticated;
grant execute on function public.effective_board(uuid, date)                     to authenticated;

-- ===== Row Level Security =====
-- The rule is: read if your account is active, write only if your role has
-- `edit` on the area that table belongs to (see role_permissions above).
--
-- Reads stay wide on purpose. The board cannot render without missions,
-- assignments and employees, so a Viewer must be able to read them; what a
-- Viewer loses is the ability to change anything. Hiding individual Overview
-- SECTIONS is a presentation choice made in app.js — those sections are
-- computed from these same rows, so it is not, and cannot be, a data barrier.

alter table boards             enable row level security;
alter table engineers          enable row level security;
alter table service_areas      enable row level security;
alter table employees          enable row level security;
alter table missions           enable row level security;
alter table assignments        enable row level security;
alter table day_overrides      enable row level security;
alter table plan_days          enable row level security;
alter table deployment_history enable row level security;
alter table hosts              enable row level security;
alter table employee_notes     enable row level security;
alter table employee_loans     enable row level security;
alter table plan_day_stamps      enable row level security;
alter table capacity_demand      enable row level security;
alter table forecast_missions    enable row level security;
alter table forecast_assignments enable row level security;
alter table forecast_hold_events enable row level security;

-- ===== Row Level Security on the new tables =====

alter table roles                 enable row level security;
alter table role_permissions      enable row level security;
alter table profiles              enable row level security;
alter table allowed_email_domains enable row level security;

-- Every active user needs the role list and the matrix to render their own UI,
-- so both are readable; only Users-edit can change them.
drop policy if exists "roles readable" on roles;
create policy "roles readable" on roles
  for select using ((select public.is_active()));
drop policy if exists "roles writable by user admins" on roles;
create policy "roles writable by user admins" on roles
  for all using ((select public.can('users','edit'))) with check ((select public.can('users','edit')));

drop policy if exists "role_permissions readable" on role_permissions;
create policy "role_permissions readable" on role_permissions
  for select using ((select public.is_active()));
drop policy if exists "role_permissions writable by user admins" on role_permissions;
create policy "role_permissions writable by user admins" on role_permissions
  for all using ((select public.can('users','edit'))) with check ((select public.can('users','edit')));

-- A person can always read their own row — that is how the app knows it is
-- still pending, and how the sign-in screen explains why. Seeing everyone
-- else's needs the Users area.
drop policy if exists "profiles read own or all" on profiles;
create policy "profiles read own or all" on profiles
  for select using (id = auth.uid() or (select public.can('users')));

-- Deliberately no self-update policy: a person changes their own display name
-- through update_my_profile(), which cannot touch role or status.
drop policy if exists "profiles managed by user admins" on profiles;
create policy "profiles managed by user admins" on profiles
  for update using ((select public.can('users','edit'))) with check ((select public.can('users','edit')));
drop policy if exists "profiles deletable by user admins" on profiles;
create policy "profiles deletable by user admins" on profiles
  for delete using ((select public.can('users','edit')));
-- Rows are created by handle_new_user() (security definer), never by a client.

drop policy if exists "allowed_email_domains readable" on allowed_email_domains;
create policy "allowed_email_domains readable" on allowed_email_domains
  for select using ((select public.is_active()));
drop policy if exists "allowed_email_domains writable by user admins" on allowed_email_domains;
create policy "allowed_email_domains writable by user admins" on allowed_email_domains
  for all using ((select public.can('users','edit'))) with check ((select public.can('users','edit')));

-- ===== Row Level Security rewrite on the existing tables =====
-- Replaces the original "any signed-in user can do anything" policies
-- (auth.role() = 'authenticated') with: read if your account is active, write
-- only if your role has `edit` on the area that table belongs to.
--
-- Reads stay wide on purpose. The board cannot render without missions,
-- assignments and employees, so a Viewer must be able to read them; what a
-- Viewer loses is the ability to change anything. (Hiding individual Overview
-- SECTIONS is a presentation choice made in app.js — those sections are
-- computed from these same rows, so it is not, and cannot be, a data barrier.)

do $$
declare
  m record;
begin
  for m in select * from (values
    ('missions',           'board'),
    ('assignments',        'board'),
    ('employee_loans',     'board'),
    ('plan_days',          'board'),
    ('day_overrides',      'board'),
    ('deployment_history', 'board'),
    ('plan_day_stamps',    'board'),
    ('capacity_demand',    'capacity'),
    ('forecast_missions',  'forecast'),
    ('forecast_assignments', 'forecast'),
    ('forecast_hold_events', 'forecast'),
    ('employees',          'emplist'),
    ('employee_notes',     'emplist'),
    ('hosts',              'hostlist'),
    ('engineers',          'settings'),
    ('service_areas',      'settings'),
    ('boards',             'settings')
  ) as v(tbl, area)
  loop
    -- the original single all-in-one policy from schema.sql
    execute format('drop policy if exists %I on public.%I', 'authenticated read/write ' || m.tbl, m.tbl);
    -- and our own, so this file can be re-run
    execute format('drop policy if exists %I on public.%I', m.tbl || ' read', m.tbl);
    execute format('drop policy if exists %I on public.%I', m.tbl || ' insert', m.tbl);
    execute format('drop policy if exists %I on public.%I', m.tbl || ' update', m.tbl);
    execute format('drop policy if exists %I on public.%I', m.tbl || ' delete', m.tbl);

    execute format(
      'create policy %I on public.%I for select using ((select public.is_active()))',
      m.tbl || ' read', m.tbl);
    execute format(
      'create policy %I on public.%I for insert with check ((select public.can(%L, ''edit'')))',
      m.tbl || ' insert', m.tbl, m.area);
    execute format(
      'create policy %I on public.%I for update using ((select public.can(%L, ''edit''))) with check ((select public.can(%L, ''edit'')))',
      m.tbl || ' update', m.tbl, m.area, m.area);
    execute format(
      'create policy %I on public.%I for delete using ((select public.can(%L, ''edit'')))',
      m.tbl || ' delete', m.tbl, m.area);
  end loop;
end $$;

-- Deleting a board is its own permission (see migration-2026-09-29b-board-delete.sql).
drop policy if exists "boards delete" on public.boards;
create policy "boards delete" on public.boards
  for delete using ((select public.can('boarddelete', 'edit')));

-- Renaming a board needs the same grant (see migration-2026-09-29c-board-rename.sql).
create or replace function public.guard_board_rename()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $fn$
begin
  if new.name is distinct from old.name and auth.uid() is not null
     and not public.can('boarddelete', 'edit') then
    raise exception 'Only roles allowed to rename & delete boards may rename a board.'
      using errcode = 'insufficient_privilege';
  end if;
  return new;
end;
$fn$;
drop trigger if exists guard_board_rename on boards;
create trigger guard_board_rename
  before update on boards
  for each row execute function public.guard_board_rename();

-- ===== Horizon backstop on missions and assignments =====
-- Replaces the write policies the RLS loop in schema.sql creates for these two
-- tables with the same rule plus the calendar ceiling. Reads are unchanged.
-- NOTE: re-running migration-2026-09-04b-user-management.sql would put the
-- plain policies back — run this file again after it if that ever happens.

do $$
declare
  t text;
begin
  foreach t in array array['missions', 'assignments']
  loop
    execute format('drop policy if exists %I on public.%I', t || ' insert', t);
    execute format('drop policy if exists %I on public.%I', t || ' update', t);
    execute format('drop policy if exists %I on public.%I', t || ' delete', t);
    execute format(
      'create policy %I on public.%I for insert with check ((select public.can(''board'', ''edit'')) and public.within_confirm_horizon(plan_date))',
      t || ' insert', t);
    execute format(
      'create policy %I on public.%I for update using ((select public.can(''board'', ''edit'')) and public.within_confirm_horizon(plan_date)) with check ((select public.can(''board'', ''edit'')) and public.within_confirm_horizon(plan_date))',
      t || ' update', t);
    execute format(
      'create policy %I on public.%I for delete using ((select public.can(''board'', ''edit'')) and public.within_confirm_horizon(plan_date))',
      t || ' delete', t);
  end loop;
end $$;

-- ===== Realtime: broadcast changes to every connected client =====
-- deployment_history is deliberately NOT added below: nothing renders it live
-- across clients, the Host Record tab just reads it fresh on every modal open.
-- Wrapped so re-running doesn't error if a table is already in the publication.

do $$
begin
  alter publication supabase_realtime add table boards;
exception when duplicate_object then null;
end $$;
do $$
begin
  alter publication supabase_realtime add table engineers;
exception when duplicate_object then null;
end $$;
do $$
begin
  alter publication supabase_realtime add table service_areas;
exception when duplicate_object then null;
end $$;
do $$
begin
  alter publication supabase_realtime add table employees;
exception when duplicate_object then null;
end $$;
do $$
begin
  alter publication supabase_realtime add table missions;
exception when duplicate_object then null;
end $$;
do $$
begin
  alter publication supabase_realtime add table assignments;
exception when duplicate_object then null;
end $$;
do $$
begin
  alter publication supabase_realtime add table employee_loans;
exception when duplicate_object then null;
end $$;
do $$
begin
  alter publication supabase_realtime add table day_overrides;
exception when duplicate_object then null;
end $$;
do $$
begin
  alter publication supabase_realtime add table plan_days;
exception when duplicate_object then null;
end $$;
do $$
begin
  alter publication supabase_realtime add table hosts;
exception when duplicate_object then null;
end $$;
do $$
begin
  alter publication supabase_realtime add table profiles;
exception when duplicate_object then null;
end $$;
do $$
begin
  alter publication supabase_realtime add table roles;
exception when duplicate_object then null;
end $$;
do $$
begin
  alter publication supabase_realtime add table role_permissions;
exception when duplicate_object then null;
end $$;
-- plan_day_stamps is deliberately NOT added: it is written on every board edit,
-- and the missions/assignments events that cause those writes already make
-- every open board re-read its stamps.

do $$
begin
  alter publication supabase_realtime add table capacity_demand;
exception when duplicate_object then null;
end $$;
do $$
begin
  alter publication supabase_realtime add table forecast_missions;
exception when duplicate_object then null;
end $$;
do $$
begin
  alter publication supabase_realtime add table forecast_assignments;
exception when duplicate_object then null;
end $$;
do $$
begin
  alter publication supabase_realtime add table forecast_hold_events;
exception when duplicate_object then null;
end $$;

-- ===== Forecast merge review (migration-2026-09-29-forecast-merge-review.sql) =====
-- Decisions per person on "Review & merge", an alert to the engineer whose
-- forecast was not used, and a log of every decision. See that file's header.

-- ===== Forecast merge review: 1. Merge alerts on forecast_hold_events =====

alter table forecast_hold_events add column if not exists kind     text not null default 'taken';
alter table forecast_hold_events add column if not exists reason   text;
alter table forecast_hold_events add column if not exists detail   jsonb;
alter table forecast_hold_events add column if not exists merge_id uuid;
alter table forecast_hold_events alter column employee_id drop not null;
do $$
begin
  alter table forecast_hold_events add constraint forecast_hold_events_kind_check
    check (kind in ('taken', 'merge'));
exception when duplicate_object then null;
end $$;
do $$
begin
  alter table forecast_hold_events add constraint forecast_hold_events_employee_check
    check (kind = 'merge' or employee_id is not null);
exception when duplicate_object then null;
end $$;

-- ===== Forecast merge review: 2. The decision log =====

create table if not exists forecast_merge_decisions (
  id             uuid primary key default gen_random_uuid(),
  merge_id       uuid not null,
  board_id       uuid not null references boards(id) on delete cascade,
  plan_date      date not null,
  item_type      text not null check (item_type in ('person', 'field', 'add', 'remove')),
  employee_id    uuid references employees(id) on delete set null,
  mission_number text,
  mission_shift  text,
  field          text,
  carry_value    text,           -- what the carry-over said, as the planner saw it
  forecast_value text,           -- what the forecast said
  choice         text not null check (choice in ('carry', 'forecast')),
  forecaster     text,           -- read from the forecast rows by record_forecast_merge
  reason         text,
  merged_by      text not null,
  merged_at      timestamptz not null default now()
);
create index if not exists forecast_merge_decisions_day_idx on forecast_merge_decisions(board_id, plan_date);

/* p_items: one object per decision —
     { type: 'person'|'field'|'add'|'remove', choice: 'carry'|'forecast',
       employee_id, mission_number, mission_shift, field,
       carry_value, forecast_value, reason }
   The forecaster is looked up here: the holder of the person's forecast
   placement, the last editor of a changed mission detail, the creator of a
   new mission. An alert goes out only for a 'carry' choice, and never to the
   planner themself or to a hold nobody owns ('migrated'). */
create or replace function public.record_forecast_merge(p_board_id uuid, p_plan_date date, p_items jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $fn$
declare
  v_me         text := lower(coalesce(auth.jwt() ->> 'email', 'unknown'));
  v_merge      uuid := gen_random_uuid();
  v_now        timestamptz := now();
  v_it         jsonb;
  v_type       text;
  v_choice     text;
  v_emp        uuid;
  v_fm         uuid;
  v_zone       text;
  v_forecaster text;
  v_reason     text;
  v_events     int := 0;
  v_rows       int := 0;
begin
  if not (select public.can('board', 'edit')) then
    raise exception 'Your role cannot change the board.' using errcode = 'insufficient_privilege';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' then
    raise exception 'Merge decisions must be a list.' using errcode = 'invalid_parameter_value';
  end if;

  for v_it in select value from jsonb_array_elements(p_items) loop
    v_type   := v_it ->> 'type';
    v_choice := v_it ->> 'choice';
    v_emp    := nullif(v_it ->> 'employee_id', '')::uuid;
    v_reason := nullif(left(btrim(coalesce(v_it ->> 'reason', '')), 500), '');
    v_fm := null; v_zone := null; v_forecaster := null;

    if v_type = 'person' then
      if v_emp is null or not exists (select 1 from employees where id = v_emp and board_id = p_board_id) then
        raise exception 'That employee is not on this board.' using errcode = 'check_violation';
      end if;
      select fa.forecast_mission_id, fa.zone, fa.held_by into v_fm, v_zone, v_forecaster
        from forecast_assignments fa
       where fa.employee_id = v_emp and fa.plan_date = p_plan_date;
    elsif v_type in ('field', 'add') then
      select fm.id, case when v_type = 'add' then fm.created_by else coalesce(fm.updated_by, fm.created_by) end
        into v_fm, v_forecaster
        from forecast_missions fm
       where fm.board_id = p_board_id and fm.plan_date = p_plan_date
         and fm.number = v_it ->> 'mission_number' and fm.shift = v_it ->> 'mission_shift';
    end if;

    insert into forecast_merge_decisions (merge_id, board_id, plan_date, item_type, employee_id,
                                          mission_number, mission_shift, field, carry_value, forecast_value,
                                          choice, forecaster, reason, merged_by, merged_at)
    values (v_merge, p_board_id, p_plan_date, v_type, v_emp,
            v_it ->> 'mission_number', v_it ->> 'mission_shift', v_it ->> 'field',
            v_it ->> 'carry_value', v_it ->> 'forecast_value',
            v_choice, v_forecaster, v_reason, v_me, v_now);
    v_rows := v_rows + 1;

    if v_choice = 'carry' and v_forecaster is not null
       and lower(v_forecaster) <> v_me and lower(v_forecaster) <> 'migrated' then
      insert into forecast_hold_events (kind, employee_id, plan_date, from_forecast_mission_id, from_zone,
                                        from_held_by, taken_by, taken_at, reason, merge_id, detail)
      values ('merge', case when v_type = 'person' then v_emp end, p_plan_date, v_fm, v_zone,
              v_forecaster, v_me, v_now, v_reason, v_merge,
              jsonb_build_object('type', v_type, 'board_id', p_board_id,
                                 'mission_number', v_it ->> 'mission_number', 'mission_shift', v_it ->> 'mission_shift',
                                 'field', v_it ->> 'field',
                                 'carry_value', v_it ->> 'carry_value', 'forecast_value', v_it ->> 'forecast_value'));
      v_events := v_events + 1;
    end if;
  end loop;

  insert into plan_day_stamps (board_id, plan_date, forecast_merged_at, forecast_merged_by)
  values (p_board_id, p_plan_date, v_now, coalesce(auth.jwt() ->> 'email', 'unknown'))
  on conflict (board_id, plan_date) do update
    set forecast_merged_at = excluded.forecast_merged_at,
        forecast_merged_by = excluded.forecast_merged_by;

  return jsonb_build_object('merge_id', v_merge, 'decisions', v_rows, 'events', v_events);
end;
$fn$;

grant execute on function public.record_forecast_merge(uuid, date, jsonb) to authenticated;

-- ===== Forecast merge review: 3. Row Level Security =====
-- Anyone active can read the log. There are no write policies: the only way
-- in is record_forecast_merge, so a row can't be edited after the fact.

alter table forecast_merge_decisions enable row level security;
drop policy if exists "forecast_merge_decisions read" on forecast_merge_decisions;
create policy "forecast_merge_decisions read" on forecast_merge_decisions
  for select using ((select public.is_active()));

-- Not in the realtime publication: the log is read when the "Forecast merged"
-- note opens it, and the merge's own mission/assignment writes already make
-- every open board re-read the day. The alerts ride forecast_hold_events,
-- which is already published.

-- ===== The Mission register, the Site Admin role and the new-year number =====
-- Also shipped as migration-2026-11-09-mission-register.sql for a project that
-- already has data; the two are kept identical. See that file's header for why.

-- ===== Missions: 1. The Site Admin role =====

insert into roles (key, label, rank, protected) values ('siteadmin', 'Site Admin', 35, false)
on conflict (key) do nothing;

-- Site Admin starts as a Viewer everywhere (whatever areas this project has)...
insert into role_permissions (role_key, area, level)
select 'siteadmin', rp.area, rp.level from role_permissions rp
 where rp.role_key = 'viewer'
   and not exists (select 1 from role_permissions x where x.role_key = 'siteadmin' and x.area = rp.area);

-- ...and every role gets the two new areas. Only rows that are missing are added, so re-running
-- never undoes a change made in Settings -> Roles & permissions.
insert into role_permissions (role_key, area, level)
select v.role_key, v.area, v.level from (values
  ('admin','missions','edit'),      ('manager','missions','edit'),      ('engineer','missions','edit'),
  ('siteadmin','missions','edit'),  ('viewer','missions','view'),
  ('admin','missionadmin','edit'),  ('manager','missionadmin','edit'),  ('engineer','missionadmin','none'),
  ('siteadmin','missionadmin','edit'), ('viewer','missionadmin','none')
) as v(role_key, area, level)
where exists (select 1 from roles r where r.key = v.role_key)
  and not exists (select 1 from role_permissions rp where rp.role_key = v.role_key and rp.area = v.area);

-- ===== Missions: 2. The register =====

create table if not exists mission_register (
  id          uuid primary key default gen_random_uuid(),
  board_id    uuid not null references boards(id) on delete cascade,
  number      text not null,
  shift       text not null check (shift in ('day', 'night')),
  -- the details of the latest day on the board (what "Add to board" uses)
  host        text,
  customer    text,
  start_time  time,
  end_time    time,
  engineer_id uuid references engineers(id) on delete set null,
  ppe         text,
  remark      text,
  status      text not null default 'open' check (status in ('open', 'closed')),
  opened_on   date,          -- first day on the board (or the Start date typed in Bulk edit)
  last_on     date,          -- latest day on the board
  closed_on   date,          -- the last working day, when closed
  closed_by   text,
  closed_at   timestamptz,
  close_note  text,
  -- 'board': made by saving a mission on a day; 'list': added on the Missions tab (Bulk edit)
  -- before it was on any day. Only a 'board' row is forgotten when its last day is deleted.
  source      text not null default 'board' check (source in ('board', 'list')),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  updated_by  text,
  unique (board_id, number, shift)
);
-- every host the mission is done at (one customer, several hosts). Empty = just the host above. Set by the New
-- Mission form with several hosts, by merging two missions and by "Hosts…" on the mission; the Add to board host
-- picker offers these (migration-2026-11-19-mission-hosts.sql)
alter table mission_register add column if not exists hosts text[] not null default '{}';
create index if not exists mission_register_number_idx on mission_register(number);

create table if not exists mission_number_history (
  id          uuid primary key default gen_random_uuid(),
  old_number  text not null,
  new_number  text not null,
  valid_from  date not null,
  entered_by  text,
  entered_at  timestamptz not null default now()
);
create index if not exists mission_number_history_new_idx on mission_number_history(new_number);
create index if not exists mission_number_history_old_idx on mission_number_history(old_number);

-- ===== Missions: 3. Keeping the register in step with the daily rows =====

/* After a mission is saved on a day: create or refresh its register row. The details follow the
   latest day, so editing tomorrow's card changes what the register says, editing an old day
   does not. */
create or replace function public.sync_mission_register()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $fn$
begin
  if not exists (select 1 from boards b where b.id = new.board_id) then return null; end if;
  insert into mission_register (board_id, number, shift, host, customer, start_time, end_time,
                                engineer_id, ppe, remark, opened_on, last_on, updated_by)
  values (new.board_id, new.number, new.shift, new.host, new.customer, new.start_time, new.end_time,
          new.engineer_id, new.ppe, new.remark, new.plan_date, new.plan_date,
          coalesce(auth.jwt() ->> 'email', 'system'))
  on conflict (board_id, number, shift) do update set
    opened_on   = least(mission_register.opened_on, excluded.opened_on),
    last_on     = greatest(mission_register.last_on, excluded.last_on),
    host        = case when excluded.last_on >= coalesce(mission_register.last_on, excluded.last_on) then excluded.host        else mission_register.host end,
    customer    = case when excluded.last_on >= coalesce(mission_register.last_on, excluded.last_on) then excluded.customer    else mission_register.customer end,
    start_time  = case when excluded.last_on >= coalesce(mission_register.last_on, excluded.last_on) then excluded.start_time  else mission_register.start_time end,
    end_time    = case when excluded.last_on >= coalesce(mission_register.last_on, excluded.last_on) then excluded.end_time    else mission_register.end_time end,
    engineer_id = case when excluded.last_on >= coalesce(mission_register.last_on, excluded.last_on) then excluded.engineer_id else mission_register.engineer_id end,
    ppe         = case when excluded.last_on >= coalesce(mission_register.last_on, excluded.last_on) then excluded.ppe         else mission_register.ppe end,
    remark      = case when excluded.last_on >= coalesce(mission_register.last_on, excluded.last_on) then excluded.remark      else mission_register.remark end,
    updated_at  = now();
  return null;
end;
$fn$;

/* Before a mission is added to a day: a closed mission is never put on a day after it closed.
   This is what makes carry over (and any other copy) skip it; the app checks first and explains
   when someone types a closed number by hand. */
create or replace function public.skip_closed_mission()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $fn$
begin
  if exists (select 1 from mission_register r
              where r.board_id = new.board_id and r.number = new.number and r.shift = new.shift
                and r.status = 'closed' and r.closed_on is not null and new.plan_date > r.closed_on) then
    return null;
  end if;
  return new;
end;
$fn$;

/* After a mission is removed from a day: if it is now on no day at all, is still open and has no
   number history, it was a mistake (a typo, a test) — drop its register row too. A row added on the
   Missions tab (source 'list') is kept: it was meant to exist before any day had it. */
create or replace function public.forget_unused_mission()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $fn$
begin
  delete from mission_register r
   where r.board_id = old.board_id and r.number = old.number and r.shift = old.shift
     and r.status = 'open'
     and not exists (select 1 from missions m where m.board_id = old.board_id and m.number = old.number and m.shift = old.shift)
     and not exists (select 1 from mission_number_history h where h.new_number = old.number or h.old_number = old.number)
     and r.source = 'board';
  return null;
end;
$fn$;

drop trigger if exists sync_mission_register on missions;
create trigger sync_mission_register
  after insert or update on missions
  for each row execute function public.sync_mission_register();
drop trigger if exists skip_closed_mission on missions;
create trigger skip_closed_mission
  before insert on missions
  for each row execute function public.skip_closed_mission();
drop trigger if exists forget_unused_mission on missions;
create trigger forget_unused_mission
  after delete on missions
  for each row execute function public.forget_unused_mission();

-- ===== Missions: 4. Back-fill from the days already planned =====

insert into mission_register (board_id, number, shift, host, customer, start_time, end_time, engineer_id,
                              ppe, remark, opened_on, last_on, status, closed_on, closed_by, closed_at, close_note, updated_by)
select distinct on (m.board_id, m.number, m.shift)
       m.board_id, m.number, m.shift, m.host, m.customer, m.start_time, m.end_time, m.engineer_id,
       m.ppe, m.remark, f.first_on, f.last_on,
       case when f.last_on >= b.latest - 7 then 'open' else 'closed' end,
       case when f.last_on >= b.latest - 7 then null else f.last_on end,
       case when f.last_on >= b.latest - 7 then null else 'migration' end,
       case when f.last_on >= b.latest - 7 then null else now() end,
       case when f.last_on >= b.latest - 7 then null
            else 'Closed by the 2026-11-09 migration: not on the board in the 7 days before its latest planned day' end,
       'migration'
  from missions m
  join (select board_id, number, shift, min(plan_date) as first_on, max(plan_date) as last_on
          from missions group by board_id, number, shift) f
    on f.board_id = m.board_id and f.number = m.number and f.shift = m.shift
  join (select board_id, max(plan_date) as latest from missions group by board_id) b
    on b.board_id = m.board_id
 order by m.board_id, m.number, m.shift, m.plan_date desc
on conflict (board_id, number, shift) do nothing;

-- ===== Missions: 5. Close, reopen, new-year numbers =====

create or replace function public.close_mission(p_id uuid, p_closed_on date, p_note text default null)
returns void language plpgsql security definer set search_path = public, pg_temp as $fn$
declare
  r mission_register%rowtype;
  v_by text := coalesce(auth.jwt() ->> 'email', 'system');
begin
  if not (select public.can('missions', 'edit')) then
    raise exception 'Your role cannot close missions.' using errcode = 'insufficient_privilege';
  end if;
  if p_closed_on is null then
    raise exception 'Choose the last working day.' using errcode = 'check_violation';
  end if;
  select * into r from mission_register where id = p_id for update;
  if not found then
    raise exception 'That mission is not in the Missions list.' using errcode = 'no_data_found';
  end if;
  if r.status = 'closed' then
    raise exception 'Mission % is already closed.', r.number using errcode = 'check_violation';
  end if;
  if exists (select 1 from missions m
               join plan_days pd on pd.board_id = m.board_id and pd.plan_date = m.plan_date and pd.locked_at is not null
              where m.board_id = r.board_id and m.number = r.number and m.shift = r.shift and m.plan_date > p_closed_on) then
    raise exception 'Mission % is on a locked day after %. Unlock that day first, or choose a later last working day.', r.number, p_closed_on
      using errcode = 'check_violation';
  end if;
  -- closed first: the delete below must not make forget_unused_mission drop the row
  update mission_register
     set status = 'closed', closed_on = p_closed_on, closed_by = v_by, closed_at = now(),
         close_note = nullif(btrim(coalesce(p_note, '')), ''),
         last_on = least(coalesce(last_on, p_closed_on), p_closed_on),
         updated_at = now(), updated_by = v_by
   where id = p_id;
  -- the days after: the mission comes off (its crew's assignments go with it, back to Standby)
  delete from deployment_history
   where board_id = r.board_id and mission_number = r.number and plan_date > p_closed_on
     and exists (select 1 from missions m join assignments a on a.mission_id = m.id
                  where m.board_id = r.board_id and m.number = r.number and m.shift = r.shift
                    and m.plan_date = deployment_history.plan_date and a.employee_id = deployment_history.employee_id);
  delete from missions where board_id = r.board_id and number = r.number and shift = r.shift and plan_date > p_closed_on;
  if to_regclass('public.forecast_missions') is not null then
    execute 'delete from forecast_missions where board_id = $1 and number = $2 and shift = $3 and plan_date > $4'
      using r.board_id, r.number, r.shift, p_closed_on;
  end if;
end;
$fn$;

create or replace function public.reopen_mission(p_id uuid)
returns void language plpgsql security definer set search_path = public, pg_temp as $fn$
declare
  v_by text := coalesce(auth.jwt() ->> 'email', 'system');
begin
  -- anyone who may close a mission may reopen it (Engineer and up, Site Admin); missionadmin keeps the new-year numbers
  if not (select public.can('missions', 'edit')) then
    raise exception 'Your role cannot reopen missions.' using errcode = 'insufficient_privilege';
  end if;
  update mission_register
     set status = 'open', closed_on = null, closed_by = null, closed_at = null, close_note = null,
         updated_at = now(), updated_by = v_by
   where id = p_id and status = 'closed';
  if not found then
    raise exception 'That mission is not closed.' using errcode = 'no_data_found';
  end if;
end;
$fn$;

/* The new-year numbers. p_items: [{"old": "LCBTH.26.0005", "new": "LCBTH.27.0001"}, ...].
   Every register row with the old number (all boards, both shifts) takes the new one, and so does
   every day from p_valid_from on; earlier days keep the old number. All or nothing. */
create or replace function public.renumber_missions(p_items jsonb, p_valid_from date)
returns int language plpgsql security definer set search_path = public, pg_temp as $fn$
declare
  it jsonb;
  v_old text;
  v_new text;
  v_count int := 0;
  v_by text := coalesce(auth.jwt() ->> 'email', 'system');
  v_stamps boolean := to_regclass('public.plan_day_stamps') is not null;
  v_site text := '[A-Z][A-Z0-9]{' || (public.mission_prefix_length() - 1) || ',9}';
begin
  if not (select public.can('missionadmin', 'edit')) then
    raise exception 'Your role cannot enter new mission numbers.' using errcode = 'insufficient_privilege';
  end if;
  if p_valid_from is null then
    raise exception 'Choose the date the new numbers start.' using errcode = 'check_violation';
  end if;
  -- renaming a day is not a change to its plan: keep the days' edit stamps as they were, so no
  -- carried-over day starts saying its source was edited
  if v_stamps then
    create temp table if not exists _renumber_stamps (board_id uuid, plan_date date, last_edited_at timestamptz, last_edited_by text) on commit drop;
    delete from _renumber_stamps where true;
    insert into _renumber_stamps
      select board_id, plan_date, last_edited_at, last_edited_by from plan_day_stamps where plan_date >= p_valid_from;
  end if;
  for it in select * from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) loop
    v_old := upper(btrim(it ->> 'old'));
    v_new := upper(btrim(it ->> 'new'));
    if v_new !~ ('^' || v_site || '\.[0-9]{2}\.[0-9]{4}$') then
      raise exception 'Mission number % is not in the form PREFIX.YY.NNNN.', v_new using errcode = 'check_violation';
    end if;
    if v_new = v_old then continue; end if;
    if not exists (select 1 from mission_register where number = v_old) then
      raise exception 'Mission % is not in the Missions list.', v_old using errcode = 'no_data_found';
    end if;
    if exists (select 1 from mission_register where number = v_new) then
      raise exception 'Mission number % is already used.', v_new using errcode = 'unique_violation';
    end if;
    update mission_register set number = v_new, updated_at = now(), updated_by = v_by where number = v_old;
    update missions set number = v_new where number = v_old and plan_date >= p_valid_from;
    if to_regclass('public.forecast_missions') is not null then
      execute 'update forecast_missions set number = $1 where number = $2 and plan_date >= $3' using v_new, v_old, p_valid_from;
    end if;
    update deployment_history set mission_number = v_new where mission_number = v_old and plan_date >= p_valid_from;
    insert into mission_number_history (old_number, new_number, valid_from, entered_by)
    values (v_old, v_new, p_valid_from, v_by);
    v_count := v_count + 1;
  end loop;
  if v_stamps then
    update plan_day_stamps s set last_edited_at = t.last_edited_at, last_edited_by = t.last_edited_by
      from _renumber_stamps t where t.board_id = s.board_id and t.plan_date = s.plan_date;
    delete from plan_day_stamps s
     where s.plan_date >= p_valid_from and s.carried_at is null and s.forecast_merged_at is null
       and not exists (select 1 from _renumber_stamps t where t.board_id = s.board_id and t.plan_date = s.plan_date);
  end if;
  return v_count;
end;
$fn$;

grant execute on function public.close_mission(uuid, date, text)     to authenticated;
grant execute on function public.reopen_mission(uuid)                to authenticated;
grant execute on function public.renumber_missions(jsonb, date)      to authenticated;

/* A wrong or temporary number corrected on every day (migration-2026-11-11). */
/* The SHORTEST site code a mission number may start with: Settings -> Mission numbers (app_settings
   'mission_prefix_length', 2 to 10), 5 until it is changed or while there is no app_settings table. A site code may
   be longer, up to 10 characters (HEVMITH.26.0001): migration-2026-12-13-mission-number-long-site-code.sql. Once there
   are sites (migration-2026-12-14-sites.sql) the list decides and the shortest is 2. */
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

create or replace function public.replace_mission_number(p_old text, p_new text)
returns int language plpgsql security definer set search_path = public, pg_temp as $fn$
declare
  v_old text := btrim(coalesce(p_old, ''));
  v_new text := upper(regexp_replace(coalesce(p_new, ''), '\s', '', 'g'));
  v_by text := coalesce(auth.jwt() ->> 'email', 'system');
  v_from date;
  v_rows int;
  v_stamps boolean := to_regclass('public.plan_day_stamps') is not null;
  v_site text := '[A-Z][A-Z0-9]{' || (public.mission_prefix_length() - 1) || ',9}';
begin
  if not (select public.can('missions', 'edit')) then
    raise exception 'Your role cannot change mission numbers.' using errcode = 'insufficient_privilege';
  end if;
  if v_new !~ ('^' || v_site || '\.[0-9]{2}\.([0-9]{4}|TMP[0-9]{3})$') then
    raise exception 'Mission number % is not in the form PREFIX.YY.NNNN (or a temporary PREFIX.YY.TMPNNN).', v_new using errcode = 'check_violation';
  end if;
  if v_new = v_old then return 0; end if;
  if v_new ~ '\.TMP[0-9]{3}$' and v_old ~ ('^' || v_site || '\.[0-9]{2}\.[0-9]{4}$') then
    raise exception 'Mission % already has its Etraq number.', v_old using errcode = 'check_violation';
  end if;
  if not exists (select 1 from mission_register where number = v_old) then
    raise exception 'Mission % is not in the Missions list.', v_old using errcode = 'no_data_found';
  end if;
  select min(opened_on) into v_from from mission_register where number = v_old;
  -- in use: on the Missions list or on a day. A number only in the history (a mission once had it, then was
  -- renamed) is free again, since Etraq gives a number to one job: a typo can go back to the number the job
  -- always had. A temporary number that was replaced is never given out twice.
  if exists (select 1 from mission_register where number = v_new)
     or exists (select 1 from missions where number = v_new)
     or (v_new ~ '\.TMP[0-9]{3}$' and exists (select 1 from mission_number_history where old_number = v_new)) then
    raise exception 'Mission number % is already used.', v_new using errcode = 'unique_violation';
  end if;
  -- renaming a day is not a change to its plan: keep the days' edit stamps as they were
  if v_stamps then
    create temp table if not exists _replace_stamps (board_id uuid, plan_date date, last_edited_at timestamptz, last_edited_by text) on commit drop;
    delete from _replace_stamps where true;
    insert into _replace_stamps
      select s.board_id, s.plan_date, s.last_edited_at, s.last_edited_by from plan_day_stamps s
       where exists (select 1 from missions m where m.board_id = s.board_id and m.plan_date = s.plan_date and m.number = v_old);
  end if;
  update mission_register set number = v_new, updated_at = now(), updated_by = v_by where number = v_old;
  get diagnostics v_rows = row_count;
  update missions set number = v_new where number = v_old;
  if to_regclass('public.forecast_missions') is not null then
    execute 'update forecast_missions set number = $1 where number = $2' using v_new, v_old;
  end if;
  update deployment_history set mission_number = v_new where mission_number = v_old;
  insert into mission_number_history (old_number, new_number, valid_from, entered_by)
  values (v_old, v_new, coalesce(v_from, current_date), v_by);
  if v_stamps then
    update plan_day_stamps s set last_edited_at = t.last_edited_at, last_edited_by = t.last_edited_by
      from _replace_stamps t where t.board_id = s.board_id and t.plan_date = s.plan_date;
    delete from plan_day_stamps s
     where s.carried_at is null and s.forecast_merged_at is null
       and exists (select 1 from missions m where m.board_id = s.board_id and m.plan_date = s.plan_date and m.number = v_new)
       and not exists (select 1 from _replace_stamps t where t.board_id = s.board_id and t.plan_date = s.plan_date);
  end if;
  return v_rows;
end;
$fn$;

grant execute on function public.replace_mission_number(text, text) to authenticated;

/* Fix mission number when the correct number is already the same job's other spelling (migration-2026-11-18b).
   A typo (a stray character in front, typed from the wrong keyboard) is often made on a mission that already
   exists under the right number on the same board and shift, closed or open: the two Missions list rows and
   the two sets of days are one job. This moves every day of p_old under p_new. A day that has both keeps the
   card of p_new at the same host and gets the crew of the other (a person is on one mission a day, so no crew is lost; two cards at two different hosts stay two cards: one mission, several hosts; the
   Leader, a highlight and "not hidden" carry over when the card kept has none). The two Missions list rows
   become one: the first and last day of both, open if either is open (a closed one is reopened), the details of the one
   with the later last day. The number history, the Host Record
   and the days' edit stamps follow replace_mission_number. Refused when the new number is also on another
   board or shift (a different location), or when both numbers are on one forecast day. Whether the two are the
   same job is the person's call: the Fix number dialog merges a plain spelling of the number straight away
   (MissionNumber.sameSpelling) and asks for a tick, with the other mission's host, customer and dates in
   front of them, for anything else (a letter too many in the site code). Returns how many days had both. */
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
  v_site text := '[A-Z][A-Z0-9]{' || (public.mission_prefix_length() - 1) || ',9}';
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

-- ===== Missions: 6. Row Level Security and Realtime =====

alter table mission_register       enable row level security;
alter table mission_number_history enable row level security;

drop policy if exists "mission_register read" on mission_register;
create policy "mission_register read" on mission_register
  for select using ((select public.is_active()));
drop policy if exists "mission_register insert" on mission_register;
create policy "mission_register insert" on mission_register
  for insert with check ((select public.can('missions', 'edit')));
drop policy if exists "mission_register update" on mission_register;
create policy "mission_register update" on mission_register
  for update using ((select public.can('missions', 'edit'))) with check ((select public.can('missions', 'edit')));
drop policy if exists "mission_register delete" on mission_register;
create policy "mission_register delete" on mission_register
  for delete using ((select public.can('missionadmin', 'edit')));

-- the history is written only by renumber_missions()
drop policy if exists "mission_number_history read" on mission_number_history;
create policy "mission_number_history read" on mission_number_history
  for select using ((select public.is_active()));

do $$
begin
  alter publication supabase_realtime add table mission_register;
exception when duplicate_object then null;
end $$;

-- ===== The job details of a mission, the Mission lists and the host contacts =====
-- (migration-2026-12-09-mission-details.sql: the columns, the lists and who may change them are explained there)

-- ===== Mission details: 1. The job details on the register =====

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

-- ===== Mission details: 2. The host contacts =====

alter table hosts add column if not exists contacts jsonb not null default '[]'::jsonb;
alter table hosts drop constraint if exists hosts_contacts_check;
alter table hosts add constraint hosts_contacts_check check (jsonb_typeof(contacts) = 'array');

-- ===== Mission details: 3. The Mission lists =====

create table if not exists mission_lists (
  id         uuid primary key default gen_random_uuid(),
  kind       text not null check (kind in ('system', 'subsystem', 'mission_type', 'operation', 'management_fee', 'rate_profile', 'invoice_timing')),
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

-- ===== Mission details: 4. The permission: who changes the lists =====

insert into role_permissions (role_key, area, level)
select v.role_key, v.area, v.level from (values
  ('admin','missionlists','edit'),   ('manager','missionlists','edit'),
  ('engineer','missionlists','view'), ('siteadmin','missionlists','view'), ('viewer','missionlists','view')
) as v(role_key, area, level)
where exists (select 1 from roles r where r.key = v.role_key)
  and not exists (select 1 from role_permissions rp where rp.role_key = v.role_key and rp.area = v.area);

-- ===== Mission details: 5. Row Level Security and Realtime =====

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

-- ===== Mission admin: 1. The admin fields on the register =====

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

-- ===== Mission admin: 2. The money, in its own table =====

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

-- ===== Mission admin: 3. The notes log =====

create table if not exists mission_notes (
  id          uuid primary key default gen_random_uuid(),
  register_id uuid not null references mission_register(id) on delete cascade,
  body        text not null check (btrim(body) <> ''),
  created_at  timestamptz not null default now(),
  created_by  text
);
create index if not exists mission_notes_register_idx on mission_notes (register_id);

-- ===== Mission admin: 4. Three more lists =====

alter table mission_lists drop constraint if exists mission_lists_kind_check;
alter table mission_lists add constraint mission_lists_kind_check
  check (kind in ('system', 'subsystem', 'mission_type', 'operation', 'management_fee', 'rate_profile', 'invoice_timing'));

insert into mission_lists (kind, value, sort) values
  ('invoice_timing', 'URGENT INV CASE', 1),
  ('invoice_timing', 'INV process follow customer schedule', 2)
on conflict (kind, parent, value) do nothing;

-- ===== Mission admin: 5. The permission: who sees and changes the paperwork and the money =====

insert into role_permissions (role_key, area, level)
select v.role_key, v.area, v.level from (values
  ('admin','missioncommercial','edit'),   ('manager','missioncommercial','edit'), ('siteadmin','missioncommercial','edit'),
  ('engineer','missioncommercial','none'), ('viewer','missioncommercial','none'),
  ('admin','missionfees','edit'),         ('manager','missionfees','edit'),       ('siteadmin','missionfees','edit'),
  ('engineer','missionfees','view'),      ('viewer','missionfees','none')
) as v(role_key, area, level)
where exists (select 1 from roles r where r.key = v.role_key)
  and not exists (select 1 from role_permissions rp where rp.role_key = v.role_key and rp.area = v.area);

-- ===== Mission admin: 6. Row Level Security and Realtime =====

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

-- ===== Workbook import: 1. Last year's number (migration-2026-12-13) =====

create or replace function public.record_previous_number(p_new text, p_old text)
returns boolean language plpgsql security definer set search_path = public, pg_temp as $fn$
declare
  v_new text := upper(btrim(coalesce(p_new, '')));
  v_old text := upper(btrim(coalesce(p_old, '')));
  v_site text := '[A-Z][A-Z0-9]{' || (public.mission_prefix_length() - 1) || '}';
begin
  if not (select public.can('missionadmin', 'edit')) then
    raise exception 'Your role cannot enter mission numbers.' using errcode = 'insufficient_privilege';
  end if;
  if v_new !~ ('^' || v_site || '\.[0-9]{2}\.[0-9]{4}$') then
    raise exception 'Mission number % is not in the form PREFIX.YY.NNNN.', v_new using errcode = 'check_violation';
  end if;
  if v_old !~ ('^' || v_site || '\.[0-9]{2}\.[0-9]{4}$') then
    raise exception 'Last year''s number % is not in the form PREFIX.YY.NNNN.', v_old using errcode = 'check_violation';
  end if;
  if split_part(v_old, '.', 2)::int >= split_part(v_new, '.', 2)::int then
    raise exception '% is not from an earlier year than %.', v_old, v_new using errcode = 'check_violation';
  end if;
  if exists (select 1 from mission_number_history where new_number = v_new) then return false; end if;
  insert into mission_number_history (old_number, new_number, valid_from, entered_by)
  values (v_old, v_new, make_date(2000 + split_part(v_new, '.', 2)::int, 1, 1), coalesce(auth.jwt() ->> 'email', 'system'));
  return true;
end;
$fn$;

grant execute on function public.record_previous_number(text, text) to authenticated;

-- ===== Seed data (matches the current app defaults) =====
-- Only seeds each table the first time it's empty, so re-running never duplicates rows.

insert into boards (name)
select v.name from (values ('Non-Rayong'), ('Rayong')) as v(name)
where not exists (select 1 from boards);

insert into service_areas (name, color)
select v.name, v.color from (values
  ('LCB', '#f28ba0'), ('AYT', '#f6a06b'), ('NPT', '#7fb8ec'), ('Wellgrow', '#f5c26b'),
  ('AMATA', '#f7dd6c'), ('BENZ', '#e8e8e8'), ('RAYONG', '#a8d98a')
) as v(name, color)
where not exists (select 1 from service_areas);

insert into engineers (name, phone, color)
select v.name, v.phone, v.color from (values
  ('Phada', '063-206-7730', '#a8d98a'),
  ('Tanakit', '065-945-6413', '#7fb8ec'),
  ('Sunicha', '063-023-8939', '#e57fb1'),
  ('Suriya', '081-175-5147', '#f6a06b'),
  ('Phrajak', '', '#f7dd6c'),
  ('Janjira', '062-743-0920', '#c0c4cb'),
  ('Wipa', '065-205-1752', '#c0c4cb')
) as v(name, phone, color)
where not exists (select 1 from engineers);

-- ===== Shared settings (migration-2026-11-09b-app-settings.sql) =====
-- One row per setting; a setting with no row uses the app's own default. Today: host_experienced_days and host_at_risk_max.

create table if not exists app_settings (
  key        text primary key,
  value      jsonb not null,
  updated_at timestamptz not null default now(),
  updated_by text
);

-- What each known setting may hold. Dropped and added again so a re-run also brings an older copy of
-- this table (one that only knew host_experienced_days) up to date; other keys are free.
alter table app_settings drop constraint if exists app_settings_value_ok;
alter table app_settings add constraint app_settings_value_ok check (
  case key
    when 'host_experienced_days' then
      jsonb_typeof(value) = 'number'
      and case when (value #>> '{}') ~ '^[0-9]{1,3}$' then (value #>> '{}')::int between 1 and 365 else false end
    when 'host_at_risk_max' then
      jsonb_typeof(value) = 'number'
      and case when (value #>> '{}') ~ '^[0-9]{1,2}$' then (value #>> '{}')::int between 0 and 99 else false end
    when 'mission_prefix_length' then
      jsonb_typeof(value) = 'number'
      and case when (value #>> '{}') ~ '^[0-9]{1,2}$' then (value #>> '{}')::int between 2 and 10 else false end
    else true
  end
);

alter table app_settings enable row level security;

drop policy if exists "app_settings read" on app_settings;
create policy "app_settings read" on app_settings
  for select using ((select public.is_active()));
drop policy if exists "app_settings insert" on app_settings;
create policy "app_settings insert" on app_settings
  for insert with check ((select public.can('settings', 'edit')));
drop policy if exists "app_settings update" on app_settings;
create policy "app_settings update" on app_settings
  for update using ((select public.can('settings', 'edit'))) with check ((select public.can('settings', 'edit')));
drop policy if exists "app_settings delete" on app_settings;
create policy "app_settings delete" on app_settings
  for delete using ((select public.can('settings', 'edit')));

do $$
begin
  alter publication supabase_realtime add table app_settings;
exception when duplicate_object then null;
end $$;

-- ===== "My part is planned" ticks (plan_day_ready) =====
-- Also shipped as migration-2026-11-12-plan-day-ready.sql, for a project that already has data;
-- see that file for what it is for. One row per ticked engineer per board per day.

create table if not exists plan_day_ready (
  board_id    uuid not null references boards(id) on delete cascade,
  plan_date   date not null,
  engineer_id uuid not null references engineers(id) on delete cascade,
  ticked_by   text,
  ticked_at   timestamptz not null default now(),
  primary key (board_id, plan_date, engineer_id)
);

/* May the signed-in account tick (or untick) this engineer? Their own engineer record, or any
   engineer for an Admin or a Manager — and only with Edit on the Board. */
create or replace function public.can_tick_ready(p_engineer_id uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp as $fn$
  select (select public.can('board', 'edit'))
     and (coalesce((select public.my_role()) in ('admin', 'manager'), false)
          or exists (select 1 from engineers e where e.id = p_engineer_id and e.profile_id = auth.uid()));
$fn$;
grant execute on function public.can_tick_ready(uuid) to authenticated;

alter table plan_day_ready enable row level security;

drop policy if exists "plan_day_ready read" on plan_day_ready;
create policy "plan_day_ready read" on plan_day_ready
  for select using ((select public.is_active()));
drop policy if exists "plan_day_ready insert" on plan_day_ready;
create policy "plan_day_ready insert" on plan_day_ready
  for insert with check (public.can_tick_ready(engineer_id));
drop policy if exists "plan_day_ready delete" on plan_day_ready;
create policy "plan_day_ready delete" on plan_day_ready
  for delete using (public.can_tick_ready(engineer_id));

do $$
begin
  alter publication supabase_realtime add table plan_day_ready;
exception when duplicate_object then null;
end $$;

-- ===== Mission numbers are always capitals =====
-- Also shipped as migration-2026-11-12b-mission-number-capitals.sql, for a project that already has data:
-- a trigger capitalises the number on missions, forecast_missions and mission_register, and numbers
-- already saved are capitalised once.

create or replace function public.uppercase_mission_number()
returns trigger language plpgsql as $fn$
begin
  new.number := upper(new.number);
  return new;
end;
$fn$;

drop trigger if exists aaa_uppercase_mission_number on missions;
create trigger aaa_uppercase_mission_number
  before insert or update of number on missions
  for each row execute function public.uppercase_mission_number();

do $$
begin
  if to_regclass('public.forecast_missions') is not null then
    drop trigger if exists aaa_uppercase_mission_number on forecast_missions;
    create trigger aaa_uppercase_mission_number
      before insert or update of number on forecast_missions
      for each row execute function public.uppercase_mission_number();
  end if;
  if to_regclass('public.mission_register') is not null then
    drop trigger if exists aaa_uppercase_mission_number on mission_register;
    create trigger aaa_uppercase_mission_number
      before insert or update of number on mission_register
      for each row execute function public.uppercase_mission_number();
  end if;
end $$;

/* The numbers already saved. */
do $$
declare
  v_stamps boolean := to_regclass('public.plan_day_stamps') is not null;
  v_left int := 0;
  n int;
  v_row record;
begin
  -- the days that will be renamed: their stamps are put back afterwards (has_stamp: the day had one)
  if v_stamps then
    create temp table if not exists _caps_stamps (board_id uuid, plan_date date, has_stamp boolean, last_edited_at timestamptz, last_edited_by text) on commit drop;
    delete from _caps_stamps where true;
    insert into _caps_stamps
      select d.board_id, d.plan_date, s.board_id is not null, s.last_edited_at, s.last_edited_by
        from (select distinct board_id, plan_date from missions where number <> upper(number)) d
        left join plan_day_stamps s on s.board_id = d.board_id and s.plan_date = d.plan_date;
  end if;

  -- The Missions list first, so the register trigger on missions finds each capital row waiting.
  -- Rows that differ only by case (Amata new mission / AMATA NEW MISSION) are one mission: the one with the
  -- latest day is kept (a capital row first among equals), the dates and the status are folded into it
  -- (open if any of them is open) and the others are removed. Two of them cannot both be renamed anyway:
  -- the list has one row per board, number and shift.
  if to_regclass('public.mission_register') is not null then
    create temp table if not exists _caps_reg_keep (id uuid, opened_on date, last_on date, any_open boolean, closed_on date) on commit drop;
    create temp table if not exists _caps_reg_drop (id uuid) on commit drop;
    delete from _caps_reg_keep where true;
    delete from _caps_reg_drop where true;
    insert into _caps_reg_keep
      select t.id, g.opened_on, g.last_on, g.any_open, g.closed_on
        from (select id, row_number() over (partition by board_id, shift, upper(number)
                                            order by last_on desc nulls last, (number = upper(number)) desc, created_at, id) as rn,
                     count(*) over (partition by board_id, shift, upper(number)) as c,
                     board_id, shift, upper(number) as un
                from mission_register) t
        join (select board_id, shift, upper(number) as un, min(opened_on) as opened_on, max(last_on) as last_on,
                     bool_or(status = 'open') as any_open, max(closed_on) as closed_on
                from mission_register group by board_id, shift, upper(number)) g
          on g.board_id = t.board_id and g.shift = t.shift and g.un = t.un
       where t.rn = 1 and t.c > 1;
    insert into _caps_reg_drop
      select t.id
        from (select id, row_number() over (partition by board_id, shift, upper(number)
                                            order by last_on desc nulls last, (number = upper(number)) desc, created_at, id) as rn
                from mission_register) t
        join mission_register r on r.id = t.id
        join (select board_id, shift, upper(number) as un from mission_register group by 1, 2, 3 having count(*) > 1) d
          on d.board_id = r.board_id and d.shift = r.shift and d.un = upper(r.number)
       where t.rn > 1;
    delete from mission_register where id in (select id from _caps_reg_drop);
    get diagnostics n = row_count;
    update mission_register r
       set opened_on = k.opened_on, last_on = k.last_on,
           status = case when k.any_open then 'open' else r.status end,
           closed_on = case when k.any_open then null else k.closed_on end,
           closed_by = case when k.any_open then null else r.closed_by end,
           closed_at = case when k.any_open then null else r.closed_at end,
           close_note = case when k.any_open then null else r.close_note end
      from _caps_reg_keep k where k.id = r.id;
    if n > 0 then
      raise notice '% Missions list row(s) that differed only by upper/lower case were folded into one row each.', n;
    end if;
    update mission_register set number = upper(number) where number <> upper(number);
  end if;

  -- the days: one per board, day, shift and number. Two lower-case days that become the same number, or a
  -- lower-case day next to its capital twin, are two missions on one day: left alone, listed below.
  update missions m set number = upper(m.number)
    from (select id from (select id, row_number() over (partition by board_id, plan_date, shift, upper(number)
                                                         order by (number = upper(number)) desc, created_at, id) as rn
                            from missions) t where t.rn = 1) k
   where m.id = k.id and m.number <> upper(m.number);

  if to_regclass('public.forecast_missions') is not null then
    update forecast_missions m set number = upper(m.number)
      from (select id from (select id, row_number() over (partition by board_id, plan_date, shift, upper(number)
                                                           order by (number = upper(number)) desc, created_at, id) as rn
                              from forecast_missions) t where t.rn = 1) k
     where m.id = k.id and m.number <> upper(m.number);
  end if;

  update deployment_history set mission_number = upper(mission_number) where mission_number <> upper(mission_number);
  if to_regclass('public.mission_number_history') is not null then
    update mission_number_history set old_number = upper(old_number) where old_number <> upper(old_number);
    update mission_number_history set new_number = upper(new_number) where new_number <> upper(new_number);
  end if;
  if to_regclass('public.forecast_merge_decisions') is not null then
    update forecast_merge_decisions set mission_number = upper(mission_number) where mission_number <> upper(mission_number);
  end if;

  if v_stamps then
    update plan_day_stamps s set last_edited_at = t.last_edited_at, last_edited_by = t.last_edited_by
      from _caps_stamps t where t.has_stamp and t.board_id = s.board_id and t.plan_date = s.plan_date;
    -- a day that had no stamp gets none from the renaming either
    delete from plan_day_stamps s
     where s.carried_at is null and s.forecast_merged_at is null
       and exists (select 1 from _caps_stamps t where not t.has_stamp and t.board_id = s.board_id and t.plan_date = s.plan_date);
  end if;

  for v_row in select 'board day' as kind, board_id, plan_date, shift, number from missions where number <> upper(number)
           union all
           select 'forecast day', board_id, plan_date, shift, number from forecast_missions where number <> upper(number)
           order by 1, 2, 3, 5 limit 50 loop
    v_left := v_left + 1;
    raise notice 'Left in lower case: % % % % "%": the same number in capitals is already on that day. Merge the two by hand.', v_row.kind, v_row.board_id, v_row.plan_date, v_row.shift, v_row.number;
  end loop;
end $$;

-- Sites (migration-2026-12-14-sites.sql): a mission number's site code is a site created in Settings -> Sites.
-- ===== Sites: 1. The list =====

create table if not exists sites (
  code        text primary key check (code ~ '^[A-Z][A-Z0-9]{1,9}$'),
  name        text not null default '' check (length(name) <= 120),
  created_at  timestamptz not null default now(),
  created_by  text,
  updated_at  timestamptz,
  updated_by  text
);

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

-- ===== The crew mission link =====
-- Also shipped as migration-2026-12-02b-crew-link.sql, for a project that already has data.
-- Run once in the Supabase SQL Editor (safe to re-run), then redeploy the app. Until it has run the
-- app works exactly as before: no Crew steps on the board, and crew.html says it is not in use.
--
-- What it is: one fixed link (crew.html) where each person on a board, permanent or on-call, sees
-- only their own mission for their next working day. A planner presses Send to crew; that saves a
-- FIXED COPY of every person's card for the board's day, and the crew page only ever reads copies,
-- never the live board. Later edits reach the crew on the next send. Nobody signs in with an account:
-- a person types their TRIGO ID (or, with none, their mobile number) and the board's 4-digit PIN once,
-- and that browser is then set up for them.
--
--   * boards.crew_link — the switch, per board (Settings -> Boards). Off: no Send to crew, and the
--     crew page answers "not in use for your board". boards.crew_reminder — when an unsent next
--     working day turns amber on the board (17:00 to begin with).
--   * crew_board_pins — the board's PIN. Kept as it is, not hashed: four digits are no secret from a
--     hash, and planners must be able to show it. Nobody reads the table directly (no policy); the
--     planner functions below hand it to someone with Edit on the Board.
--   * crew_phones — set-up browsers. Only a sha256 of the key is stored. A key is good for 30 days
--     (Settings -> Crew link) from its last use, until the PIN change that signs every phone out (epoch), until a planner
--     clears it, or until the person is deactivated.
--   * crew_attempts — wrong sign-ins, for the try limit: 5 from one browser, or 10 for one ID, in
--     15 minutes lock that for 15 minutes (all three set in Settings -> Crew link, app_settings). Rows older than a day are deleted as new ones come in.
--   * crew_sends / crew_cards — each send is numbered 1, 2, 3... per board and day, and holds one
--     card per person (jsonb). A card that differs from the person's card in the send before is
--     marked 'major' (host, mission, shift, hours, Leader, leave or PPE: the person is asked to press
--     Got it) or 'minor' (a remark, the crew list: it updates quietly). Withdraw hides the latest send
--     until the next one.
--   * crew_views — who opened which send, and who pressed Got it. Kept 90 days.
--   * The crew page calls three functions as the public (anon) key: crew_sign_in, crew_cards_for and
--     crew_confirm. They are the only way in; every crew table is closed to the public key.
--   * Planners call crew_status (anyone active: the four steps), and, with Edit on the Board,
--     crew_preview, crew_send, crew_withdraw, crew_pin, crew_set_pin and crew_clear_phone.
--   * On-call staff's cards leave out the customer and the other crew members' names, and show the mission number
--     and the remark; each of the four is a choice in Settings -> Crew link.

-- employees.active comes from migration-2026-08-23-employee-active.sql; added here too (the same
-- definition) so this file also runs where that one has not
alter table employees add column if not exists active boolean not null default true;

-- ===== the switch and the reminder time, per board =====
alter table boards add column if not exists crew_link boolean not null default false;
alter table boards add column if not exists crew_reminder time not null default '17:00';
-- the group message a planner copies after a send, per board (Settings -> Boards); NULL = the app's default text.
-- {board} {day} {link} in the first, {day} {time} {changed} {link} in the second (after Send again).
alter table boards add column if not exists crew_message text;
alter table boards add column if not exists crew_message_again text;

-- ===== tables =====
create table if not exists crew_board_pins (
  board_id   uuid primary key references boards(id) on delete cascade,
  pin        text not null check (pin ~ '^[0-9]{4}$'),
  epoch      integer not null default 1,
  changed_at timestamptz not null default now(),
  changed_by text
);

create table if not exists crew_phones (
  token_hash   text primary key,
  employee_id  uuid not null references employees(id) on delete cascade,
  board_id     uuid not null references boards(id) on delete cascade,
  epoch        integer not null,
  created_at   timestamptz not null default now(),
  last_used_at timestamptz not null default now(),
  cleared_at   timestamptz
);
create index if not exists crew_phones_employee_idx on crew_phones(employee_id);

create table if not exists crew_attempts (
  id  bigserial primary key,
  key text not null,
  at  timestamptz not null default now()
);
create index if not exists crew_attempts_key_idx on crew_attempts(key, at);

create table if not exists crew_sends (
  id           uuid primary key default gen_random_uuid(),
  board_id     uuid not null references boards(id) on delete cascade,
  plan_date    date not null,
  seq          integer not null,
  sent_at      timestamptz not null default now(),
  sent_by      text,
  withdrawn_at timestamptz,
  withdrawn_by text,
  unique (board_id, plan_date, seq)
);

create table if not exists crew_cards (
  send_id     uuid not null references crew_sends(id) on delete cascade,
  employee_id uuid not null references employees(id) on delete cascade,
  card        jsonb not null,
  change      text check (change in ('major', 'minor')),
  was         jsonb,
  primary key (send_id, employee_id)
);
create index if not exists crew_cards_employee_idx on crew_cards(employee_id);

create table if not exists crew_views (
  id          bigserial primary key,
  employee_id uuid not null references employees(id) on delete cascade,
  send_id     uuid not null references crew_sends(id) on delete cascade,
  kind        text not null check (kind in ('open', 'confirm')),
  at          timestamptz not null default now(),
  unique (employee_id, send_id, kind)
);

-- ===== row level security: closed, except reading sends and views (the planner's live steps) =====
alter table crew_board_pins enable row level security;
alter table crew_phones     enable row level security;
alter table crew_attempts   enable row level security;
alter table crew_sends      enable row level security;
alter table crew_cards      enable row level security;
alter table crew_views      enable row level security;

drop policy if exists "crew_sends read" on crew_sends;
create policy "crew_sends read" on crew_sends for select using ((select public.is_active()));
drop policy if exists "crew_views read" on crew_views;
create policy "crew_views read" on crew_views for select using ((select public.is_active()));

revoke all on crew_board_pins, crew_phones, crew_attempts, crew_cards from anon, authenticated;
revoke insert, update, delete on crew_sends, crew_views from anon, authenticated;
revoke all on crew_sends, crew_views from anon;

do $$
begin
  alter publication supabase_realtime add table crew_sends;
exception when duplicate_object then null;
end $$;
do $$
begin
  alter publication supabase_realtime add table crew_views;
exception when duplicate_object then null;
end $$;

-- ===== helpers =====
/* today in Thailand, whatever the server's time zone */
create or replace function public.crew_today()
returns date language sql stable set search_path = public, pg_temp as $fn$
  select (now() at time zone 'Asia/Bangkok')::date
$fn$;

create or replace function public.crew_hash(p_text text)
returns text language sql immutable set search_path = public, pg_temp as $fn$
  select encode(sha256(convert_to(coalesce(p_text, ''), 'UTF8')), 'hex')
$fn$;

/* "T1047", "t-1047", "1047" -> T1047; "086-551-2390", "+66 86 551 2390" -> 0865512390 */
create or replace function public.crew_norm_id(p_text text)
returns text language sql immutable set search_path = public, pg_temp as $fn$
  select case
    when s ~ '^T[0-9]{1,6}$' then s
    when s ~ '^[0-9]{1,6}$' then 'T' || s
    when s ~ '^\+?66[0-9]{8,9}$' then '0' || regexp_replace(s, '^\+?66', '')
    when s ~ '^0[0-9]{8,9}$' then s
    else null end
  from (select upper(regexp_replace(coalesce(p_text, ''), '[\s\-\.()]', '', 'g')) as s) x
$fn$;

/* One of the crew link's settings (Settings -> Crew link, app_settings), or its default when it is not set, is out of
   range, or the database has no app_settings table. The try limit, how long a phone stays signed in, and what an
   on-call card shows. */
create or replace function public.crew_setting(p_key text, p_default integer, p_min integer, p_max integer)
returns integer language plpgsql stable security definer set search_path = public, pg_temp as $fn$
declare v integer;
begin
  begin
    select case when jsonb_typeof(value) = 'number' and (value #>> '{}') ~ '^[0-9]{1,4}$' then (value #>> '{}')::int end
      into v from app_settings where key = p_key;
  exception when undefined_table then v := null;
  end;
  return case when v between p_min and p_max then v else p_default end;
end $fn$;
revoke all on function public.crew_setting(text, integer, integer, integer) from public, anon;

/* the person a phone key belongs to, if the key is still good */
create or replace function public.crew_phone_owner(p_token text)
returns uuid language sql stable security definer set search_path = public, pg_temp as $fn$
  select p.employee_id
  from crew_phones p
  join employees e on e.id = p.employee_id
  left join crew_board_pins b on b.board_id = p.board_id
  where p.token_hash = public.crew_hash(p_token) and p.cleared_at is null
    and p.last_used_at > now() - make_interval(days => public.crew_setting('crew_session_days', 30, 1, 365))
    and b.epoch = p.epoch
    and (e.active or (e.deactivated_on is not null and public.crew_today() < e.deactivated_on))
$fn$;

/* One card per person on a board's day, from the board as it is now. Not granted to anyone: only
   crew_send and crew_preview below call it. */
create or replace function public.crew_build(p_board uuid, p_date date)
returns table (employee_id uuid, card jsonb)
language sql stable security definer set search_path = public, pg_temp as $fn$
  with roster as (
    select e.* from employees e
    where public.effective_board(e.id, p_date) = p_board
      and (e.added_on is null or e.added_on <= p_date)
      and (e.active or (e.deactivated_on is not null and p_date < e.deactivated_on))
  )
  select r.id,
    case
      when m.id is not null then jsonb_build_object(
        'kind', 'mission', 'date', p_date, 'contract', r.contract,
        'number', case when r.contract = 'oncall' and public.crew_setting('crew_oc_number', 1, 0, 1) = 0 then null else m.number end,
        'host', m.host, 'location', h.location, 'map_url', h.map_url,
        'customer', case when r.contract = 'oncall' and public.crew_setting('crew_oc_customer', 0, 0, 1) = 0 then null else m.customer end,
        'shift', m.shift, 'start', to_char(m.start_time, 'HH24:MI'), 'end', to_char(m.end_time, 'HH24:MI'),
        'ppe', nullif(concat_ws(' + ', nullif(btrim(h.note), ''), nullif(btrim(m.ppe), '')), ''),
        'remark', case when r.contract = 'oncall' and public.crew_setting('crew_oc_remark', 1, 0, 1) = 0 then null else nullif(btrim(m.remark), '') end,
        'engineer', case when en.id is null then null else jsonb_build_object(
          'name', coalesce(nullif(btrim(pr.display_name), ''), en.name),
          'phone', coalesce(nullif(btrim(pr.phone), ''), nullif(btrim(en.phone), ''))) end,
        'leader', case when le.id is null then null else jsonb_build_object('th', le.name_th, 'en', coalesce(nullif(btrim(le.name_en), ''), le.name_th)) end,
        'crew', case when r.contract = 'oncall' and public.crew_setting('crew_oc_crew', 0, 0, 1) = 0 then null else (
          select coalesce(jsonb_agg(jsonb_build_object('th', o.name_th, 'en', coalesce(nullif(btrim(o.name_en), ''), o.name_th)) order by o.name_th), '[]'::jsonb)
          from assignments oa join employees o on o.id = oa.employee_id
          where oa.mission_id = m.id and oa.plan_date = p_date and o.id <> r.id) end,
        'crew_count', (select count(*) from assignments oa where oa.mission_id = m.id and oa.plan_date = p_date))
      when a.zone is not null then jsonb_build_object('kind', 'leave', 'date', p_date, 'contract', r.contract, 'zone', a.zone)
      else jsonb_build_object('kind', 'none', 'date', p_date, 'contract', r.contract)
    end
  from roster r
  left join assignments a on a.employee_id = r.id and a.plan_date = p_date
  left join missions m on m.id = a.mission_id
  left join hosts h on h.name = m.host
  left join engineers en on en.id = m.engineer_id
  left join profiles pr on pr.id = en.profile_id
  left join employees le on le.id = m.lead_employee_id
$fn$;
revoke all on function public.crew_build(uuid, date) from public, anon, authenticated;

/* what a change is: the fields the crew acts on. A remark or the crew list is not one. */
create or replace function public.crew_major(p_card jsonb)
returns jsonb language sql immutable set search_path = public, pg_temp as $fn$
  select jsonb_build_object('kind', p_card->'kind', 'zone', p_card->'zone', 'number', p_card->'number',
    'host', p_card->'host', 'shift', p_card->'shift', 'start', p_card->'start', 'end', p_card->'end',
    'leader', p_card->'leader', 'ppe', p_card->'ppe')
$fn$;

/* the person's card in the send before, cut down to what "was" shows */
create or replace function public.crew_was(p_card jsonb)
returns jsonb language sql immutable set search_path = public, pg_temp as $fn$
  select case when p_card is null then null else jsonb_build_object('kind', p_card->'kind', 'zone', p_card->'zone',
    'host', p_card->'host', 'number', p_card->'number', 'shift', p_card->'shift', 'start', p_card->'start', 'end', p_card->'end') end
$fn$;

/* how many browsers are set up for a person and still work (the planner's "3 or more phones" check) */
create or replace function public.crew_phone_count(p_employee uuid)
returns integer language sql stable security definer set search_path = public, pg_temp as $fn$
  select count(*)::int from crew_phones p join crew_board_pins b on b.board_id = p.board_id and b.epoch = p.epoch
  where p.employee_id = p_employee and p.cleared_at is null
    and p.last_used_at > now() - make_interval(days => public.crew_setting('crew_session_days', 30, 1, 365))
$fn$;
revoke all on function public.crew_phone_count(uuid) from public, anon;

/* Can this person sign in for this board? '' if so, else why not. */
create or replace function public.crew_cannot(p_employee uuid, p_board uuid)
returns text language sql stable security definer set search_path = public, pg_temp as $fn$
  select case
    when coalesce(btrim(e.trigo_id), '') = '' and coalesce(btrim(e.phone), '') = '' then 'no_id'
    when e.board_id <> p_board and not coalesce((select b.crew_link from boards b where b.id = e.board_id), false) then 'other_board'
    else '' end
  from employees e where e.id = p_employee
$fn$;
revoke all on function public.crew_cannot(uuid, uuid) from public, anon;

-- ===== the crew page: the only three functions the public key may call =====

/* Sign in: an ID (TRIGO ID, or mobile number) and the board's PIN. p_device is a random id the
   browser keeps, for the try limit; p_token is a key the browser already holds, if any. Answers
   {token, name_th, name_en} or {error: nomatch | locked | taken | off, ...}. The answer never says
   whether it was the ID or the PIN that was wrong. */
create or replace function public.crew_sign_in(p_ident text, p_pin text, p_device text default null, p_token text default null)
returns jsonb language plpgsql volatile security definer set search_path = public, pg_temp as $fn$
declare
  v_id text := public.crew_norm_id(p_ident);
  v_dkey text := 'd:' || left(coalesce(nullif(btrim(p_device), ''), 'none'), 80);
  v_ikey text := 'i:' || coalesce(v_id, left(coalesce(p_ident, ''), 40));
  v_emp employees%rowtype;
  v_n int;
  v_pin crew_board_pins%rowtype;
  v_owner uuid;
  v_token text;
  v_until timestamptz;
  v_tries_d int := public.crew_setting('crew_tries_browser', 5, 1, 20);
  v_tries_i int := public.crew_setting('crew_tries_id', 10, 1, 50);
  v_lock interval := make_interval(mins => public.crew_setting('crew_lock_minutes', 15, 1, 240));
begin
  delete from crew_attempts where at < now() - greatest(interval '1 day', v_lock);
  select greatest(
      (select case when count(*) >= v_tries_d then max(at) end from crew_attempts where key = v_dkey and at > now() - v_lock),
      (select case when count(*) >= v_tries_i then max(at) end from crew_attempts where key = v_ikey and at > now() - v_lock))
    + v_lock into v_until;
  if v_until is not null then
    return jsonb_build_object('error', 'locked', 'until', v_until);
  end if;

  if v_id is not null then
    if v_id like 'T%' then
      select * into v_emp from employees e where upper(e.trigo_id) = v_id;
    else
      select count(*) into v_n from employees e where public.crew_norm_id(e.phone) = v_id
        and (e.active or (e.deactivated_on is not null and public.crew_today() < e.deactivated_on));
      if v_n = 1 then
        select * into v_emp from employees e where public.crew_norm_id(e.phone) = v_id
          and (e.active or (e.deactivated_on is not null and public.crew_today() < e.deactivated_on));
      end if;
    end if;
  end if;
  if v_emp.id is not null and not (v_emp.active or (v_emp.deactivated_on is not null and public.crew_today() < v_emp.deactivated_on)) then
    v_emp := null;
  end if;
  if v_emp.id is not null then
    select * into v_pin from crew_board_pins where board_id = v_emp.board_id;
  end if;
  if v_emp.id is null or v_pin.board_id is null or v_pin.pin is distinct from btrim(coalesce(p_pin, '')) then
    insert into crew_attempts (key) values (v_dkey), (v_ikey);
    select v_tries_d - count(*) into v_n from crew_attempts where key = v_dkey and at > now() - v_lock;
    return jsonb_build_object('error', 'nomatch', 'left', greatest(v_n, 0));
  end if;
  if not coalesce((select crew_link from boards where id = v_emp.board_id), false) then
    return jsonb_build_object('error', 'off');
  end if;
  v_owner := public.crew_phone_owner(p_token);
  if v_owner is not null and v_owner <> v_emp.id then
    return (select jsonb_build_object('error', 'taken', 'name_th', o.name_th, 'name_en', coalesce(nullif(btrim(o.name_en), ''), o.name_th),
      'engineer', (select c.card->'engineer' from crew_cards c join crew_sends s on s.id = c.send_id
                   where c.employee_id = o.id and c.card->'engineer' is not null order by s.plan_date desc, s.seq desc limit 1))
      from employees o where o.id = v_owner);
  end if;
  delete from crew_attempts where key = v_dkey;
  -- the key this browser held before (an old PIN, a cleared phone) is done with
  update crew_phones set cleared_at = now() where token_hash = public.crew_hash(p_token) and cleared_at is null;
  v_token := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
  insert into crew_phones (token_hash, employee_id, board_id, epoch) values (public.crew_hash(v_token), v_emp.id, v_emp.board_id, v_pin.epoch);
  return jsonb_build_object('token', v_token, 'name_th', v_emp.name_th, 'name_en', coalesce(nullif(btrim(v_emp.name_en), ''), v_emp.name_th));
end $fn$;

/* The cards for the person a phone key belongs to: the latest send for every day from yesterday on
   (a night shift that started yesterday may still be running). Logs that they opened each one. */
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
  with latest as (
    select distinct on (s.board_id, s.plan_date) s.*
    from crew_sends s
    where s.plan_date >= public.crew_today() - 1
      and exists (select 1 from crew_cards c where c.send_id = s.id and c.employee_id = v_emp)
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
    into v_cards from mine m where m.card is not null or m.withdrawn_at is not null;
  return jsonb_build_object(
    'person', jsonb_build_object('name_th', v_row.name_th, 'name_en', coalesce(nullif(btrim(v_row.name_en), ''), v_row.name_th),
      'trigo_id', v_row.trigo_id, 'contract', v_row.contract),
    'board', (select name from boards where id = public.effective_board(v_emp, public.crew_today() + 1)),
    'today', public.crew_today(),
    'cards', v_cards);
end $fn$;

/* Got it: the person read the change on their card */
create or replace function public.crew_confirm(p_token text, p_send_id uuid)
returns jsonb language plpgsql volatile security definer set search_path = public, pg_temp as $fn$
declare
  v_emp uuid := public.crew_phone_owner(p_token);
begin
  if v_emp is null then return jsonb_build_object('error', 'signedout'); end if;
  if not exists (select 1 from crew_cards where send_id = p_send_id and employee_id = v_emp and change = 'major') then
    return jsonb_build_object('error', 'nothing');
  end if;
  insert into crew_views (employee_id, send_id, kind) values (v_emp, p_send_id, 'confirm') on conflict do nothing;
  return jsonb_build_object('ok', true, 'at', (select at from crew_views where employee_id = v_emp and send_id = p_send_id and kind = 'confirm'));
end $fn$;

-- ===== planners =====

/* The four steps for a board's day, for anyone active: the latest send, and per person on the latest
   send when they first opened the day's plan, their latest change that asks to confirm and whether
   they did, and how many browsers are set up for them. */
create or replace function public.crew_status(p_board uuid, p_date date)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $fn$
declare
  v_last crew_sends%rowtype;
  v_first crew_sends%rowtype;
begin
  if not public.is_active() then return null; end if;
  select * into v_last from crew_sends where board_id = p_board and plan_date = p_date order by seq desc limit 1;
  if v_last.id is null then
    return jsonb_build_object('sent', false, 'pin_set', exists (select 1 from crew_board_pins where board_id = p_board));
  end if;
  select * into v_first from crew_sends where board_id = p_board and plan_date = p_date order by seq limit 1;
  return jsonb_build_object(
    'sent', true, 'pin_set', exists (select 1 from crew_board_pins where board_id = p_board),
    'seq', v_last.seq, 'send_id', v_last.id, 'sent_at', v_last.sent_at, 'sent_by', v_last.sent_by,
    'first_sent_at', v_first.sent_at, 'withdrawn', v_last.withdrawn_at is not null,
    -- every send of the day, oldest first: the Sent tile's timeline
    'sends', (select coalesce(jsonb_agg(jsonb_build_object('seq', s.seq, 'sent_at', s.sent_at, 'sent_by', s.sent_by, 'withdrawn_at', s.withdrawn_at,
                'people', (select count(*) from crew_cards c where c.send_id = s.id),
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

/* What Send to crew would send: the counts, who cannot sign in, and (after a first send) what
   changed since the latest send and who had already opened it. Edit on the Board. */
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
        'total', (select count(*) from now_cards),
        'mission', (select count(*) from now_cards where card->>'kind' = 'mission'),
        'leave', (select count(*) from now_cards where card->>'kind' = 'leave'),
        'none', (select count(*) from now_cards where card->>'kind' = 'none')),
      'cannot', (select coalesce(jsonb_agg(jsonb_build_object('employee_id', n.employee_id, 'why', public.crew_cannot(n.employee_id, p_board))), '[]'::jsonb)
                 from now_cards n where public.crew_cannot(n.employee_id, p_board) <> ''),
      'changes', case when v_last.id is null then '[]'::jsonb else (
        select coalesce(jsonb_agg(jsonb_build_object('employee_id', n.employee_id,
            'change', case when o.card is null or public.crew_major(o.card) <> public.crew_major(n.card) then 'major' else 'minor' end,
            'was', public.crew_was(o.card), 'now', public.crew_was(n.card),
            'opened_at', (select min(v.at) from crew_views v where v.employee_id = n.employee_id and v.send_id = v_last.id and v.kind = 'open'))), '[]'::jsonb)
        from now_cards n left join old o on o.employee_id = n.employee_id
        where o.card is distinct from n.card) end));
end $fn$;

/* Send to crew: a new fixed copy of every person's card for the board's day. Edit on the Board, and
   the board's crew link on with a PIN set. */
create or replace function public.crew_send(p_board uuid, p_date date)
returns jsonb language plpgsql volatile security definer set search_path = public, pg_temp as $fn$
declare
  v_prev crew_sends%rowtype;
  v_id uuid;
  v_seq int;
  v_by text := (select email from profiles where id = auth.uid());
begin
  if not public.can('board', 'edit') then raise exception 'Sending to the crew needs Edit on the Board.' using errcode = '42501'; end if;
  if not coalesce((select crew_link from boards where id = p_board), false) then
    raise exception 'The crew link is off for this board (Settings -> Boards).' using errcode = '22023';
  end if;
  if not exists (select 1 from crew_board_pins where board_id = p_board) then
    raise exception 'Set the board PIN before sending.' using errcode = '22023';
  end if;
  if p_date < public.crew_today() then
    raise exception 'A past day cannot be sent to the crew.' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtext('crew_send:' || p_board::text || p_date::text));
  select * into v_prev from crew_sends where board_id = p_board and plan_date = p_date order by seq desc limit 1;
  v_seq := coalesce(v_prev.seq, 0) + 1;
  insert into crew_sends (board_id, plan_date, seq, sent_by) values (p_board, p_date, v_seq, v_by) returning id into v_id;
  insert into crew_cards (send_id, employee_id, card, change, was)
  select v_id, n.employee_id, n.card,
    case when v_prev.id is null or o.card is not distinct from n.card then null
         when o.card is null or public.crew_major(o.card) <> public.crew_major(n.card) then 'major'
         else 'minor' end,
    case when v_prev.id is not null and o.card is distinct from n.card then public.crew_was(o.card) end
  from public.crew_build(p_board, p_date) n
  left join crew_cards o on o.send_id = v_prev.id and o.employee_id = n.employee_id;
  delete from crew_views where at < now() - interval '90 days';
  return jsonb_build_object('send_id', v_id, 'seq', v_seq,
    'major', (select count(*) from crew_cards where send_id = v_id and change = 'major'),
    'minor', (select count(*) from crew_cards where send_id = v_id and change = 'minor'));
end $fn$;

/* Withdraw: hide the latest send until the next one */
create or replace function public.crew_withdraw(p_board uuid, p_date date)
returns void language plpgsql volatile security definer set search_path = public, pg_temp as $fn$
begin
  if not public.can('board', 'edit') then raise exception 'Withdrawing needs Edit on the Board.' using errcode = '42501'; end if;
  update crew_sends set withdrawn_at = now(), withdrawn_by = (select email from profiles where id = auth.uid())
  where id = (select id from crew_sends where board_id = p_board and plan_date = p_date order by seq desc limit 1)
    and withdrawn_at is null;
end $fn$;

/* the board's PIN, for someone with Edit on the Board (null if none is set) */
create or replace function public.crew_pin(p_board uuid)
returns text language plpgsql stable security definer set search_path = public, pg_temp as $fn$
begin
  if not public.can('board', 'edit') then raise exception 'Showing the PIN needs Edit on the Board.' using errcode = '42501'; end if;
  return (select pin from crew_board_pins where board_id = p_board);
end $fn$;

/* set or change the board's PIN. p_signout: every phone set up on the board must sign in again. */
create or replace function public.crew_set_pin(p_board uuid, p_pin text, p_signout boolean default false)
returns void language plpgsql volatile security definer set search_path = public, pg_temp as $fn$
declare
  v_old text := (select pin from crew_board_pins where board_id = p_board);
begin
  if not public.can('board', 'edit') then raise exception 'Changing the PIN needs Edit on the Board.' using errcode = '42501'; end if;
  if coalesce(p_pin, '') !~ '^[0-9]{4}$' then raise exception 'The PIN is 4 digits.' using errcode = '22023'; end if;
  if p_pin in ('0000', '1234') then raise exception 'That PIN is too easy to guess.' using errcode = '22023'; end if;
  if p_pin = v_old then raise exception 'That is the current PIN.' using errcode = '22023'; end if;
  insert into crew_board_pins (board_id, pin, changed_by) values (p_board, p_pin, (select email from profiles where id = auth.uid()))
  on conflict (board_id) do update set pin = excluded.pin, changed_at = now(), changed_by = excluded.changed_by,
    epoch = crew_board_pins.epoch + case when p_signout then 1 else 0 end;
end $fn$;

/* free a person's phones (a new or shared phone). Edit on the Board or on Manpower. */
create or replace function public.crew_clear_phone(p_employee uuid)
returns integer language plpgsql volatile security definer set search_path = public, pg_temp as $fn$
declare v_n int;
begin
  if not (public.can('board', 'edit') or public.can('emplist', 'edit')) then
    raise exception 'Clearing a phone needs Edit on the Board or on Manpower.' using errcode = '42501';
  end if;
  update crew_phones set cleared_at = now() where employee_id = p_employee and cleared_at is null;
  get diagnostics v_n = row_count;
  return v_n;
end $fn$;

/* the Crew link row of a person's Profile */
create or replace function public.crew_person(p_employee uuid)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $fn$
begin
  if not public.is_active() then return null; end if;
  return jsonb_build_object(
    'phones', public.crew_phone_count(p_employee),
    'first_set_up', (select min(created_at) from crew_phones p where p.employee_id = p_employee and p.cleared_at is null),
    'last_open', (select jsonb_build_object('at', v.at, 'date', s.plan_date) from crew_views v join crew_sends s on s.id = v.send_id
                  where v.employee_id = p_employee and v.kind = 'open' order by v.at desc limit 1),
    'last_confirm', (select v.at from crew_views v where v.employee_id = p_employee and v.kind = 'confirm' order by v.at desc limit 1));
end $fn$;

/* deactivating someone clears their phones */
create or replace function public.crew_clear_on_deactivate()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $fn$
begin
  if old.active and not new.active then
    update crew_phones set cleared_at = now() where employee_id = new.id and cleared_at is null;
  end if;
  return null;
end $fn$;
drop trigger if exists employees_crew_clear on employees;
create trigger employees_crew_clear after update of active on employees
  for each row execute function public.crew_clear_on_deactivate();

-- ===== who may call what =====
revoke all on function public.crew_phone_owner(text) from public, anon, authenticated;
revoke all on function public.crew_sign_in(text, text, text, text) from public;
revoke all on function public.crew_cards_for(text) from public;
revoke all on function public.crew_confirm(text, uuid) from public;
grant execute on function public.crew_sign_in(text, text, text, text) to anon, authenticated;
grant execute on function public.crew_cards_for(text) to anon, authenticated;
grant execute on function public.crew_confirm(text, uuid) to anon, authenticated;
do $$
declare f text;
begin
  foreach f in array array['crew_status(uuid, date)', 'crew_preview(uuid, date)', 'crew_send(uuid, date)', 'crew_withdraw(uuid, date)',
                           'crew_pin(uuid)', 'crew_set_pin(uuid, text, boolean)', 'crew_clear_phone(uuid)', 'crew_person(uuid)'] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;

-- ===== Crew notes (migration-2026-12-14-crew-notes.sql) =====
-- A short note from an engineer to one person, a mission's crew or a wider group, shown on the crew's own phone as soon as it
-- is saved. Kept apart from the private profile notes (employee_notes). Also shipped as migration-2026-12-14-crew-notes.sql
-- for a project that already has data; the two are kept identical. See that file's header for the rules.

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

-- ===== Which optional tables and columns there are (migration-2026-12-03) =====
-- One call answers what the app used to find out with a read per table or column at start-up
-- (FEATURE_NEEDS in cloud.js). Generic: a later migration needs no change here.
create or replace function public.app_schema_has(p_names text[])
returns text[] language sql stable set search_path = public, pg_catalog as $fn$
  select coalesce(array_agg(n order by n), '{}')
    from unnest(p_names) as n
   where case when position('.' in n) > 0
     then exists (select 1 from pg_attribute a
                   where a.attrelid = to_regclass('public.' || quote_ident(split_part(n, '.', 1)))
                     and a.attname = split_part(n, '.', 2) and a.attnum > 0 and not a.attisdropped)
     else to_regclass('public.' || quote_ident(n)) is not null
   end
$fn$;
revoke all on function public.app_schema_has(text[]) from public, anon;
grant execute on function public.app_schema_has(text[]) to authenticated;

-- ===== Split days: a person on two missions in one day (migration-2026-12-13-split-day.sql) =====
-- assignments.part is 'day', 'am' or 'pm'; the key is (employee_id, plan_date, part) and assignments_part_check keeps a
-- whole day apart from a half. deployment_history keeps one row per part. A split day is one crew card of kind 'split'
-- with a morning and an afternoon part. See the migration for the whole story.

-- ===== assignments: a part of the day =====
alter table assignments add column if not exists part text not null default 'day';
alter table assignments add column if not exists start_time time;
alter table assignments add column if not exists end_time time;
alter table assignments drop constraint if exists assignments_part_kind;
alter table assignments add constraint assignments_part_kind check (part in ('day', 'am', 'pm'));
alter table assignments drop constraint if exists assignments_part_hours;
alter table assignments add constraint assignments_part_hours check (
  (part = 'day' and start_time is null and end_time is null) or part <> 'day');
-- the key: one row per person, date and part (it was one row per person and date)
alter table assignments drop constraint if exists assignments_employee_id_plan_date_key;
create unique index if not exists assignments_employee_date_part_key on assignments (employee_id, plan_date, part);

/* A whole day and a half can't be on the same date for one person. Locks the person's rows of the date, so two
   writes at once can't both get past the check. */
create or replace function public.check_assignment_part() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $fn$
begin
  perform 1 from assignments where employee_id = new.employee_id and plan_date = new.plan_date for update;
  if exists (
    select 1 from assignments a
    where a.employee_id = new.employee_id and a.plan_date = new.plan_date and a.id <> new.id
      and ((new.part = 'day') <> (a.part = 'day'))
  ) then
    raise exception 'A whole day and a half day can''t be on the same date for one person (assignments_part_check)'
      using errcode = '23505';
  end if;
  return new;
end $fn$;

drop trigger if exists assignments_part_check on assignments;
create trigger assignments_part_check
  before insert or update of part, employee_id, plan_date on assignments
  for each row execute function public.check_assignment_part();

/* The Leader leaves with their last part on the mission: a person on the morning and the afternoon of one mission who
   leaves one half is still on its crew (migration-2026-11-16 cleared the Leader on any row that left). */
create or replace function public.clear_mission_lead() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $fn$
begin
  if old.mission_id is not null
     and (tg_op = 'DELETE' or new.mission_id is distinct from old.mission_id or new.plan_date is distinct from old.plan_date)
     and not exists (select 1 from assignments a where a.employee_id = old.employee_id and a.plan_date = old.plan_date
                       and a.mission_id = old.mission_id and a.id <> old.id) then
    update missions set lead_employee_id = null
    where id = old.mission_id and lead_employee_id = old.employee_id;
  end if;
  return null;
end $fn$;

-- ===== the Host record: one row per part =====
alter table deployment_history add column if not exists part text not null default 'day';
alter table deployment_history drop constraint if exists deployment_history_part_kind;
alter table deployment_history add constraint deployment_history_part_kind check (part in ('day', 'am', 'pm'));
alter table deployment_history drop constraint if exists deployment_history_employee_id_plan_date_key;
create unique index if not exists deployment_history_employee_date_part_key on deployment_history (employee_id, plan_date, part);

-- ===== the crew card =====
/* The card one assignment row gives a person ('mission', 'leave' or 'none' for no row). For a half, its hours:
   the row's own, else the morning from the mission's start to 12:00 and the afternoon from 13:00 to its end. */
create or replace function public.crew_part_card(p_emp uuid, p_contract text, p_date date, p_assign uuid)
returns jsonb
language sql stable security definer set search_path = public, pg_temp as $fn$
  select coalesce((
    select case
      when m.id is not null then jsonb_build_object(
        'kind', 'mission', 'date', p_date, 'contract', p_contract,
        'number', case when p_contract = 'oncall' and public.crew_setting('crew_oc_number', 1, 0, 1) = 0 then null else m.number end,
        'host', m.host, 'location', h.location, 'map_url', h.map_url,
        'customer', case when p_contract = 'oncall' and public.crew_setting('crew_oc_customer', 0, 0, 1) = 0 then null else m.customer end,
        'shift', m.shift,
        'start', to_char(coalesce(a.start_time, case when a.part = 'pm' then greatest(m.start_time, time '13:00') else m.start_time end), 'HH24:MI'),
        'end', to_char(coalesce(a.end_time, case when a.part = 'am' then least(m.end_time, time '12:00') else m.end_time end), 'HH24:MI'),
        'ppe', nullif(concat_ws(' + ', nullif(btrim(h.note), ''), nullif(btrim(m.ppe), '')), ''),
        'remark', case when p_contract = 'oncall' and public.crew_setting('crew_oc_remark', 1, 0, 1) = 0 then null else nullif(btrim(m.remark), '') end,
        'engineer', case when en.id is null then null else jsonb_build_object(
          'name', coalesce(nullif(btrim(pr.display_name), ''), en.name),
          'phone', coalesce(nullif(btrim(pr.phone), ''), nullif(btrim(en.phone), ''))) end,
        'leader', case when le.id is null then null else jsonb_build_object('th', le.name_th, 'en', coalesce(nullif(btrim(le.name_en), ''), le.name_th)) end,
        'crew', case when p_contract = 'oncall' and public.crew_setting('crew_oc_crew', 0, 0, 1) = 0 then null else (
          select coalesce(jsonb_agg(jsonb_build_object('th', o.name_th, 'en', coalesce(nullif(btrim(o.name_en), ''), o.name_th)) order by o.name_th), '[]'::jsonb)
          from (select distinct oa.employee_id from assignments oa where oa.mission_id = m.id and oa.plan_date = p_date and oa.employee_id <> p_emp) x
          join employees o on o.id = x.employee_id) end,
        'crew_count', (select count(distinct oa.employee_id) from assignments oa where oa.mission_id = m.id and oa.plan_date = p_date))
      when a.zone is not null then jsonb_build_object('kind', 'leave', 'date', p_date, 'contract', p_contract, 'zone', a.zone)
    end
    from assignments a
    left join missions m on m.id = a.mission_id
    left join hosts h on h.name = m.host
    left join engineers en on en.id = m.engineer_id
    left join profiles pr on pr.id = en.profile_id
    left join employees le on le.id = m.lead_employee_id
    where a.id = p_assign
  ), jsonb_build_object('kind', 'none', 'date', p_date, 'contract', p_contract))
$fn$;
revoke all on function public.crew_part_card(uuid, text, date, uuid) from public, anon, authenticated;

/* One card per person on a board's day, from the board as it is now. Not granted to anyone: only
   crew_send and crew_preview call it. A person with a morning or an afternoon row gets one card of kind
   'split' whose parts are the morning's and the afternoon's cards. */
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
  )
  select x.emp,
    case
      when x.am_id is null and x.pm_id is null then public.crew_part_card(x.emp, x.contract, p_date, x.day_id)
      else jsonb_build_object('kind', 'split', 'date', p_date, 'contract', x.contract, 'parts', jsonb_build_array(
        public.crew_part_card(x.emp, x.contract, p_date, x.am_id) || jsonb_build_object('part', 'am'),
        public.crew_part_card(x.emp, x.contract, p_date, x.pm_id) || jsonb_build_object('part', 'pm')))
    end
  from rows x
$fn$;
revoke all on function public.crew_build(uuid, date) from public, anon, authenticated;

/* what a change is: the fields the crew acts on, in each part of a split day. A remark or the crew list is not one. */
create or replace function public.crew_major(p_card jsonb)
returns jsonb language sql immutable set search_path = public, pg_temp as $fn$
  select case when p_card->>'kind' = 'split' then jsonb_build_object('kind', 'split', 'parts',
      (select jsonb_agg(public.crew_major(p) order by i) from jsonb_array_elements(p_card->'parts') with ordinality as t(p, i)))
    else jsonb_build_object('kind', p_card->'kind', 'zone', p_card->'zone', 'number', p_card->'number',
      'host', p_card->'host', 'shift', p_card->'shift', 'start', p_card->'start', 'end', p_card->'end',
      'leader', p_card->'leader', 'ppe', p_card->'ppe') end
$fn$;

/* the person's card in the send before, cut down to what "was" shows (each part of a split day) */
create or replace function public.crew_was(p_card jsonb)
returns jsonb language sql immutable set search_path = public, pg_temp as $fn$
  select case when p_card is null then null
    when p_card->>'kind' = 'split' then jsonb_build_object('kind', 'split', 'parts',
      (select jsonb_agg(public.crew_was(p) || jsonb_build_object('part', p->'part') order by i) from jsonb_array_elements(p_card->'parts') with ordinality as t(p, i)))
    else jsonb_build_object('kind', p_card->'kind', 'zone', p_card->'zone',
      'host', p_card->'host', 'number', p_card->'number', 'shift', p_card->'shift', 'start', p_card->'start', 'end', p_card->'end') end
$fn$;

/* The Send dialog's counts: a split day counts as on a mission. Otherwise as in migration-2026-12-02b. */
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
        'total', (select count(*) from now_cards),
        'mission', (select count(*) from now_cards where card->>'kind' in ('mission', 'split')),
        'leave', (select count(*) from now_cards where card->>'kind' = 'leave'),
        'none', (select count(*) from now_cards where card->>'kind' = 'none')),
      'cannot', (select coalesce(jsonb_agg(jsonb_build_object('employee_id', n.employee_id, 'why', public.crew_cannot(n.employee_id, p_board))), '[]'::jsonb)
                 from now_cards n where public.crew_cannot(n.employee_id, p_board) <> ''),
      'changes', case when v_last.id is null then '[]'::jsonb else (
        select coalesce(jsonb_agg(jsonb_build_object('employee_id', n.employee_id,
            'change', case when o.card is null or public.crew_major(o.card) <> public.crew_major(n.card) then 'major' else 'minor' end,
            'was', public.crew_was(o.card), 'now', public.crew_was(n.card),
            'opened_at', (select min(v.at) from crew_views v where v.employee_id = n.employee_id and v.send_id = v_last.id and v.kind = 'open'))), '[]'::jsonb)
        from now_cards n left join old o on o.employee_id = n.employee_id
        where o.card is distinct from n.card) end));
end $fn$;

-- ===== Saved Missions views (migration-2026-12-16-mission-views.sql) =====
-- A person's saved views of the Missions tab: a name and what the view shows (columns in order, filters, Open / Closed / All, group,
-- sort), and which one opens first. Each person reads and changes only their own rows; sharing a view with others is a later step.
-- A view holds column keys and filter choices, never mission values, so it cannot show anyone more than their own role may read.

create table if not exists mission_views (
  id          uuid primary key default gen_random_uuid(),
  owner_id    uuid not null default auth.uid(),
  name        text not null check (length(btrim(name)) between 1 and 60),
  definition  jsonb not null default '{}'::jsonb check (jsonb_typeof(definition) = 'object' and pg_column_size(definition) < 20000),
  is_default  boolean not null default false,
  sort_order  int not null default 0,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz
);
create index if not exists mission_views_owner on mission_views (owner_id);
create unique index if not exists mission_views_owner_name on mission_views (owner_id, lower(btrim(name)));
create unique index if not exists mission_views_one_default on mission_views (owner_id) where is_default;

alter table mission_views enable row level security;
drop policy if exists "mission_views read" on mission_views;
create policy "mission_views read" on mission_views for select
  using (owner_id = (select auth.uid()) and (select public.can('missions', 'view')));
drop policy if exists "mission_views insert" on mission_views;
create policy "mission_views insert" on mission_views for insert
  with check (owner_id = (select auth.uid()) and (select public.can('missions', 'view')));
drop policy if exists "mission_views update" on mission_views;
create policy "mission_views update" on mission_views for update
  using (owner_id = (select auth.uid()) and (select public.can('missions', 'view')))
  with check (owner_id = (select auth.uid()) and (select public.can('missions', 'view')));
drop policy if exists "mission_views delete" on mission_views;
create policy "mission_views delete" on mission_views for delete
  using (owner_id = (select auth.uid()));

-- the name is trimmed, the time of a change is kept, and the one default moves: making a view the default clears the person's other one
create or replace function public.mission_views_before_write()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $fn$
begin
  new.name := btrim(coalesce(new.name, ''));
  if tg_op = 'UPDATE' then new.updated_at := now(); new.owner_id := old.owner_id; end if;
  if new.is_default then
    update mission_views set is_default = false where owner_id = new.owner_id and id is distinct from new.id and is_default;
  end if;
  return new;
end;
$fn$;
drop trigger if exists mission_views_before_write on mission_views;
create trigger mission_views_before_write before insert or update on mission_views for each row execute function public.mission_views_before_write();

do $m$
begin
  alter publication supabase_realtime add table mission_views;
exception when duplicate_object then null;
end
$m$;

-- ===== Shared Missions views (migration-2026-12-17-shared-mission-views.sql) =====
-- A view can be shared: everybody who can open the Missions tab sees it as a button and can use it or save their own copy. Only a role
-- with the right "Share mission views" (Admin, Manager and Site Admin to begin with) shares a view, and changes or deletes a shared one.
-- A shared view holds column keys and choices, never mission values; a column a person's role may not read is not drawn for them.
-- A person's default ("Open this view first") stays with their own views: a shared view is never a default.

-- the right (the Settings -> Users & roles grid)
insert into role_permissions (role_key, area, level)
select v.role_key, v.area, v.level from (values
  ('admin','missionviewshare','edit'), ('manager','missionviewshare','edit'), ('siteadmin','missionviewshare','edit'),
  ('engineer','missionviewshare','none'), ('viewer','missionviewshare','none')
) as v(role_key, area, level)
where exists (select 1 from roles r where r.key = v.role_key)
  and not exists (select 1 from role_permissions rp where rp.role_key = v.role_key and rp.area = v.area);

alter table mission_views add column if not exists visibility text not null default 'private';
alter table mission_views drop constraint if exists mission_views_visibility_check;
alter table mission_views add constraint mission_views_visibility_check check (visibility in ('private', 'shared'));
-- a starter view belongs to nobody; a private view always has its owner
alter table mission_views alter column owner_id drop not null;
alter table mission_views drop constraint if exists mission_views_private_owner_check;
alter table mission_views add constraint mission_views_private_owner_check check (visibility = 'shared' or owner_id is not null);
create unique index if not exists mission_views_shared_name on mission_views (lower(btrim(name))) where visibility = 'shared';

drop policy if exists "mission_views read" on mission_views;
create policy "mission_views read" on mission_views for select
  using ((select public.can('missions', 'view')) and (visibility = 'shared' or owner_id = (select auth.uid())));
drop policy if exists "mission_views insert" on mission_views;
create policy "mission_views insert" on mission_views for insert
  with check ((select public.can('missions', 'view')) and (
    (visibility = 'private' and owner_id = (select auth.uid()))
    or (visibility = 'shared' and (select public.can('missionviewshare', 'edit')))));
drop policy if exists "mission_views update" on mission_views;
create policy "mission_views update" on mission_views for update
  using ((select public.can('missions', 'view')) and (
    (visibility = 'private' and owner_id = (select auth.uid()))
    or (visibility = 'shared' and (select public.can('missionviewshare', 'edit')))))
  with check ((select public.can('missions', 'view')) and (
    (visibility = 'private' and owner_id = (select auth.uid()))
    or (visibility = 'shared' and (select public.can('missionviewshare', 'edit')))));
drop policy if exists "mission_views delete" on mission_views;
create policy "mission_views delete" on mission_views for delete
  using ((visibility = 'private' and owner_id = (select auth.uid()))
    or (visibility = 'shared' and (select public.can('missionviewshare', 'edit'))));

-- the trigger: the name is trimmed, the time of a change is kept, the owner stays (a starter view's owner is the person who stops
-- sharing it), a shared view is never a default, and a person's one default moves
create or replace function public.mission_views_before_write()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $fn$
begin
  new.name := btrim(coalesce(new.name, ''));
  if tg_op = 'UPDATE' then
    new.updated_at := now();
    if old.owner_id is not null then new.owner_id := old.owner_id;
    elsif new.visibility = 'private' then new.owner_id := auth.uid();
    else new.owner_id := null; end if;
  end if;
  if new.visibility = 'shared' then new.is_default := false; end if;
  if new.is_default then
    update mission_views set is_default = false where owner_id = new.owner_id and id is distinct from new.id and is_default;
  end if;
  return new;
end;
$fn$;

-- the starter views: for the site admins' usual jobs. Shared, owned by nobody; edit or delete them like any shared view.
-- (Re-running adds back only a starter view that no longer exists by that name.)
insert into mission_views (owner_id, visibility, name, definition, sort_order)
select null, 'shared', v.name, v.def::jsonb, v.ord from (values
  ('Invoicing',
   '{"v":1,"cols":["site","customer","customerCode","host","dataEntry","moStatus","financeDocs","invoicingType","invoiceTiming","rateProfile","customerRates","pieceRates","managementFee","transport"],"status":"open","group":"site","sort":{"key":"number","dir":1},"filters":{},"boardId":""}', 1),
  ('Job details',
   '{"v":1,"cols":["site","customer","host","system","subSystem","missionType","operation","breakpoint","agreedPace","wishedPace","wiStatus","prescriber","description","parts"],"status":"open","group":"site","sort":{"key":"number","dir":1},"filters":{},"boardId":""}', 2),
  ('Crew & board',
   '{"v":1,"cols":["boardarea","host","shift","onboard","crew","startTime","engineer","note"],"status":"open","group":"board","sort":{"key":"number","dir":1},"filters":{},"boardId":""}', 3)
) as v(name, def, ord)
where not exists (select 1 from mission_views m where m.visibility = 'shared' and lower(btrim(m.name)) = lower(v.name));

-- ===== The crew link on a holiday (migration-2026-12-18-crew-holiday.sql) =====
-- A non-working day with missions can be sent to the crew. On such a day a person with nothing on the plan gets a
-- card of kind 'off' (day off) instead of 'none' (Standby); the crew page shows it only when it is a change.
-- crew_preview counts them apart (counts.off), and crew_status's Sent timeline leaves them out.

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

-- ===== Crew link check-up (migration-2026-12-19-crew-check-up.sql) =====
-- crew_cards_for takes each board's latest send of a day, so someone moved or lent away stops seeing the old card,
-- and answers next_day and reminder for the "not sent yet" banner; crew_preview lists who left the board's day;
-- a note to Standby reaches nobody on a non-working day.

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

-- ===== Engineers choose their own colour (migration-2026-12-20-my-engineer-colour.sql) =====
-- Settings -> My account: an engineer sets the colour of their own record, and only theirs.

create or replace function public.set_my_engineer_color(p_color text)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $fn$
declare
  v_id    uuid;
  v_name  text;
  v_color text := lower(btrim(coalesce(p_color, '')));
begin
  if auth.uid() is null or not (select public.is_active()) then
    raise exception 'Only an active account can choose a colour.' using errcode = 'insufficient_privilege';
  end if;
  if v_color !~ '^#[0-9a-f]{6}$' then
    raise exception 'That is not a colour (use one like #2a78d6).' using errcode = 'check_violation';
  end if;

  select e.id into v_id from engineers e where e.profile_id = auth.uid();
  if v_id is null then
    select coalesce(nullif(btrim(p.display_name), ''), public.derive_display_name(p.full_name, p.email))
      into v_name
      from profiles p
     where p.id = auth.uid() and p.status = 'active' and p.role_key = 'engineer';
    if v_name is null then
      raise exception 'You are not on the Engineers list. An admin can add you under Settings -> Engineers.' using errcode = 'insufficient_privilege';
    end if;
    insert into engineers (name, phone, color, profile_id)
    values (v_name, '', v_color, auth.uid())
    returning id into v_id;
    return v_id;
  end if;

  update engineers set color = v_color where id = v_id;
  return v_id;
end;
$fn$;
revoke all on function public.set_my_engineer_color(text) from public, anon;
grant execute on function public.set_my_engineer_color(text) to authenticated;

-- ===== Fields required within N days (migration-2026-12-21-required-later.sql) =====
-- A required field is asked When opening (stage 'open') or within N days of the mission's first day ('later'); N is the
-- app_settings key required_later_days. The check is worked out in the app.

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

-- ===== Bootstrap: make yourself the first admin =====
-- A fresh project has no accounts yet, so this cannot be seeded. After running
-- this file:
--   1. create your own account — Authentication → Users → Add user, or sign up
--      through the app's "Request access" form with your @trigo-group.com address;
--   2. run the two lines below with your address filled in.
-- Without an admin nobody can open Settings → Users, and no pending request can
-- ever be approved.
--
--   update profiles
--      set role_key = 'admin', status = 'active', approved_at = now()
--    where email = lower('YOUR-EMAIL@trigo-group.com');
--
-- Check it worked:
--   select email, role_key, status from profiles;
