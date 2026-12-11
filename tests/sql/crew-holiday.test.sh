#!/usr/bin/env bash
# migration-2026-12-18 (the crew link on a holiday) against a throwaway database built from schema.sql with the
# crew-link and split-day migrations. Checks: crew_day_off follows the board's weekend days and day_overrides; on a
# non-working day a person with nothing on the plan gets an 'off' card, someone on a mission or on leave keeps
# theirs, and a working day still gives Standby ('none'); the Send dialog counts the people who are off apart and
# leaves them out of the total; taking someone off the Saturday mission and sending again is a major change to
# 'off' (Got it); the Sent timeline's people leave out who is off; crew_status says day_off, sent or not.
# Needs a local Postgres (PGHOST/PGPORT/PGUSER as for the other tests/sql scripts). Fixtures are fake.
set -euo pipefail
cd "$(dirname "$0")/../.."
DB=crew_holiday_test
export PGOPTIONS='-c client_min_messages=warning'
MIG=supabase/migration-2026-12-18-crew-holiday.sql
P="psql -v ON_ERROR_STOP=1 -q -X -At"
fail() { echo "FAIL: $*"; exit 1; }
ok() { echo "ok - $*"; }
q() { $P -d $DB -c "$1"; }
eq() { local got; got="$(q "$1")"; [ "$got" = "$2" ] || fail "$3 (expected '$2', got '$got')"; ok "$3"; }
bash tests/sql/setup-db.sh $DB >/dev/null
$P -d $DB -f supabase/migration-2026-12-02b-crew-link.sql >/dev/null
$P -d $DB -f supabase/migration-2026-12-13-split-day.sql >/dev/null

BRD=10000000-0000-0000-0000-000000000001
A=40000000-0000-0000-0000-00000000000a
W=30000000-0000-0000-0000-000000000001   # Wichai: on the Saturday mission
S=30000000-0000-0000-0000-000000000002   # Somchai: nothing on Saturday
L=30000000-0000-0000-0000-000000000003   # Lek: on leave on Saturday
# the next Saturday after tomorrow, and the working day before it
SAT="$(q "select d::date from generate_series(public.crew_today() + 1, public.crew_today() + 8, interval '1 day') d where extract(dow from d) = 6 limit 1")"
FRI="$(q "select '$SAT'::date - 1")"
q "delete from allowed_email_domains;
   insert into auth.users (id, email) values ('00000000-0000-0000-0000-00000000000c', 'mgr.c@example.com');
   update profiles set status = 'active', role_key = 'manager' where email = 'mgr.c@example.com';
   insert into boards (id, name, crew_link) values ('$BRD', 'Test board', true);
   insert into hosts (name, location) values ('Host A', 'Amata City');
   insert into employees (id, name_th, name_en, contract, trigo_id, board_id) values
     ('$W', 'วิชัย ทดสอบ', 'Wichai Test', 'permanent', 'T1047', '$BRD'),
     ('$S', 'สมชาย ทดสอบ', 'Somchai Test', 'permanent', 'T1048', '$BRD'),
     ('$L', 'เล็ก ทดสอบ', 'Lek Test', 'oncall', null, '$BRD');
   update employees set phone = '0865512390' where id = '$L';
   insert into missions (id, board_id, plan_date, number, host, customer, shift, start_time, end_time) values
     ('$A', '$BRD', '$SAT', 'AMATA.26.0004', 'Host A', 'Wolfen', 'day', '08:00', '17:00');
   insert into assignments (employee_id, plan_date, mission_id) values ('$W', '$SAT', '$A');
   insert into assignments (employee_id, plan_date, zone) values ('$L', '$SAT', 'annual');" >/dev/null

$P -d $DB -f $MIG >/dev/null
$P -d $DB -f $MIG >/dev/null
ok "the migration runs twice"

