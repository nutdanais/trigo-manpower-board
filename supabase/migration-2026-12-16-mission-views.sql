-- Migration 2026-12-16: saved Missions views (step 2 of the saved quick views). Run once in the Supabase SQL Editor (safe to
-- re-run), then redeploy the app. Needs the Missions tab (migration-2026-11-09) first. Until it has run the app works exactly as
-- before: the Missions tab has no view buttons.
--
--   * mission_views: one row per saved view of one person: its name, what it shows (a JSON object of column keys in order,
--     filters, Open / Closed / All, group and sort) and whether it opens first. Each person reads and changes only their own
--     rows (row level security); a person needs the Missions tab to have any. Saved views never hold mission values.
--   * At most one default view per person: making a view the default clears the other (a trigger).
--
-- To undo (the saved views are lost; nothing else changes):  drop table mission_views;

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

