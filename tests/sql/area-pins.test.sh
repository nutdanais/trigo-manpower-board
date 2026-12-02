#!/usr/bin/env bash
# migration-2026-12-02-area-pins.sql against a throwaway database with service_areas as it is before the
# migration: it adds map_url / lat / lng / pin_source, keeps the rows, refuses half a pin, a pin out of range,
# an unknown source and a source without a pin, accepts 'link', 'placed' and 'hosts', is safe to re-run, and the
# undo in the header works. Also checks schema.sql carries the same columns and rules.
# Needs a local Postgres (PGHOST/PGPORT/PGUSER as for the other scripts).
set -euo pipefail
cd "$(dirname "$0")/../.."
DB=area_pins_test
MIG=supabase/migration-2026-12-02-area-pins.sql
P="psql -v ON_ERROR_STOP=1 -q -X -At"
fail() { echo "FAIL: $*"; exit 1; }
ok() { echo "ok - $*"; }
$P -d postgres -c "drop database if exists $DB" -c "create database $DB" >/dev/null
$P -d $DB -c "create table service_areas (id uuid primary key default gen_random_uuid(), name text not null, color text not null default '#9ca3af')" >/dev/null
$P -d $DB -c "insert into service_areas (name, color) values ('LCB', '#f4a3c0'), ('AMATA', '#7fb8ec')" >/dev/null

OUT=$($P -d $DB -f $MIG)
[ "$OUT" = "0|2" ] || fail "the summary line should read 0 on the map, 2 without a location (got $OUT)"
[ "$($P -d $DB -c "select count(*) from service_areas")" = 2 ] || fail "the rows should stay"
ok "adds the columns and keeps the areas"

$P -d $DB -c "update service_areas set map_url = 'https://maps.app.goo.gl/x', lat = 13.08, lng = 100.92, pin_source = 'link' where name = 'LCB'" >/dev/null
$P -d $DB -c "update service_areas set lat = 13.43, lng = 101.03, pin_source = 'hosts' where name = 'AMATA'" >/dev/null
$P -d $DB -c "update service_areas set pin_source = 'placed' where name = 'AMATA'" >/dev/null
ok "accepts a pin from a link, from the middle of the hosts and placed by hand"

$P -d $DB -f $MIG >/dev/null
[ "$($P -d $DB -c "select lat || ',' || lng || ',' || pin_source from service_areas where name = 'LCB'")" = "13.08,100.92,link" ] || fail "a re-run should keep the pin"
ok "safe to re-run: a pin already set is kept"

$P -d $DB -c "insert into service_areas (name) values ('NPT')" >/dev/null
if $P -d $DB -c "update service_areas set lat = 13.1 where name = 'NPT'" >/dev/null 2>&1; then fail "half a pin should be refused"; fi
if $P -d $DB -c "update service_areas set lat = 95, lng = 100 where name = 'NPT'" >/dev/null 2>&1; then fail "latitude 95 should be refused"; fi
if $P -d $DB -c "update service_areas set lat = 13, lng = 181 where name = 'NPT'" >/dev/null 2>&1; then fail "longitude 181 should be refused"; fi
if $P -d $DB -c "update service_areas set pin_source = 'link' where name = 'NPT'" >/dev/null 2>&1; then fail "a source without a pin should be refused"; fi
if $P -d $DB -c "update service_areas set lat = 13, lng = 100, pin_source = 'guess' where name = 'NPT'" >/dev/null 2>&1; then fail "an unknown source should be refused"; fi
$P -d $DB -c "update service_areas set lat = null, lng = null, pin_source = null, map_url = null where name = 'LCB'" >/dev/null
ok "refuses half a pin, out of range, an unknown source and a source without a pin; clearing is allowed"

$P -d $DB -c "update service_areas set ring_inner_km = 10, ring_outer_km = 25 where name = 'NPT'" >/dev/null
$P -d $DB -c "update service_areas set ring_inner_km = null, ring_outer_km = null where name = 'NPT'" >/dev/null
if $P -d $DB -c "update service_areas set ring_inner_km = 30, ring_outer_km = 20 where name = 'NPT'" >/dev/null 2>&1; then fail "an inner ring outside the outer one should be refused"; fi
if $P -d $DB -c "update service_areas set ring_inner_km = 0 where name = 'NPT'" >/dev/null 2>&1; then fail "a 0 km ring should be refused"; fi
if $P -d $DB -c "update service_areas set ring_outer_km = 400 where name = 'NPT'" >/dev/null 2>&1; then fail "a 400 km ring should be refused"; fi
ok "reach rings: inner below outer, 1 to 300 km, empty for the default"

sed -n '/^-- To undo:/,/^$/p' $MIG | sed 's/^--   //; s/^-- *//' | grep -v '^To undo:' > /tmp/area_pins_undo.sql
$P -d $DB -f /tmp/area_pins_undo.sql >/dev/null
[ "$($P -d $DB -c "select count(*) from information_schema.columns where table_name = 'service_areas' and column_name in ('map_url', 'lat', 'lng', 'pin_source', 'ring_inner_km', 'ring_outer_km')")" = 0 ] || fail "undo"
ok "the undo in the header removes the columns"

$P -d postgres -c "drop database $DB" -c "create database $DB" >/dev/null
$P -d $DB -f tests/sql/supabase-shim.sql >/dev/null 2>&1
PGOPTIONS='-c client_min_messages=warning' $P -d $DB -f supabase/schema.sql >/dev/null
$P -d $DB -c "insert into service_areas (name, lat, lng, pin_source) values ('A', 13.08, 100.91, 'hosts')" >/dev/null
if $P -d $DB -c "insert into service_areas (name, lat) values ('B', 13.08)" >/dev/null 2>&1; then fail "schema.sql should refuse half a pin"; fi
if $P -d $DB -c "insert into service_areas (name, ring_inner_km, ring_outer_km) values ('C', 30, 20)" >/dev/null 2>&1; then fail "schema.sql should refuse an inner ring outside the outer"; fi
ok "schema.sql carries the columns and the same rules"
$P -d postgres -c "drop database $DB" >/dev/null