# ---------- which days are off ----------
eq "select public.crew_day_off('$BRD', '$SAT')" t "a Saturday is off on a board with the default weekend"
eq "select public.crew_day_off('$BRD', '$FRI')" f "a Friday is a working day"
q "insert into day_overrides (board_id, override_date, is_working) values ('$BRD', '$FRI', false)" >/dev/null
eq "select public.crew_day_off('$BRD', '$FRI')" t "the Holiday switch makes a weekday off"
q "delete from day_overrides" >/dev/null
q "update boards set weekend_days = '{0}' where id = '$BRD'" >/dev/null
eq "select public.crew_day_off('$BRD', '$SAT')" f "a board that works Saturdays has it as a working day"
q "update boards set weekend_days = '{0,6}' where id = '$BRD'" >/dev/null

# ---------- the cards on a Saturday ----------
eq "select card->>'kind' from public.crew_build('$BRD', '$SAT') where employee_id = '$W'" mission "the person on the Saturday mission keeps a mission card"
eq "select card->>'kind' from public.crew_build('$BRD', '$SAT') where employee_id = '$L'" leave "a leave stays a leave"
eq "select card->>'kind' from public.crew_build('$BRD', '$SAT') where employee_id = '$S'" off "nothing on a Saturday is a day off, not Standby"
eq "select card->>'kind' from public.crew_build('$BRD', '$FRI') where employee_id = '$S'" none "nothing on a working day is still Standby"
q "insert into day_overrides (board_id, override_date, is_working) values ('$BRD', '$SAT', true)" >/dev/null
eq "select card->>'kind' from public.crew_build('$BRD', '$SAT') where employee_id = '$S'" none "a Saturday switched to a working day gives Standby"
q "delete from day_overrides" >/dev/null

# ---------- sending a Saturday ----------
as() { local id; id="$(q "select id from auth.users where email = '$1'")"; echo "set request.jwt.claims = '{\"sub\":\"$id\",\"email\":\"$1\"}'; set role authenticated;"; }
qa() { $P -d $DB -c "$(as "$1") $2"; }
qa mgr.c@example.com "select public.crew_set_pin('$BRD', '4821')" >/dev/null
eq "$(as mgr.c@example.com) select concat_ws(' ', public.crew_status('$BRD', '$SAT')->>'day_off', public.crew_status('$BRD', '$FRI')->>'day_off')" "true false" "the status says whether the day is off (the board shows the steps on a holiday only then)"
eq "$(as mgr.c@example.com) select concat_ws(' ', c->>'total', c->>'mission', c->>'leave', c->>'none', c->>'off') from (select public.crew_preview('$BRD', '$SAT')->'counts' c) x" \
  "2 1 1 0 1" "the Send dialog counts the person who is off apart, and not in the total"
qa mgr.c@example.com "select public.crew_send('$BRD', '$SAT')" >/dev/null
ok "a Saturday can be sent"
eq "$(as mgr.c@example.com) select public.crew_status('$BRD', '$SAT')->>'day_off'" true "and still says so once sent"
eq "$(as mgr.c@example.com) select (public.crew_status('$BRD', '$SAT')->'sends'->0->>'people')" 2 "the Sent timeline counts the two who have something on"
eq "$(as mgr.c@example.com) select string_agg(p->>'kind', ',' order by p->>'kind') from jsonb_array_elements(public.crew_status('$BRD', '$SAT')->'people') p" \
  "leave,mission,off" "the status lists the person who is off with kind off"

# taken off the mission, sent again: a major change to a day off
q "delete from assignments where employee_id = '$W' and plan_date = '$SAT'" >/dev/null
eq "$(as mgr.c@example.com) select string_agg(concat_ws(' ', x->>'change', x->'was'->>'kind', x->'now'->>'kind'), ',') from jsonb_array_elements(public.crew_preview('$BRD', '$SAT')->'changes') x" \
  "major mission off" "the preview names the change from the mission to a day off"
qa mgr.c@example.com "select public.crew_send('$BRD', '$SAT')" >/dev/null
eq "select c.change || ' ' || (c.card->>'kind') from crew_cards c join crew_sends s on s.id = c.send_id where s.seq = 2 and c.employee_id = '$W'" "major off" "the second send gives Wichai a day off to confirm"
eq "$(as mgr.c@example.com) select (public.crew_status('$BRD', '$SAT')->'sends'->1->>'people')" 1 "and the timeline now counts one"
echo "all crew holiday checks passed"
