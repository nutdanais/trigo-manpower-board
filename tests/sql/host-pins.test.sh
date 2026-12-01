#!/usr/bin/env bash
# migration-2026-12-01-host-pins.sql against a throwaway database with the hosts table as it is
# before the migration: it adds lat / lng / pin_source, reads a pin from every saved link that
# carries one (the place's own pin before the map centre), leaves short links, searches and hosts
# without a link alone, keeps a pin already set on a re-run, refuses half a pin, a pin out of range
# and a source without a pin, and the undo in the header works. Also checks schema.sql carries the
# same columns and rules. Needs a local Postgres (PGHOST/PGPORT/PGUSER as for the other scripts).
set -euo pipefail
cd "$(dirname "$0")/../.."
DB=host_pins_test
MIG=supabase/migration-2026-12-01-host-pins.sql
P="psql -v ON_ERROR_STOP=1 -q -X -At"
fail() { echo "FAIL: $*"; exit 1; }
ok() { echo "ok - $*"; }
$P -d postgres -c "drop database if exists $DB" -c "create database $DB" >/dev/null
$P -d $DB -c "create table hosts (id uuid primary key default gen_random_uuid(), name text not null unique, location text, map_url text,
  archived boolean not null default false, note text, created_at timestamptz not null default now(), updated_at timestamptz not null default now())" >/dev/null
$P -d $DB -c "insert into hosts (name, map_url) values
  ('place', 'https://www.google.com/maps/place/MKTH/@13.0849,100.9148,17z/data=!3m1!4b1!3d13.0851!4d100.9149'),
  ('centre', 'https://www.google.com/maps/@12.7001,101.1602,15z'),
  ('query', 'https://www.google.com/maps/search/?api=1&query=13.43%2C101.02'),
  ('short', 'https://maps.app.goo.gl/3kQ9xT7abc'),
  ('search', 'https://www.google.com/maps/search/?api=1&query=Sakuda%20Laem%20Chabang'),
  ('aspl', 'https://www.google.com/maps/place/13.4301,101.0202'),
  ('nolink', null)" >/dev/null

OUT=$($P -d $DB -f $MIG)
[ "$OUT" = "4|2|1" ] || fail "the summary line should read 4 on the map, 2 links without a position, 1 without a link (got $OUT)"
pin() { $P -d $DB -c "select coalesce(lat::text, '-') || ',' || coalesce(lng::text, '-') || ',' || coalesce(pin_source, '-') from hosts where name = '$1'"; }
[ "$(pin place)" = "13.0851,100.9149,link" ] || fail "a place link should give the place's own pin, got $(pin place)"
[ "$(pin centre)" = "12.7001,101.1602,link" ] || fail "a link with only the centre should give the centre, got $(pin centre)"
[ "$(pin query)" = "13.43,101.02,link" ] || fail "coordinates as the search should be read, got $(pin query)"
[ "$(pin aspl)" = "13.4301,101.0202,link" ] || fail "coordinates as the place should be read, got $(pin aspl)"
for n in short search nolink; do [ "$(pin $n)" = "-,-,-" ] || fail "$n should stay without a pin, got $(pin $n)"; done
ok "reads the pin from links that carry one; short links, searches and no link stay without"

# the same answers as HostPin.fromLink in host-pin.js
for n in place centre query aspl short search; do
  U=$($P -d $DB -c "select map_url from hosts where name = '$n'")
  JS=$(node -e 'const p = require("./host-pin.js").fromLink(process.argv[1]); console.log(p ? p.lat + "," + p.lng : "-,-")' "$U")
  SQL=$($P -d $DB -c "select coalesce(lat::text, '-') || ',' || coalesce(lng::text, '-') from hosts where name = '$n'")
  [ "$JS" = "$SQL" ] || fail "$n: the app reads $JS, the migration stored $SQL"
done
ok "the migration and host-pin.js read the same pin from each link"

$P -d $DB -c "update hosts set lat = 13.2, lng = 100.95, pin_source = 'placed' where name = 'place'" >/dev/null
$P -d $DB -f $MIG >/dev/null
[ "$(pin place)" = "13.2,100.95,placed" ] || fail "a re-run should keep a pin already set"
ok "safe to re-run: a pin already set is kept"

if $P -d $DB -c "update hosts set lat = 13.1 where name = 'nolink'" >/dev/null 2>&1; then fail "half a pin should be refused"; fi
if $P -d $DB -c "update hosts set lat = 95, lng = 100 where name = 'nolink'" >/dev/null 2>&1; then fail "latitude 95 should be refused"; fi
if $P -d $DB -c "update hosts set lat = 13, lng = 181 where name = 'nolink'" >/dev/null 2>&1; then fail "longitude 181 should be refused"; fi
if $P -d $DB -c "update hosts set pin_source = 'link' where name = 'nolink'" >/dev/null 2>&1; then fail "a source without a pin should be refused"; fi
if $P -d $DB -c "update hosts set lat = 13, lng = 100, pin_source = 'guess' where name = 'nolink'" >/dev/null 2>&1; then fail "an unknown source should be refused"; fi
$P -d $DB -c "update hosts set lat = null, lng = null, pin_source = null where name = 'place'" >/dev/null
ok "refuses half a pin, out of range and a source without a pin; clearing a pin is allowed"

sed -n '/^-- To undo:/,/^$/p' $MIG | sed 's/^--   //; s/^-- *//' | grep -v '^To undo:' > /tmp/host_pins_undo.sql
$P -d $DB -f /tmp/host_pins_undo.sql >/dev/null
[ "$($P -d $DB -c "select count(*) from information_schema.columns where table_name = 'hosts' and column_name in ('lat', 'lng', 'pin_source')")" = 0 ] || fail "undo"
ok "the undo in the header removes the columns"

# schema.sql: a fresh database has the same columns and rules
$P -d postgres -c "drop database $DB" -c "create database $DB" >/dev/null
$P -d $DB -f tests/sql/supabase-shim.sql >/dev/null 2>&1
PGOPTIONS='-c client_min_messages=warning' $P -d $DB -f supabase/schema.sql >/dev/null
$P -d $DB -c "insert into hosts (name, lat, lng, pin_source) values ('A', 13.08, 100.91, 'placed')" >/dev/null
if $P -d $DB -c "insert into hosts (name, lat) values ('B', 13.08)" >/dev/null 2>&1; then fail "schema.sql should refuse half a pin"; fi
ok "schema.sql carries the columns and the same rules"
$P -d postgres -c "drop database $DB" >/dev/null
