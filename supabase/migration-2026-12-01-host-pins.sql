-- Migration 2026-12-01: hosts.lat / hosts.lng / hosts.pin_source — where each host is on the map
-- Run once in the Supabase SQL Editor (safe to re-run). The app works before it is run: the Map
-- shows every host under "Not on map" and the host form cannot save a pin until it has run, so
-- the order of this and the deploy does not matter.
--
--   1. adds three optional columns to hosts:
--        lat, lng     the pin, in decimal degrees (WGS84, what Google Maps and OpenStreetMap use).
--                     Both or neither: a pin with only one of them is refused.
--        pin_source   how the pin was found: 'link' (read from the host's Google Maps link) or
--                     'placed' (a planner put it on the map by hand). NULL when there is no pin.
--   2. reads a pin from every Google Maps link already saved that carries one:
--        .../maps/place/…/data=…!3d13.0851!4d100.9149   the place's own pin (preferred)
--        .../maps/place/…/@13.0849,100.9148,17z          the map's centre
--        ...?q=13.08,100.91  ?query=  ?ll=  ?center=      coordinates written into the address
--        .../maps/place/13.08,100.91                       coordinates as the place itself
--      A host that already has a pin is left as it is. Short links from the phone's Share button
--      (maps.app.goo.gl/…) and search links hold no coordinates in their text: those hosts stay
--      without a pin, and the Map's "Not on map" list reads them (a short link through the
--      resolve-map-link function) or has a planner place the pin.
--
-- To undo:
--   alter table hosts drop constraint if exists hosts_pin_pair, drop constraint if exists hosts_pin_range,
--     drop constraint if exists hosts_pin_source_check;
--   alter table hosts drop column if exists lat, drop column if exists lng, drop column if exists pin_source;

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

/* The same patterns as HostPin.fromLink() in host-pin.js, in the same order, so a pin read here is
   the one the app would read from the same link. %2C is a comma written as an address would.
   regexp_match gives one NULL row (not none) when nothing matches, hence "where m is not null". */
create or replace function pg_temp.pin_from_link(raw text) returns double precision[]
language sql immutable as $fn$
  with v as (select regexp_replace(raw, '%2C', ',', 'gi') as u)
  select coalesce(
    (select array[m[1]::double precision, m[2]::double precision]
       from v, regexp_match(v.u, '!3d(-?[0-9]{1,2}(?:\.[0-9]+)?)!4d(-?[0-9]{1,3}(?:\.[0-9]+)?)') m where m is not null),
    (select array[m[1]::double precision, m[2]::double precision]
       from v, regexp_match(v.u, '@(-?[0-9]{1,2}\.[0-9]+),(-?[0-9]{1,3}\.[0-9]+)') m where m is not null),
    (select array[m[1]::double precision, m[2]::double precision]
       from v, regexp_match(replace(v.u, '+', ''), '[?&](?:q|query|ll|center|destination)=(?:loc:)?(-?[0-9]{1,2}\.[0-9]+),\s*(-?[0-9]{1,3}\.[0-9]+)') m where m is not null),
    (select array[m[1]::double precision, m[2]::double precision]
       from v, regexp_match(replace(v.u, '+', ''), '/maps/(?:place|search)/(-?[0-9]{1,2}\.[0-9]+),\s*(-?[0-9]{1,3}\.[0-9]+)') m where m is not null)
  )
$fn$;

update hosts h
set lat = p[1], lng = p[2], pin_source = 'link', updated_at = now()
from (select id, pg_temp.pin_from_link(map_url) as p from hosts where map_url is not null) x
where h.id = x.id
  and h.lat is null
  and x.p is not null
  and x.p[1] between -90 and 90 and x.p[2] between -180 and 180
  and not (x.p[1] = 0 and x.p[2] = 0);

-- what the pass found, for the person running it
select count(*) filter (where lat is not null) as hosts_on_the_map,
       count(*) filter (where lat is null and map_url is not null) as links_without_a_position,
       count(*) filter (where lat is null and map_url is null) as hosts_without_a_link
from hosts;
