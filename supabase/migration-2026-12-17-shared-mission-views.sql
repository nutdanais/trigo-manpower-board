-- Migration 2026-12-17: shared Missions views and three starter views (step 3 of the saved quick views). Run once in the Supabase
-- SQL Editor (safe to re-run), then redeploy the app. Needs migration-2026-12-16-mission-views.sql first. Until it has run the
-- views are personal only, exactly as before.
--
--   * mission_views.visibility ('private' or 'shared'): a shared view is read by everybody who can open the Missions tab.
--   * The new right "Share mission views" (area missionviewshare): Admin, Manager and Site Admin share, change and delete shared
--     views to begin with; Engineer and Viewer keep personal views only. Change it per role in Settings -> Users & roles.
--   * Three shared starter views: Invoicing, Job details, Crew & board.
--
-- To undo (shared views are lost, personal ones stay):
--   delete from mission_views where visibility = 'shared';  delete from role_permissions where area = 'missionviewshare';
--   (the column and policies can stay: the app then offers no sharing)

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
