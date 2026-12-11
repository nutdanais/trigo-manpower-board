-- One-off 2026-12-11, PREVIEW (reads only, changes nothing) of one-off-2026-12-11-fix-bangna-remove-esir.sql.
-- Run it in the Supabase SQL Editor first. Every row's "check" must say OK before the fix script is run.
--
-- The plan (the same list as in the fix script):
--   BANGNA.26.0030  merge into BANGN.26.0030   same job (Surtec Ayutthaya -> Surtec), typed with the extra A on some days
--   BANGNA.26.0035  merge into BANGN.26.0035   same job (Surtec Ayutthaya -> Surtec)
--   BANGNA.26.0108  merge into BANGN.26.0108   same job (NST นิวสมไทย -> NST)
--   BANGNA.26.0146  becomes BANGN.26.0146      no BANGN mission has that number
--   BANGNA.26.XXXX  becomes a temporary number BANGN.26.TMPnnn (the next free one): BANGN.26.XXXX is another job
--                   (Thai Auto Tools and Die -> HTAS), and XXXX is not a number the app can store under BANGN
--   ESIR.26.00XX    deleted: the Missions list row, all its board days and forecast days (its notes, rates and suffixes too).
--                   Refused if anybody was ever on its crew.
--   Then site BANGNA is removed from Settings -> Sites. ESIR was never in the Sites list (00XX is not a number), so there is
--   no site row to remove; saved Missions views that filter on ESIR or BANGNA are tidied.
--
-- Columns: what each mission is now, how many board days / crew placements / people / forecast days / Host Record rows it has,
-- what the target number is now (for a merge), and the check.

with plan(ord, old_number, new_number, action) as (values
  (1, 'BANGNA.26.0030', 'BANGN.26.0030', 'merge'),
  (2, 'BANGNA.26.0035', 'BANGN.26.0035', 'merge'),
  (3, 'BANGNA.26.0108', 'BANGN.26.0108', 'merge'),
  (4, 'BANGNA.26.0146', 'BANGN.26.0146', 'rename'),
  (5, 'BANGNA.26.XXXX', 'temporary',     'rename'),
  (6, 'ESIR.26.00XX',   null,            'delete')
),
facts as (
  select p.*,
    (select string_agg(coalesce(b.name, '?') || ' · ' || r.shift || ' · ' || r.status || ' · ' || coalesce(r.host, '') || ' -> ' || coalesce(r.customer, '')
                       || ' · ' || coalesce(r.opened_on::text, '?') || ' to ' || coalesce(r.closed_on::text, 'open'), ' | ')
       from mission_register r left join boards b on b.id = r.board_id where r.number = p.old_number) as mission_now,
    (select count(*) from missions m where m.number = p.old_number) as board_days,
    (select count(*) from assignments a join missions m on m.id = a.mission_id where m.number = p.old_number) as crew_placements,
    (select count(distinct a.employee_id) from assignments a join missions m on m.id = a.mission_id where m.number = p.old_number) as people,
    (select count(*) from forecast_missions f where f.number = p.old_number) as forecast_days,
    (select count(*) from deployment_history d where d.mission_number = p.old_number) as host_record_rows,
    (select count(*) from mission_notes n join mission_register r on r.id = n.register_id where r.number = p.old_number) as mission_notes,
    (select string_agg(coalesce(b.name, '?') || ' · ' || r.shift || ' · ' || r.status || ' · ' || coalesce(r.host, '') || ' -> ' || coalesce(r.customer, '')
                       || ' · ' || coalesce(r.opened_on::text, '?') || ' to ' || coalesce(r.closed_on::text, 'open'), ' | ')
       from mission_register r left join boards b on b.id = r.board_id where r.number = p.new_number) as target_now,
    (exists (select 1 from mission_register r where r.number = p.new_number) or exists (select 1 from missions m where m.number = p.new_number)) as target_used,
    (exists (select 1 from mission_register r where r.number = p.old_number) or exists (select 1 from missions m where m.number = p.old_number)
       or exists (select 1 from forecast_missions f where f.number = p.old_number)) as old_exists
  from plan p
)
select * from (
select ord, old_number,
       case action when 'delete' then 'DELETE' when 'merge' then 'merge into ' || new_number
            else 'becomes ' || case when new_number = 'temporary' then 'BANGN.26.TMPnnn (next free)' else new_number end end as action,
       mission_now, board_days, crew_placements, people, forecast_days, host_record_rows, mission_notes, target_now,
       case
         when not old_exists then 'nothing to do (already done)'
         when action = 'merge' and not target_used then 'STOP: ' || new_number || ' is not there to merge into'
         when action = 'rename' and new_number <> 'temporary' and target_used then 'STOP: ' || new_number || ' is already used'
         when action = 'delete' and (crew_placements > 0 or host_record_rows > 0) then 'STOP: people worked on it'
         else 'OK'
       end as "check"
  from facts
union all
select 7, '— others —', null,
       'Other numbers starting BANGNA. (not in the plan, the fix stops if any): '
         || coalesce((select string_agg(distinct number, ', ') from (select number from mission_register union select number from missions union select number from forecast_missions) t
                       where number like 'BANGNA.%' and number not in (select old_number from plan)), 'none')
         || ' · BANGN in Sites: ' || case when exists (select 1 from sites where code = 'BANGN') then 'yes' else 'NO (the fix stops)' end
         || ' · saved Missions views filtering on BANGNA or ESIR: '
         || (select count(*) from mission_views v where coalesce(v.definition #> '{filters,site}', '[]'::jsonb) ?| array['BANGNA', 'ESIR']),
       null, null, null, null, null, null, null, null
) x order by ord;
