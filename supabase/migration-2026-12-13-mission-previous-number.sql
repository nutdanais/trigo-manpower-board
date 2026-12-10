-- Migration 2026-12-13: record the number a mission had last year, for the workbook import (Missions -> Import workbook).
-- Run once in the Supabase SQL Editor (safe to re-run), then redeploy the app. Needs the earlier mission migrations (the number
-- history is from 2026-11-09 and the monthly suffix from 2026-12-11). Until it has run the app works exactly as before: the
-- import still reads a workbook but leaves last year's numbers out of what it saves.
--
-- Why: the admins' workbook has a "Mission No. (Last year)" column. The number history is only written by the functions that
-- change a number (renumber_missions and the others), and nobody may insert into it directly, so a mission added from the
-- workbook needs a small function of its own that records "last year's number -> this year's number" and nothing else.
--
--   * record_previous_number(p_new, p_old): the Admin team (the missionadmin right, the one that enters the new-year numbers)
--     records that p_new replaced p_old. Both must be in the form PREFIX.YY.NNNN, p_old from an earlier year. It does not
--     touch the Missions list, the board or the suffixes. A number that already has a history row is left alone (returns false),
--     so running the import twice adds nothing. The row applies from 1 January of the new number's year, like the year-end step.
--
-- To undo: drop function public.record_previous_number(text, text);   (the history rows it wrote stay)

-- ===== Workbook import: 1. Last year's number =====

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
