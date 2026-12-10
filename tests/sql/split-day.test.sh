#!/usr/bin/env bash
# migration-2026-12-10 (split days) against a throwaway database built from schema.sql.
# Checks: a re-run changes nothing; old rows read as the whole day; a morning and an afternoon can sit side by side,
# but a whole day can't sit next to a half (either way round), nor two mornings; a half can be a leave; the Host
# record takes one row per part; the crew card of a split day has two parts with the default and the set hours;
# the crew list and count name a split person once; moving a half is a major change with a two-part "was";
# a whole-day card is unchanged; the Send dialog counts a split day as on a mission; the Leader can be on a half.
# Needs a local Postgres (PGHOST/PGPORT/PGUSER as for the other tests/sql scripts). Fixtures are fake.
set -euo pipefail
cd "$(dirname "$0")/../.."
DB=split_day_test
export PGOPTIONS='-c client_min_messages=warning'
MIG=supabase/migration-2026-12-10-split-day.sql
P="psql -v ON_ERROR_STOP=1 -q -X -At"
fail() { echo "FAIL: $*"; exit 1; }
ok() { echo "ok - $*"; }
q() { $P -d $DB -c "$1"; }
eq() { local got; got="$(q "$1")"; [ "$got" = "$2" ] || fail "$3 (expected '$2', got '$got')"; ok "$3"; }
refused() { local out; out="$($P -d $DB -c "$1" 2>&1 || true)"; echo "$out" | grep -q "$2" || fail "$3 (got: $out)"; ok "$3"; }
bash tests/sql/setup-db.sh $DB >/dev/null

BRD=10000000-0000-0000-0000-000000000001
A=40000000-0000-0000-0000-00000000000a
B=40000000-0000-0000-0000-00000000000b
W=30000000-0000-0000-0000-000000000001   # Wichai: morning A, afternoon B
S=30000000-0000-0000-0000-000000000002   # Somchai: whole day A
N=30000000-0000-0000-0000-000000000003   # Nok: morning leave, afternoon B
q "delete from allowed_email_domains;
   insert into auth.users (id, email) values ('00000000-0000-0000-0000-00000000000c', 'mgr.c@example.com');
   update profiles set status = 'active', role_key = 'manager' where email = 'mgr.c@example.com';
   insert into boards (id, name, crew_link) values ('$BRD', 'Test board', true);
   insert into engineers (id, name, phone) values ('20000000-0000-0000-0000-000000000001', 'Eng.K', '089-000-0001');
   insert into hosts (name, location, note) values ('Host A', 'Amata City', 'Hard hat'), ('Host B', 'Bang Na', null);
   insert into employees (id, name_th, name_en, contract, trigo_id, board_id) values
     ('$W', 'วิชัย ทดสอบ', 'Wichai Test', 'permanent', 'T1047', '$BRD'),
     ('$S', 'สมชาย ทดสอบ', 'Somchai Test', 'permanent', 'T1048', '$BRD'),
     ('$N', 'นก ทดสอบ', 'Nok Test', 'permanent', 'T1049', '$BRD');" >/dev/null
D="$(q "select public.crew_today() + 1")"
q "insert into missions (id, board_id, plan_date, number, host, customer, shift, start_time, end_time, engineer_id) values
     ('$A', '$BRD', '$D', 'AMATA.26.0004', 'Host A', 'Wolfen', 'day', '08:00', '17:00', '20000000-0000-0000-0000-000000000001'),
     ('$B', '$BRD', '$D', 'BANGN.26.0030', 'Host B', 'KWC', 'day', '08:30', '17:30', null);
   insert into assignments (employee_id, plan_date, mission_id) values ('$S', '$D', '$A');" >/dev/null

$P -d $DB -f $MIG >/dev/null
$P -d $DB -f $MIG >/dev/null
ok "the migration runs twice"
eq "select part from assignments where employee_id = '$S'" day "a row from before reads as the whole day"

# ---------- what the database allows ----------
q "insert into assignments (employee_id, plan_date, mission_id, part) values ('$W', '$D', '$A', 'am'), ('$W', '$D', '$B', 'pm')" >/dev/null
eq "select count(*) from assignments where employee_id = '$W'" 2 "a morning and an afternoon sit side by side"
refused "insert into assignments (employee_id, plan_date, mission_id) values ('$W', '$D', '$A')" "assignments_part_check" "a whole day is refused next to a half"
refused "insert into assignments (employee_id, plan_date, mission_id, part) values ('$S', '$D', '$B', 'pm')" "assignments_part_check" "a half is refused next to a whole day"
refused "insert into assignments (employee_id, plan_date, zone, part) values ('$W', '$D', 'annual', 'am')" "duplicate key" "two mornings are refused"
refused "insert into assignments (employee_id, plan_date, mission_id, part) values ('$N', '$D', '$A', 'eve')" "assignments_part_kind" "only day, am and pm are parts"
refused "insert into assignments (employee_id, plan_date, mission_id, start_time) values ('$N', '$D', '$A', '09:00')" "assignments_part_hours" "a whole day has no hours of its own"
q "insert into assignments (employee_id, plan_date, zone, part) values ('$N', '$D', 'annual', 'am');
   insert into assignments (employee_id, plan_date, mission_id, part, start_time) values ('$N', '$D', '$B', 'pm', '13:30')" >/dev/null
