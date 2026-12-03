#!/usr/bin/env bash
# migration-2026-12-03 (app_schema_has: which optional tables and columns there are, in one call) against a
# throwaway database built from schema.sql. Checks: a new database gets the function from schema.sql; it returns
# exactly the tables and "table.column" names given that exist, and leaves out a missing table, a missing column,
# a dropped column and a system column; the migration is harmless to re-run; a signed-in account may call it and
# the public key may not. Needs a local Postgres (PGHOST/PGPORT/PGUSER as for the other tests/sql scripts).
set -euo pipefail
cd "$(dirname "$0")/../.."
DB=app_schema_has_test
export PGOPTIONS='-c client_min_messages=warning'
MIG=supabase/migration-2026-12-03-app-schema-has.sql
P="psql -v ON_ERROR_STOP=1 -q -X -At"
fail() { echo "FAIL: $*"; exit 1; }
ok() { echo "ok - $*"; }
q() { $P -d $DB -c "$1"; }
eq() { local got; got="$(q "$1")"; [ "$got" = "$2" ] || fail "$3 (expected '$2', got '$got')"; ok "$3"; }
bash tests/sql/setup-db.sh $DB >/dev/null

eq "select to_regprocedure('public.app_schema_has(text[])') is not null" t "schema.sql adds app_schema_has"

eq "select app_schema_has(array['missions', 'boards', 'missions.number', 'missions.hidden'])::text" \
   "{boards,missions,missions.hidden,missions.number}" "tables and columns that exist come back"
eq "select app_schema_has(array['no_such_table', 'missions.no_such_column', 'no_such_table.id', 'missions.ctid', 'missions.'])::text" \
   "{}" "a missing table or column, a system column and a blank column name do not"
eq "select app_schema_has('{}')::text" "{}" "no names, no answer"
q "alter table missions add column zz_gone text; alter table missions drop column zz_gone" >/dev/null
eq "select app_schema_has(array['missions.zz_gone'])::text" "{}" "a dropped column is not there"
eq "select app_schema_has(array['forecast_missions', 'employee_loans', 'boards.weekend_days'])::text" \
   "{boards.weekend_days,employee_loans,forecast_missions}" "the optional tables the test database has"

# ---------- an older database: no function yet ----------
q "drop function public.app_schema_has(text[])" >/dev/null
$P -d $DB -f $MIG >/dev/null
eq "select app_schema_has(array['missions'])::text" "{missions}" "the migration adds it"
$P -d $DB -f $MIG >/dev/null
eq "select app_schema_has(array['missions'])::text" "{missions}" "and a re-run changes nothing"

# ---------- who may call it ----------
eq "select has_function_privilege('authenticated', 'public.app_schema_has(text[])', 'execute')" t "a signed-in account may call it"
eq "select has_function_privilege('anon', 'public.app_schema_has(text[])', 'execute')" f "the public key may not"

$P -d postgres -c "drop database $DB" >/dev/null
echo "all app_schema_has checks passed"
