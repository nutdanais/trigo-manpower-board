#!/usr/bin/env bash
# migration-2026-12-21 (fields required within N days) against a throwaway database built from schema.sql. Checks: schema.sql
# has the stage and since columns; on an older database the migration adds them, keeps the old fields as When opening, and a
# re-run changes nothing; the stage check; who may change a field's stage (update) and the days setting (1 to 90).
# Needs a local Postgres (PGHOST/PGPORT/PGUSER as for the other tests/sql scripts). Fixtures are fake.
set -euo pipefail
cd "$(dirname "$0")/../.."
DB=required_later_test
export PGOPTIONS='-c client_min_messages=warning'
MIG=supabase/migration-2026-12-21-required-later.sql
P="psql -v ON_ERROR_STOP=1 -q -X -At"
fail() { echo "FAIL: $*"; exit 1; }
ok() { echo "ok - $*"; }
q() { $P -d $DB -c "$1"; }
eq() { local got; got="$(q "$1")"; [ "$got" = "$2" ] || fail "$3 (expected '$2', got '$got')"; ok "$3"; }
bash tests/sql/setup-db.sh $DB >/dev/null

eq "select count(*) from information_schema.columns where table_name = 'mission_required_fields' and column_name in ('stage','since')" 2 "schema.sql has stage and since"

# ---------- an older database ----------
q "alter table mission_required_fields drop column stage, drop column since;
   drop policy \"mission_required_fields update\" on mission_required_fields;
   insert into mission_required_fields (field) values ('partNumber');" >/dev/null
$P -d $DB -f $MIG >/dev/null
eq "select stage || ':' || coalesce(since::text, '-') from mission_required_fields where field = 'partNumber'" "open:-" "the migration keeps an older field as When opening"
$P -d $DB -f $MIG >/dev/null
eq "select count(*) from mission_required_fields" 1 "a re-run changes nothing"
if q "insert into mission_required_fields (field, stage) values ('system', 'soon')" >/dev/null 2>&1; then fail "a stage that is not open or later is refused"; fi; ok "a stage that is not open or later is refused"

# ---------- the people ----------
q "delete from allowed_email_domains;
   insert into auth.users (id, email) values
   ('00000000-0000-0000-0000-00000000000a', 'eng.a@example.com'), ('00000000-0000-0000-0000-00000000000d', 'mgr.d@example.com');
   update profiles set status = 'active', role_key = 'engineer' where email = 'eng.a@example.com';
   update profiles set status = 'active', role_key = 'manager'  where email = 'mgr.d@example.com';" >/dev/null
as() { local id; id="$(q "select id from auth.users where email = '$1'")"; echo "set request.jwt.claims = '{\"sub\":\"$id\",\"email\":\"$1\"}'; set role authenticated;"; }
qa() { $P -d $DB -c "$(as "$1") $2" 2>&1 || true; }
ENG=eng.a@example.com; MGR=mgr.d@example.com
accepted() { case "$(qa "$1" "$2")" in *ERROR*|*"violates"*) fail "$3 (was refused)";; *) ok "$3";; esac; }
refusedby() { case "$(qa "$1" "$2")" in *ERROR*|*"violates"*) ok "$3";; *) fail "$3 (was accepted)";; esac; }

# ---------- the stage ----------
accepted $MGR "update mission_required_fields set stage = 'later', since = current_date where field = 'partNumber'" "a Manager moves a field to Within N days"
eq "select stage from mission_required_fields where field = 'partNumber'" later "and it is saved"
accepted $MGR "insert into mission_required_fields (field, stage) values ('customerRates', 'later')" "a Manager adds the rates as Within"
accepted $MGR "insert into mission_required_fields (field, stage, since) values ('customerRates', 'later', null) on conflict (field) do update set stage = excluded.stage, since = excluded.since" "an upsert (what the app sends) works"
qa $ENG "update mission_required_fields set stage = 'open' where field = 'partNumber'" >/dev/null
eq "select stage from mission_required_fields where field = 'partNumber'" later "an Engineer's update changes nothing"
accepted $MGR "update mission_required_fields set since = null where stage = 'later'" "Also check older missions clears since"

# ---------- the days ----------
accepted $MGR "insert into app_settings (key, value) values ('required_later_days', '7')" "a Manager (no Settings edit needed) sets the days"
accepted $MGR "update app_settings set value = '14' where key = 'required_later_days'" "and changes them"
refusedby $MGR "update app_settings set value = '0' where key = 'required_later_days'" "0 days is refused"
refusedby $MGR "update app_settings set value = '91' where key = 'required_later_days'" "91 days is refused"
refusedby $MGR "update app_settings set value = '\"7\"' where key = 'required_later_days'" "text is refused"
qa $ENG "update app_settings set value = '30' where key = 'required_later_days'" >/dev/null
eq "select value::text from app_settings where key = 'required_later_days'" 30 "an Engineer with Settings edit (the default) can change the days, as any setting"
q "update app_settings set value = '14' where key = 'required_later_days'" >/dev/null
q "update role_permissions set level = 'none' where area = 'settings' and role_key = 'engineer'" >/dev/null
qa $ENG "update app_settings set value = '30' where key = 'required_later_days'" >/dev/null
eq "select value::text from app_settings where key = 'required_later_days'" 14 "an Engineer without Settings edit cannot change the days"
q "update role_permissions set level = 'edit' where area = 'missionrequired' and role_key = 'engineer'" >/dev/null
refusedby $ENG "insert into app_settings (key, value) values ('host_experience_days', '5') on conflict (key) do update set value = excluded.value" "an Engineer given Required fields edit (no Settings edit) still cannot change another setting"

q "drop database if exists $DB" >/dev/null 2>&1 || true
echo "ALL REQUIRED-LATER SQL CHECKS PASSED"
