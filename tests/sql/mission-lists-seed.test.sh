#!/usr/bin/env bash
# one-off-2026-12-15-mission-lists-from-workbook.sql against a throwaway database built from schema.sql.
# Checks: the counts of each list, the merged Suspension and Steering system, the fixed typos, every sub-system under a system
# in the list, the usual mission type first, a re-run changes nothing, and a value a team already changed or switched off is kept.
set -euo pipefail
cd "$(dirname "$0")/../.."
DB=mission_lists_seed_test
export PGOPTIONS='-c client_min_messages=warning'
F=supabase/one-off-2026-12-15-mission-lists-from-workbook.sql
P="psql -v ON_ERROR_STOP=1 -q -X -At"
fail() { echo "FAIL: $*"; exit 1; }
ok() { echo "ok - $*"; }
q() { $P -d $DB -c "$1"; }
eq() { local got; got="$(q "$1")"; [ "$got" = "$2" ] || fail "$3 (expected '$2', got '$got')"; ok "$3"; }
bash tests/sql/setup-db.sh $DB >/dev/null
cnt() { echo "select count(*) from mission_lists where kind = '$1'"; }

# the team already switched off "Other" and renamed nothing: it must stay as it is
q "update mission_lists set active = false where kind = 'operation' and value = 'Other'"
$P -d $DB -f $F
eq "$(cnt system)" 12 "12 systems (11 and N/A)"
eq "$(cnt subsystem)" 70 "70 sub-systems (69 and N/A)"
eq "$(cnt mission_type)" 23 "23 mission types"
eq "$(cnt operation)" 5 "5 operations (Reflash is its own)"
eq "$(cnt management_fee)" 7 "7 management fees"
eq "$(cnt rate_profile)" 16 "16 rate profiles"
eq "select count(*) from mission_lists where kind = 'system' and value like '%Suspension and Steering%'" 1 "Suspension and Steering is one system"
eq "select count(*) from mission_lists s where kind = 'subsystem' and not exists (select 1 from mission_lists p where p.kind = 'system' and p.value = s.parent)" 0 "every sub-system sits under a system in the list"
eq "select value from mission_lists where kind = 'mission_type' order by sort limit 1" "INSPECTION - corrective sorting & basic rework / containment" "the usual mission type stays first"
eq "select count(*) from mission_lists where value ~ 'lazer|Management Free|50RMB' or value <> btrim(value)" 0 "typos fixed and no stray spaces"
eq "select active from mission_lists where kind = 'operation' and value = 'Other'" f "a value switched off stays off"
eq "select count(*) from mission_lists where kind = 'operation' and value = 'Sort & Rework'" 1 "Sort & Rework is not added twice"
BEFORE="$(q "select count(*), sum(sort) from mission_lists")"
$P -d $DB -f $F
eq "select count(*) || ',' || sum(sort) from mission_lists" "${BEFORE/|/,}" "a re-run changes nothing"
echo "all passed"
