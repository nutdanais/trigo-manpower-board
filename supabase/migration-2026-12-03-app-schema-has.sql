-- Migration 2026-12-03: app_schema_has(names) — which optional tables and columns this database has, in one call
-- Run once in the Supabase SQL Editor (safe to re-run). Nothing changes for anyone: it only makes the app start faster.
-- The app works before it is run, so the order of this and the deploy does not matter.
--
--   Every optional feature of the app (forward planning, loans, the Missions tab, the crew link, ...) switches itself
--   off on a database that has not run its migration. To find out which ones are there, the app used to read each
--   table or column it needs, about fifteen reads one after another while the loading screen waited. This function
--   answers all of them in one round trip.
--
--   app_schema_has(p_names text[]) returns the names given that exist in the public schema: a table as 'missions',
--   a column as 'missions.highlight'. It is generic: a later migration that adds a feature needs no change here, the
--   app only adds the new name to its list (FEATURE_NEEDS in cloud.js).
--   It reads only the catalogue (no rows of any table) and says only whether a name the caller already knows exists.
--   Signed-in accounts may call it; the public key may not.
--   Without it the app reads each table and column instead, all at once.
--
-- To undo:
--   drop function if exists public.app_schema_has(text[]);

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