ok "a half can be a leave, and a half can have its own hours"

# ---------- the Host record ----------
q "insert into deployment_history (employee_id, plan_date, mission_number, host, part) values
     ('$W', '$D', 'AMATA.26.0004', 'Host A', 'am'), ('$W', '$D', 'BANGN.26.0030', 'Host B', 'pm')" >/dev/null
eq "select count(*) from deployment_history where employee_id = '$W'" 2 "the Host record takes one row per part"

# ---------- the crew card ----------
card() { q "select card::text from public.crew_build('$BRD', '$D') where employee_id = '$1'"; }
eq "select card->>'kind' from public.crew_build('$BRD', '$D') where employee_id = '$S'" mission "a whole day is a plain mission card"
eq "select card->>'kind' || ' ' || (card->'parts'->0->>'part') || ' ' || (card->'parts'->1->>'part') from public.crew_build('$BRD', '$D') where employee_id = '$W'" "split am pm" "a split day is one card with a morning and an afternoon"
eq "select concat_ws(' ', card->'parts'->0->>'host', card->'parts'->0->>'start', card->'parts'->0->>'end', card->'parts'->1->>'host', card->'parts'->1->>'start', card->'parts'->1->>'end') from public.crew_build('$BRD', '$D') where employee_id = '$W'" \
  "Host A 08:00 12:00 Host B 13:00 17:30" "the halves take the default hours inside each mission"
eq "select concat_ws(' ', card->'parts'->0->>'kind', card->'parts'->0->>'zone', card->'parts'->1->>'start') from public.crew_build('$BRD', '$D') where employee_id = '$N'" \
  "leave annual 13:30" "a morning leave, and an afternoon with its own hours"
eq "select (card->>'crew_count') || ' ' || jsonb_array_length(card->'crew') from public.crew_build('$BRD', '$D') where employee_id = '$S'" "2 1" "the whole-day person's crew names the split person once"
eq "select card->'parts'->0->'engineer'->>'name' from public.crew_build('$BRD', '$D') where employee_id = '$W'" "Eng.K" "each part carries its own engineer"

# ---------- sends and changes ----------
as() { local id; id="$(q "select id from auth.users where email = '$1'")"; echo "set request.jwt.claims = '{\"sub\":\"$id\",\"email\":\"$1\"}'; set role authenticated;"; }
qa() { $P -d $DB -c "$(as "$1") $2"; }
qa mgr.c@example.com "select public.crew_set_pin('$BRD', '4821')" >/dev/null
got="$(qa mgr.c@example.com "select (public.crew_preview('$BRD', '$D'))->'counts'->>'mission'")"
[ "$got" = 3 ] || fail "the Send dialog counts a split day as on a mission (got '$got')"; ok "the Send dialog counts a split day as on a mission"
qa mgr.c@example.com "select public.crew_send('$BRD', '$D')" >/dev/null
q "update assignments set mission_id = '$A' where employee_id = '$W' and part = 'pm'" >/dev/null
qa mgr.c@example.com "select public.crew_send('$BRD', '$D')" >/dev/null
last="select c.%s from crew_cards c join crew_sends s on s.id = c.send_id where s.board_id = '$BRD' and s.plan_date = '$D' and c.employee_id = '%s' order by s.seq desc limit 1"
eq "$(printf "$last" change "$W")" major "moving the afternoon is a major change (Got it)"
eq "$(printf "$last" "was->'parts'->1->>'host'" "$W")" "Host B" "the 'was' says where the afternoon was"
eq "$(printf "$last" "was->'parts'->1->>'part'" "$W")" "pm" "the 'was' names the part"
eq "select coalesce(($(printf "$last" change "$S")), 'none')" none "the whole-day person's card does not change: the split person is on their crew once either way"

# ---------- the Leader ----------
q "update missions set lead_employee_id = '$W' where id = '$B'" >/dev/null 2>&1 && fail "Wichai is no longer on B" || true
q "update missions set lead_employee_id = '$W' where id = '$A'" >/dev/null
eq "select lead_employee_id from missions where id = '$A'" "$W" "someone on a half can be the Leader"
q "delete from assignments where employee_id = '$W' and part = 'am'" >/dev/null
eq "select lead_employee_id from missions where id = '$A'" "$W" "they stay Leader while their afternoon is still on the mission"

echo "all split day checks passed"
