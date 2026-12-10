#!/usr/bin/env bash
# migration-2026-12-13 (record the number a mission had last year, for the workbook import) against a throwaway database built
# from schema.sql. Checks: a new database has the function; an older one gets it from the migration and a re-run changes nothing;
# who may call it (Admin and Manager, not an Engineer, Site Admin or Viewer to begin with); the number checks (form, an earlier
# year); it writes one history row from 1 January of the new year and a second call adds nothing; and it leaves the Missions list
# and the suffixes alone.
# Needs a local Postgres (PGHOST/PGPORT/PGUSER as for the other tests/sql scripts). Fixtures are fake.
set -euo pipefail
cd "$(dirname "$0")/../.."
DB=mission_previous_number_test
export PGOPTIONS='-c client_min_messages=warning'
MIG=supabase/migration-2026-12-13-mission-previous-number.sql
P="psql -v ON_ERROR_STOP=1 -q -X -At"
fail() { echo "FAIL: $*"; exit 1; }
ok() { echo "ok - $*"; }
q() { $P -d $DB -c "$1"; }
eq() { local got; got="$(q "$1")"; [ "$got" = "$2" ] || fail "$3 (expected '$2', got '$got')"; ok "$3"; }
bash tests/sql/setup-db.sh $DB >/dev/null

eq "select to_regprocedure('public.record_previous_number(text,text)') is not null" t "schema.sql has record_previous_number"

# ---------- an older database: no function ----------
q "drop function public.record_previous_number(text, text)" >/dev/null
eq "select to_regprocedure('public.record_previous_number(text,text)') is null" t "an older database has no function"
$P -d $DB -f $MIG >/dev/null
$P -d $DB -f $MIG >/dev/null
eq "select to_regprocedure('public.record_previous_number(text,text)') is not null" t "the migration adds it, and a re-run is harmless"

# ---------- the people ----------
q "delete from allowed_email_domains;
   insert into auth.users (id, email) values
   ('00000000-0000-0000-0000-00000000000a', 'eng.a@example.com'), ('00000000-0000-0000-0000-00000000000b', 'site.b@example.com'),
   ('00000000-0000-0000-0000-00000000000c', 'viewer.c@example.com'), ('00000000-0000-0000-0000-00000000000d', 'mgr.d@example.com'),
   ('00000000-0000-0000-0000-00000000000e', 'admin.e@example.com');
   update profiles set status = 'active', role_key = 'engineer'  where email = 'eng.a@example.com';
   update profiles set status = 'active', role_key = 'siteadmin' where email = 'site.b@example.com';
   update profiles set status = 'active', role_key = 'viewer'    where email = 'viewer.c@example.com';
   update profiles set status = 'active', role_key = 'manager'   where email = 'mgr.d@example.com';
   update profiles set status = 'active', role_key = 'admin'     where email = 'admin.e@example.com';" >/dev/null
as() { local id; id="$(q "select id from auth.users where email = '$1'")"; echo "set request.jwt.claims = '{\"sub\":\"$id\",\"email\":\"$1\"}'; set role authenticated;"; }
qa() { $P -d $DB -c "$(as "$1") $2" 2>&1 || true; }
ENG=eng.a@example.com; SITE=site.b@example.com; VIEW=viewer.c@example.com; MGR=mgr.d@example.com; ADM=admin.e@example.com
accepted() { case "$(qa "$1" "$2")" in *ERROR*|*"violates"*) fail "$3 (was refused)";; *) ok "$3";; esac; }
refusedby() { case "$(qa "$1" "$2")" in *ERROR*|*"violates"*) ok "$3";; *) fail "$3 (was accepted)";; esac; }

# ---------- who may call it ----------
refusedby $ENG  "select public.record_previous_number('BANGN.26.0007', 'BANGN.25.0113')" "an Engineer cannot"
refusedby $VIEW "select public.record_previous_number('BANGN.26.0007', 'BANGN.25.0113')" "a Viewer cannot"
eq "select count(*) from mission_number_history" 0 "and nothing was written"
accepted $ADM "select public.record_previous_number('BANGN.26.0007', 'BANGN.25.0113')" "an Admin records last year's number"
accepted $MGR "select public.record_previous_number('BANGN.26.0008', 'BANGN.25.0114')" "a Manager does too"
eq "select count(*) from mission_number_history" 2 "two history rows"
eq "select old_number || '>' || new_number || ' ' || valid_from || ' ' || entered_by from mission_number_history where new_number = 'BANGN.26.0007'" "BANGN.25.0113>BANGN.26.0007 2026-01-01 admin.e@example.com" "from 1 January of the new year, by the person who ran it"

# ---------- the second call adds nothing ----------
[ "$(qa $ADM "select public.record_previous_number('BANGN.26.0007', 'BANGN.25.0113')" | tail -1)" = f ] || fail "a second call says it added nothing"; ok "a second call says it added nothing"
eq "select count(*) from mission_number_history where new_number = 'BANGN.26.0007'" 1 "and the history still has one row for the number"

# ---------- the checks ----------
refusedby $ADM "select public.record_previous_number('BANGN.26.0009', 'BANGN.26.0001')" "an old number from the same year is refused"
refusedby $ADM "select public.record_previous_number('BANGN.26.0009', 'BANGN.27.0001')" "an old number from a later year is refused"
refusedby $ADM "select public.record_previous_number('BANGN.26.0009.AB', 'BANGN.25.0001')" "a number with the monthly suffix is refused"
refusedby $ADM "select public.record_previous_number('26-0009', 'BANGN.25.0001')" "a number not in the form is refused"
refusedby $ADM "select public.record_previous_number('BANGN.26.0009', 'TMP-1')" "last year's number must be in the form too"

# ---------- it touches nothing else ----------
eq "select (select count(*) from mission_register) + (select count(*) from mission_suffixes)" 0 "the Missions list and the suffixes are untouched"

q "drop database if exists $DB" >/dev/null 2>&1 || true
echo "ALL MISSION-PREVIOUS-NUMBER SQL CHECKS PASSED"
