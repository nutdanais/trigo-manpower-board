#!/usr/bin/env bash
# migration-2026-12-20 (set_my_engineer_color: an engineer picks the colour of their own cards, Settings -> My account)
# against a throwaway database built from schema.sql. Checks: schema.sql has the function and the migration re-runs
# cleanly; an Engineer changes their own record's colour and nobody else's; an Engineer with no record yet gets one
# (linked, named, in their colour); a Manager on the list by an added record changes theirs; a Viewer, a Manager who
# is not on the list, and an account that is not active are refused; a value that is not #rrggbb is refused. The
# Engineer role is set to View on Settings here (the default is Edit), to show the function does not need it and that
# such an Engineer still cannot change anyone's colour through the table. Needs a local Postgres (PGHOST/PGPORT/PGUSER as for the
# other tests/sql scripts). Fixtures are fake.
set -euo pipefail
cd "$(dirname "$0")/../.."
DB=my_engineer_colour_test
export PGOPTIONS='-c client_min_messages=warning'
MIG=supabase/migration-2026-12-20-my-engineer-colour.sql
P="psql -v ON_ERROR_STOP=1 -q -X -At"
fail() { echo "FAIL: $*"; exit 1; }
ok() { echo "ok - $*"; }
q() { $P -d $DB -c "$1"; }
eq() { local got; got="$(q "$1")"; [ "$got" = "$2" ] || fail "$3 (expected '$2', got '$got')"; ok "$3"; }
bash tests/sql/setup-db.sh $DB >/dev/null

eq "select to_regprocedure('public.set_my_engineer_color(text)') is not null" t "schema.sql adds set_my_engineer_color"
$P -d $DB -f $MIG >/dev/null && $P -d $DB -f $MIG >/dev/null
ok "the migration runs twice without an error"

q "delete from allowed_email_domains;
   insert into auth.users (id, email) values
   ('00000000-0000-0000-0000-00000000000a', 'eng.a@example.com'), ('00000000-0000-0000-0000-00000000000b', 'eng.b@example.com'),
   ('00000000-0000-0000-0000-00000000000c', 'mgr.c@example.com'), ('00000000-0000-0000-0000-00000000000d', 'mgr.d@example.com'),
   ('00000000-0000-0000-0000-00000000000e', 'viewer.e@example.com'), ('00000000-0000-0000-0000-00000000000f', 'gone.f@example.com');
   update profiles set status = 'active', role_key = 'engineer' where email in ('eng.a@example.com', 'eng.b@example.com');
   update profiles set status = 'active', role_key = 'manager'  where email in ('mgr.c@example.com', 'mgr.d@example.com');
   update profiles set status = 'active', role_key = 'viewer'   where email = 'viewer.e@example.com';
   update profiles set status = 'disabled', role_key = 'engineer' where email = 'gone.f@example.com';
   update profiles set display_name = 'Eng.B' where email = 'eng.b@example.com';
   delete from engineers;
   insert into engineers (id, name, color, profile_id) values
     ('20000000-0000-0000-0000-00000000000a', 'Eng A', '#111111', '00000000-0000-0000-0000-00000000000a'),
     ('20000000-0000-0000-0000-00000000000c', 'Mgr C', '#333333', '00000000-0000-0000-0000-00000000000c'),
     ('20000000-0000-0000-0000-000000000009', 'No account', '#999999', null);
   update role_permissions set level = 'view' where role_key = 'engineer' and area = 'settings';" >/dev/null
as() { local id; id="$(q "select id from auth.users where email = '$1'")"; echo "set request.jwt.claims = '{\"sub\":\"$id\",\"email\":\"$1\"}'; set role authenticated;"; }
qa() { $P -d $DB -c "$(as "$1") $2" 2>&1 || true; }
colour() { q "select color from engineers where id = '$1'"; }

# ---------- an Engineer with a record: their own colour, nobody else's ----------
qa eng.a@example.com "select public.set_my_engineer_color('#2A78D6')" >/dev/null
eq "select color from engineers where id = '20000000-0000-0000-0000-00000000000a'" "#2a78d6" "an Engineer sets their own colour (stored in lower case)"
[ "$(colour 20000000-0000-0000-0000-00000000000c)" = "#333333" ] && [ "$(colour 20000000-0000-0000-0000-000000000009)" = "#999999" ] || fail "nobody else's colour changes"
ok "nobody else's colour changes"
out="$(qa eng.a@example.com "update engineers set color = '#000000' where id = '20000000-0000-0000-0000-00000000000c'")"
[ "$(colour 20000000-0000-0000-0000-00000000000c)" = "#333333" ] || fail "an Engineer still cannot write the table directly (got: $out)"
ok "an Engineer without Settings edit still cannot change another engineer's colour through the table"

# ---------- bad values ----------
for bad in "red" "#12345" "#1234567" "" "#gggggg"; do
  out="$(qa eng.a@example.com "select public.set_my_engineer_color('$bad')")"
  echo "$out" | grep -q "not a colour" || fail "'$bad' is refused (got: $out)"
done
eq "select color from engineers where id = '20000000-0000-0000-0000-00000000000a'" "#2a78d6" "a value that is not #rrggbb is refused and changes nothing"

# ---------- an Engineer with no record yet ----------
out="$(qa eng.b@example.com "select public.set_my_engineer_color('#e07b39')")"
eq "select name || ' ' || color from engineers where profile_id = '00000000-0000-0000-0000-00000000000b'" "Eng.B #e07b39" "an Engineer with no record gets one, named and in their colour"
qa eng.b@example.com "select public.set_my_engineer_color('#4d9a3a')" >/dev/null
eq "select count(*) || ' ' || max(color) from engineers where profile_id = '00000000-0000-0000-0000-00000000000b'" "1 #4d9a3a" "a second pick changes that record, not a new one"

# ---------- a Manager on the list (an added record) ----------
qa mgr.c@example.com "select public.set_my_engineer_color('#d4577b')" >/dev/null
eq "select color from engineers where id = '20000000-0000-0000-0000-00000000000c'" "#d4577b" "a Manager on the Engineers list sets their own colour"

# ---------- refused ----------
n="$(q "select count(*) from engineers")"
out="$(qa mgr.d@example.com "select public.set_my_engineer_color('#d4577b')")"
echo "$out" | grep -q "not on the Engineers list" || fail "a Manager who is not on the list is refused (got: $out)"
ok "a Manager who is not on the list is refused"
out="$(qa viewer.e@example.com "select public.set_my_engineer_color('#d4577b')")"
echo "$out" | grep -q "not on the Engineers list" || fail "a Viewer is refused (got: $out)"
ok "a Viewer is refused"
out="$(qa gone.f@example.com "select public.set_my_engineer_color('#d4577b')")"
echo "$out" | grep -q "active account" || fail "an account that is not active is refused (got: $out)"
ok "an account that is not active is refused"
eq "select count(*) from engineers" "$n" "and none of them made a record"
out="$($P -d $DB -c "set role anon; select public.set_my_engineer_color('#d4577b')" 2>&1 || true)"
echo "$out" | grep -qi "permission denied" || fail "anon cannot call it (got: $out)"
ok "anon cannot call it"

$P -d postgres -c "drop database $DB" >/dev/null
echo "all ok"
