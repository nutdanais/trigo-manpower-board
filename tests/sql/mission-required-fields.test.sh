#!/usr/bin/env bash
# migration-2026-12-12 (the fields an Engineer must fill in when opening a new mission) against a throwaway database built
# from schema.sql. Checks: a new database gets the table and the "Mission required fields" right from schema.sql; on an older
# database the migration adds them and a re-run changes nothing (and keeps a level the team changed); the rule starts empty; the
# field name check; and who may read and change the list (everybody signed in reads, Admin and Manager change, any other role
# once it is given the right).
# Needs a local Postgres (PGHOST/PGPORT/PGUSER as for the other tests/sql scripts). Fixtures are fake.
set -euo pipefail
cd "$(dirname "$0")/../.."
DB=mission_required_fields_test
export PGOPTIONS='-c client_min_messages=warning'
MIG=supabase/migration-2026-12-12-mission-required-fields.sql
P="psql -v ON_ERROR_STOP=1 -q -X -At"
fail() { echo "FAIL: $*"; exit 1; }
ok() { echo "ok - $*"; }
q() { $P -d $DB -c "$1"; }
eq() { local got; got="$(q "$1")"; [ "$got" = "$2" ] || fail "$3 (expected '$2', got '$got')"; ok "$3"; }
refused() { if q "$1" >/dev/null 2>&1; then fail "$2 (was accepted)"; fi; ok "$2"; }
bash tests/sql/setup-db.sh $DB >/dev/null

eq "select to_regclass('public.mission_required_fields') is not null" t "schema.sql adds mission_required_fields"
eq "select string_agg(role_key || '=' || level, ',' order by role_key) from role_permissions where area = 'missionrequired'" "admin=edit,engineer=view,manager=edit,siteadmin=view,viewer=view" "and the right: Admin and Manager edit, the others view"
eq "select count(*) from mission_required_fields" 0 "nothing is required to begin with"

# ---------- an older database: no table, no right ----------
q "drop table mission_required_fields; delete from role_permissions where area = 'missionrequired' and role_key <> 'admin';" >/dev/null   # the Admin role keeps its rights
$P -d $DB -f $MIG >/dev/null
eq "select to_regclass('public.mission_required_fields') is not null and (select count(*) from role_permissions where area = 'missionrequired') = 5" t "the migration adds the table and the right to an older database"
q "update role_permissions set level = 'none' where area = 'missionrequired' and role_key = 'viewer'" >/dev/null
$P -d $DB -f $MIG >/dev/null
eq "select level from role_permissions where area = 'missionrequired' and role_key = 'viewer'" none "a re-run keeps a level the team changed"
eq "select count(*) from mission_required_fields" 0 "and changes nothing else"
q "update role_permissions set level = 'view' where area = 'missionrequired' and role_key = 'viewer'" >/dev/null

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
count() { qa $1 "select count(*) from mission_required_fields" | tail -1; }

# ---------- who changes the list ----------
accepted $ADM "insert into mission_required_fields (field, created_by) values ('customerCode', 'admin.e@example.com')" "an Admin adds a required field"
accepted $MGR "insert into mission_required_fields (field, created_by) values ('system', 'mgr.d@example.com')" "a Manager adds one"
refusedby $ENG "insert into mission_required_fields (field) values ('prescriber')" "an Engineer cannot"
refusedby $SITE "insert into mission_required_fields (field) values ('prescriber')" "a Site Admin cannot to begin with"
refusedby $VIEW "insert into mission_required_fields (field) values ('prescriber')" "a Viewer cannot"
refusedby $ADM "insert into mission_required_fields (field) values ('customerCode')" "the same field twice is refused"
refusedby $ADM "insert into mission_required_fields (field) values ('not a field!')" "a name that is not a plain word is refused"
eq "select count(*) from mission_required_fields" 2 "two fields are required"

# ---------- who reads it ----------
for u in $ENG $SITE $VIEW $MGR $ADM; do [ "$(count $u)" = 2 ] || fail "$u reads the list"; done; ok "everybody signed in reads the list (the form needs it)"
q "update profiles set status = 'disabled' where email = 'viewer.c@example.com'" >/dev/null 2>&1 || true
q "update profiles set status = 'active' where email = 'viewer.c@example.com'" >/dev/null

# ---------- removing ----------
qa $ENG "delete from mission_required_fields where field = 'system'" >/dev/null   # a role that may not change the list sees 0 rows, not an error
eq "select count(*) from mission_required_fields where field = 'system'" 1 "an Engineer's delete changes nothing: the field is still required"
accepted $ADM "delete from mission_required_fields where field = 'system'" "an Admin removes one"
eq "select string_agg(field, ',') from mission_required_fields" customerCode "one field is left"

# ---------- the right can be given to any role ----------
q "update role_permissions set level = 'edit' where area = 'missionrequired' and role_key = 'engineer'" >/dev/null
accepted $ENG "insert into mission_required_fields (field) values ('operation')" "an Engineer given the right adds a field"
q "update role_permissions set level = 'view' where area = 'missionrequired' and role_key = 'engineer'" >/dev/null
refusedby $ENG "insert into mission_required_fields (field) values ('breakpoint')" "and cannot once it is taken back"

q "drop database if exists $DB" >/dev/null 2>&1 || true
echo "ALL MISSION-REQUIRED-FIELDS SQL CHECKS PASSED"
