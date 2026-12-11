-- One-off 2026-12-11: the site code BANGNA was a typo for BANGN, and ESIR.26.00XX is a mission to remove.
-- Run in the Supabase SQL Editor AFTER one-off-2026-12-11-fix-bangna-remove-esir-preview.sql shows OK on every row.
--
-- All or nothing: it runs as one block, so if any step is refused, NOTHING is changed and the message says why.
--
--   BANGNA.26.0030, .0035, .0108  merged into BANGN.26.0030, .0035, .0108 with the app's own merge (merge_mission_number, as
--                                 Fix number does it): every day moves under the BANGN number with its crew; a day that has both
--                                 cards at the same host becomes one card with the crew of both; the two Missions list rows
--                                 become one (first and last day of both, open if either is open); notes, rates and the Host
--                                 Record follow.
--   BANGNA.26.0146                renamed to BANGN.26.0146 (replace_mission_number, as Fix number does it).
--   BANGNA.26.XXXX                renamed to the next free temporary number BANGN.26.TMPnnn (BANGN.26.XXXX is a different job).
--                                 To give it its real Etraq number instead, type it in place of 'temporary' below.
--   ESIR.26.00XX                  DELETED: its Missions list row (with its notes, rates and fees), every board day and forecast
--                                 day, its suffixes and any crew note aimed at it. It stops if anybody was ever on its crew or it
--                                 has Host Record rows, so no person's work history is deleted.
--   Then site BANGNA is removed from Settings -> Sites, and saved Missions views that filter on BANGNA get BANGN (ESIR is
--   taken out of them). ESIR has no Sites row (it was never in the list), so there is none to remove.
--
-- The number history records each change; the board shows "New number, was BANGNA..." for two weeks, as after any Fix number.
-- Fix number needs an account that may edit missions. The SQL Editor has no signed-in account, so inside this block it acts as
-- the first active Admin, and "one-off 2026-12-11: BANGNA to BANGN" is written as who made the change.
-- The deletion of ESIR.26.00XX cannot be undone. The merges can't be split back automatically either.

do $$
declare
  c_by constant text := 'one-off 2026-12-11: BANGNA to BANGN';
  v_admin uuid;
  p record;
  v_new text;
  v_tmp int;
  v_left text;
  v_n int;
  v_views int;
  v_log text := '';
begin
  if not exists (select 1 from sites where code = 'BANGN') then
    raise exception 'Site BANGN is not in the Sites list. Nothing was changed.';
  end if;
  select p2.id into v_admin from profiles p2 where p2.role_key = 'admin' and p2.status = 'active' order by p2.requested_at limit 1;
  if v_admin is null then raise exception 'No active Admin account was found. Nothing was changed.'; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'email', c_by, 'role', 'authenticated')::text, true);

  for p in select * from (values
      (1, 'BANGNA.26.0030', 'BANGN.26.0030', 'merge'),
      (2, 'BANGNA.26.0035', 'BANGN.26.0035', 'merge'),
      (3, 'BANGNA.26.0108', 'BANGN.26.0108', 'merge'),
      (4, 'BANGNA.26.0146', 'BANGN.26.0146', 'rename'),
      (5, 'BANGNA.26.XXXX', 'temporary',     'rename'),
      (6, 'ESIR.26.00XX',   null,            'delete')
    ) as t(ord, old_number, new_number, action) order by ord
  loop
    if not exists (select 1 from mission_register where number = p.old_number)
       and not exists (select 1 from missions where number = p.old_number)
       and not exists (select 1 from forecast_missions where number = p.old_number) then
      v_log := v_log || format(E'\n  %s: not found, skipped (already done?)', p.old_number);
      continue;
    end if;

    if p.action = 'delete' then
      if exists (select 1 from assignments a join missions m on m.id = a.mission_id where m.number = p.old_number)
         or exists (select 1 from deployment_history where mission_number = p.old_number) then
        raise exception '% has crew or Host Record rows, so it is not deleted. Nothing was changed.', p.old_number;
      end if;
      select count(*) into v_n from missions where number = p.old_number;
      delete from crew_notes where mission_number = p.old_number;
      delete from mission_suffixes where number = p.old_number;
      delete from forecast_missions where number = p.old_number;      -- their forecast placements go with them
      delete from missions where number = p.old_number;
      delete from mission_register where number = p.old_number;       -- its notes, rates and fees go with it
      v_log := v_log || format(E'\n  %s: deleted (%s board days)', p.old_number, v_n);
      continue;
    end if;

    v_new := p.new_number;
    if v_new = 'temporary' then
      select coalesce(max(substring(x from '\.TMP([0-9]{3})$')::int), 0) + 1 into v_tmp
        from (select number as x from mission_register union all select number from missions
              union all select number from forecast_missions union all select old_number from mission_number_history
              union all select new_number from mission_number_history) t
       where x ~ '^BANGN\.26\.TMP[0-9]{3}$';
      v_new := 'BANGN.26.TMP' || lpad(v_tmp::text, 3, '0');
    end if;

    if p.action = 'merge' then
      if not exists (select 1 from mission_register where number = v_new) then
        raise exception '% is not on the Missions list, so % cannot be merged into it. Nothing was changed.', v_new, p.old_number;
      end if;
      v_n := public.merge_mission_number(p.old_number, v_new);
      v_log := v_log || format(E'\n  %s: merged into %s (%s day(s) had both cards and became one)', p.old_number, v_new, v_n);
    else
      perform public.replace_mission_number(p.old_number, v_new);   -- refuses a number that is already used
      v_log := v_log || format(E'\n  %s: is now %s', p.old_number, v_new);
    end if;
    update crew_notes set mission_number = v_new where mission_number = p.old_number;
    update forecast_merge_decisions set mission_number = v_new where mission_number = p.old_number;
  end loop;

  select string_agg(distinct number, ', ') into v_left
    from (select number from mission_register union select number from missions union select number from forecast_missions) t
   where number like 'BANGNA.%';
  if v_left is not null then
    raise exception 'Numbers starting BANGNA. are still there (%), so the site is not removed. Nothing was changed.', v_left;
  end if;

  -- saved Missions views: BANGNA becomes BANGN, ESIR is taken out
  update mission_views v
     set definition = jsonb_set(v.definition, '{filters,site}',
           (select coalesce(jsonb_agg(distinct case when s = 'BANGNA' then 'BANGN' else s end), '[]'::jsonb)
              from jsonb_array_elements_text(v.definition #> '{filters,site}') s where s <> 'ESIR')),
         updated_at = now()
   where jsonb_typeof(v.definition #> '{filters,site}') = 'array' and (v.definition #> '{filters,site}') ?| array['BANGNA', 'ESIR'];
  get diagnostics v_views = row_count;

  delete from sites where code in ('BANGNA', 'ESIR');
  get diagnostics v_n = row_count;

  perform set_config('request.jwt.claims', '', true);
  raise notice E'Done.%\n  Sites rows removed: %. Saved views tidied: %.', v_log, v_n, v_views;
end
$$;
