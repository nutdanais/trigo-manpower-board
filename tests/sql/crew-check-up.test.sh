#!/usr/bin/env bash
# migration-2026-12-19 (crew link check-up) against a throwaway database built from schema.sql with the crew-link,
# split-day, crew-notes and crew-holiday migrations. Checks: someone moved to another board stops seeing the old
# board's card once it sends again, and has one card for the day once the new board sends; a withdrawn send still
# reads as being revised; Send again lists the person who left as a change to "not on the plan"; the crew page gets
# the next working day and the reminder time; a note to Standby reaches nobody on a non-working day and still
# reaches them on a working day of the same note.
# Needs a local Postgres (PGHOST/PGPORT/PGUSER as for the other tests/sql scripts). Fixtures are fake.
set -euo pipefail
cd "$(dirname "$0")/../.."
DB=crew_check_up_test
export PGOPTIONS='-c client_min_messages=warning'
MIG=supabase/migration-2026-12-19-crew-check-up.sql
P="psql -v ON_ERROR_STOP=1 -q -X -At"
fail() { echo "FAIL: $*"; exit 1; }
ok() { echo "ok - $*"; }
q() { $P -d $DB -c "$1"; }
eq() { local got; got="$(q "$1")"; [ "$got" = "$2" ] || fail "$3 (expected '$2', got '$got')"; ok "$3"; }
bash tests/sql/setup-db.sh $DB >/dev/null
for f in migration-2026-12-02b-crew-link migration-2026-12-13-split-day migration-2026-12-14-crew-notes migration-2026-12-18-crew-holiday; do
  $P -d $DB -f supabase/$f.sql >/dev/null
done

A=10000000-0000-0000-0000-000000000001
B=10000000-0000-0000-0000-000000000002
MA=40000000-0000-0000-0000-00000000000a
MB=40000000-0000-0000-0000-00000000000b
W=30000000-0000-0000-0000-000000000001   # Wichai: on A's mission, then moved to board B
S=30000000-0000-0000-0000-000000000002   # Somchai: on board A with nothing planned
# a working day still to come (Mon-Fri), and the Saturday after it
D="$(q "select d::date from generate_series(public.crew_today() + 1, public.crew_today() + 8, interval '1 day') d where extract(dow from d) between 1 and 5 limit 1")"
SAT="$(q "select d::date from generate_series('$D'::date, '$D'::date + 7, interval '1 day') d where extract(dow from d) = 6 limit 1")"
q "delete from allowed_email_domains;
   insert into auth.users (id, email) values ('00000000-0000-0000-0000-00000000000c', 'mgr.c@example.com');
   update profiles set status = 'active', role_key = 'manager' where email = 'mgr.c@example.com';
   insert into boards (id, name, crew_link, crew_reminder) values ('$A', 'Board A', true, '16:30'), ('$B', 'Board B', true, '17:00');
   insert into hosts (name) values ('Host A'), ('Host B');
   insert into employees (id, name_th, name_en, contract, trigo_id, board_id) values
     ('$W', 'วิชัย ทดสอบ', 'Wichai Test', 'permanent', 'T1047', '$A'),
     ('$S', 'สมชาย ทดสอบ', 'Somchai Test', 'permanent', 'T1048', '$A');
   insert into missions (id, board_id, plan_date, number, host, customer, shift, start_time, end_time) values
     ('$MA', '$A', '$D', 'AMATA.26.0004', 'Host A', 'Wolfen', 'day', '08:00', '17:00'),
     ('$MB', '$B', '$D', 'BANGN.26.0030', 'Host B', 'KWC', 'day', '08:00', '17:00');
   insert into assignments (employee_id, plan_date, mission_id) values ('$W', '$D', '$MA');" >/dev/null

$P -d $DB -f $MIG >/dev/null
$P -d $DB -f $MIG >/dev/null
ok "the migration runs twice"

as() { local id; id="$(q "select id from auth.users where email = '$1'")"; echo "set request.jwt.claims = '{\"sub\":\"$id\",\"email\":\"$1\"}'; set role authenticated;"; }
qa() { $P -d $DB -c "$(as "$1") $2"; }
qa mgr.c@example.com "select public.crew_set_pin('$A', '4821'); select public.crew_set_pin('$B', '4822')" >/dev/null
qa mgr.c@example.com "select public.crew_send('$A', '$D')" >/dev/null
TOK="$(q "select public.crew_sign_in('T1047', '4821', 'dev')->>'token'")"
cards() { q "select coalesce(string_agg(coalesce(c->'card'->>'host', case when (c->>'withdrawn')::boolean then 'withdrawn' end), ',' order by c->>'date'), '') from jsonb_array_elements(public.crew_cards_for('$TOK')->'cards') c"; }
[ "$(cards)" = "Host A" ] || fail "the first send shows Host A (got '$(cards)')"; ok "the first send shows Host A"
eq "select concat_ws(' ', r->>'next_day' > r->>'today', r->>'reminder') from (select public.crew_cards_for('$TOK') r) x" "t 16:30" "the page gets a next working day after today and the board's reminder time"

# moved to board B for good and placed on B's mission
q "delete from assignments where employee_id = '$W'; update employees set board_id = '$B' where id = '$W';
   insert into assignments (employee_id, plan_date, mission_id) values ('$W', '$D', '$MB')" >/dev/null
eq "$(as mgr.c@example.com) select string_agg(concat_ws(' ', x->>'change', x->'was'->>'host', coalesce(x->>'now', 'none')), ',') from jsonb_array_elements(public.crew_preview('$A', '$D')->'changes') x" \
  "major Host A none" "Send again lists the person who left the board's day"
qa mgr.c@example.com "select public.crew_send('$A', '$D')" >/dev/null
[ "$(cards)" = "" ] || fail "once A sends again, A's old card is gone (got '$(cards)')"; ok "once A sends again, A's old card is gone"
eq "$(as mgr.c@example.com) select jsonb_array_length(public.crew_preview('$A', '$D')->'changes')" 0 "and A has nothing more to send"
qa mgr.c@example.com "select public.crew_send('$B', '$D')" >/dev/null
[ "$(cards)" = "Host B" ] || fail "once B sends, one card: Host B (got '$(cards)')"; ok "once B sends, one card for the day: Host B"
qa mgr.c@example.com "select public.crew_withdraw('$B', '$D')" >/dev/null
[ "$(cards)" = "withdrawn" ] || fail "a withdrawn send still reads as being revised (got '$(cards)')"; ok "a withdrawn send still reads as being revised"

# a note to Standby over a working day and a Saturday
q "insert into crew_notes (board_id, date_from, date_to, body, audience) values ('$A', '$D', '$SAT', 'Gate 3 is closed', 'standby')" >/dev/null
eq "select count(*) from crew_notes n, public.crew_note_people(n.id, '$D') p where p.employee_id = '$S'" 1 "a note to Standby reaches Somchai on a working day"
eq "select count(*) from crew_notes n, public.crew_note_people(n.id, '$SAT') p" 0 "and nobody on the Saturday, when the board is off"
echo "all crew check-up checks passed"
