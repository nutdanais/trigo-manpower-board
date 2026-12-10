-- Migration 2026-12-13: a mission number's site code may be longer than 5 characters (HEVMITH.26.0001).
-- Run once in the Supabase SQL Editor (safe to re-run), then redeploy the app. Needs migration-2026-11-11-mission-number-rules.sql
-- first (and everything before it). Until it has run the database keeps refusing a number whose site code is not exactly the
-- length in Settings -> Mission numbers.
--
-- Why: new sites have longer codes than the 5-character ones (BANGN, AMATA, LCBTH, ESIE1). The setting was one exact length for
-- everybody, so a 7-character code was refused, and raising the setting to 7 would have refused every 5-character site.
--
--   * The setting 'mission_prefix_length' (Settings -> Mission numbers, 2 to 10, 5 until changed) now means the SHORTEST site code.
--     A site code is that many characters or more, up to 10: capital letters or digits, starting with a letter. With the setting
--     at 5, BANGN.26.0001 and HEVMITH.26.0001 are both accepted, BANG.26.0001 is still refused. Nothing is stored differently and
--     no row changes; the number's year and four digits are as before.
--   * replace_mission_number, renumber_missions and merge_mission_number take the site code from the same rule. Each one is
--     rewritten from its own current definition (only the pattern changes), so whichever of the earlier migrations have run,
--     what they do is kept as it is.
--
-- To undo: run the earlier migration that defines the function again (or replace ',9}' by '}' in v_site in each of the three).

do $m$
declare
  v_name text;
  v_oid regprocedure;
  v_def text;
  v_old constant text := $q$'[A-Z][A-Z0-9]{' || (public.mission_prefix_length() - 1) || '}'$q$;
  v_new constant text := $q$'[A-Z][A-Z0-9]{' || (public.mission_prefix_length() - 1) || ',9}'$q$;
begin
  foreach v_name in array array['public.replace_mission_number(text, text)',
                                'public.renumber_missions(jsonb, date)',
                                'public.merge_mission_number(text, text)'] loop
    v_oid := to_regprocedure(v_name);
    if v_oid is null then continue; end if;          -- a function whose migration has not run yet
    v_def := pg_get_functiondef(v_oid);
    if position(v_old in v_def) = 0 then continue; end if;    -- already changed
    execute replace(v_def, v_old, v_new);
  end loop;
end
$m$;
