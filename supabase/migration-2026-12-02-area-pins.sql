-- Migration 2026-12-02: service_areas.map_url / lat / lng / pin_source — each service area's home base on the map
-- Run once in the Supabase SQL Editor (safe to re-run). The app works before it is run: Settings → Service
-- areas shows the Location column with a note that it needs this update, and the Manpower map layer says no
-- area has a location yet, so the order of this and the deploy does not matter.
--
--   adds four optional columns to service_areas, the same as hosts have (migration-2026-12-01-host-pins.sql):
--     map_url      the Google Maps link a planner pasted for the area's base
--     lat, lng     the pin, in decimal degrees (WGS84). Both or neither: half a pin is refused.
--     pin_source   'link' (read from map_url), 'placed' (put on the map by hand) or 'hosts' (the middle of the
--                  area's hosts, "Use the middle of its hosts"). NULL when there is no pin.
--   Rights and live updates are the ones service_areas already has (Settings edits it).
--
-- To undo:
--   alter table service_areas drop constraint if exists service_areas_pin_pair, drop constraint if exists service_areas_pin_range,
--     drop constraint if exists service_areas_pin_source_check;
--   alter table service_areas drop column if exists map_url, drop column if exists lat, drop column if exists lng, drop column if exists pin_source;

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

-- what is there now, for the person running it
select count(*) filter (where lat is not null) as areas_on_the_map, count(*) filter (where lat is null) as areas_without_a_location
from service_areas;
