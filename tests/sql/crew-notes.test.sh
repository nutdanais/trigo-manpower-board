#!/usr/bin/env bash
# migration-2026-12-14 (crew notes) against a throwaway database built from schema.sql.
# Checks: a new database gets it from schema.sql and a re-run of the migration changes nothing; the public key reads
# neither table and calls only the two phone functions; who may write to whom (a Viewer cannot write, an Engineer
# writes to people, a mission's crew, leave and Standby but not to the whole board, a Manager can); who a note
# reaches on a day (named people, the mission's crew worked out each day, leave, Standby, the whole board with a
# loan in, on-call people); the 300 characters and the 14 days; Got it on a must-read note only, and again after
# its words change; only the writer or a Manager changes or withdraws a note, and a withdrawn note leaves the phone;
# the board's read counts; notes 90 days past their last day are deleted.
# Needs a local Postgres (PGHOST/PGPORT/PGUSER as for the other tests/sql scripts). Fixtures are fake.
set -euo pipefail
cd "$(dirname "$0")/../.."
DB=crew_notes_test
export PGOPTIONS='-c client_min_messages=warning'
MIG=supabase/migration-2026-12-14-crew-notes.sql
P="psql -v ON_ERROR_STOP=1 -q -X -At"
fail() { echo "FAIL: $*"; exit 1; }
ok() { echo "ok - $*"; }
q() { $P -d $DB -c "$1"; }
eq() { local got; got="$(q "$1")"; [ "$got" = "$2" ] || fail "$3 (expected '$2', got '$got')"; ok "$3"; }
bash tests/sql/setup-db.sh $DB >/dev/null

eq "select to_regclass('public.crew_notes') is not null and to_regclass('public.crew_note_reads') is not null" t "schema.sql adds the crew notes tables"
$P -d $DB -f $MIG >/dev/null
eq "select count(*) from pg_policies where tablename in ('crew_notes','crew_note_reads')" 2 "a re-run of the migration leaves two read policies"
eq "select string_agg(role_key || ':' || level, ',' order by role_key) from role_permissions where area = 'crewnotewide'" \
   "admin:edit,engineer:none,manager:edit,siteadmin:none,viewer:none" "wider groups: Admin and Manager to begin with"

# ---------- accounts, a board and its people ----------
BRD=10000000-0000-0000-0000-000000000001
OTH=10000000-0000-0000-0000-000000000002
ENG=20000000-0000-0000-0000-000000000001
M1=40000000-0000-0000-0000-000000000001
M2=40000000-0000-0000-0000-000000000002
PM=30000000-0000-0000-0000-000000000001   # permanent, on M1
OC=30000000-0000-0000-0000-000000000002   # on-call, on M1
P2=30000000-0000-0000-0000-000000000003   # permanent, on M2 (another engineer)
LV=30000000-0000-0000-0000-000000000004   # on annual leave
SB=30000000-0000-0000-0000-000000000005   # Standby (nothing placed)
LN=30000000-0000-0000-0000-000000000006   # lent in from the other board, Standby here
q "delete from allowed_email_domains;
   insert into auth.users (id, email) values
   ('00000000-0000-0000-0000-00000000000a', 'eng.a@example.com'), ('00000000-0000-0000-0000-00000000000b', 'eng.b@example.com'),
   ('00000000-0000-0000-0000-00000000000c', 'mgr.c@example.com'), ('00000000-0000-0000-0000-00000000000e', 'viewer.e@example.com');
   update profiles set status = 'active', role_key = 'engineer', display_name = 'Anan.K', phone = '089-000-0001' where email = 'eng.a@example.com';
   update profiles set status = 'active', role_key = 'engineer' where email = 'eng.b@example.com';
   update profiles set status = 'active', role_key = 'manager'  where email = 'mgr.c@example.com';
   update profiles set status = 'active', role_key = 'viewer'   where email = 'viewer.e@example.com';
   insert into boards (id, name, crew_link) values ('$BRD', 'Test board', true), ('$OTH', 'Other board', true);
   insert into engineers (id, name, phone, profile_id) values ('$ENG', 'Anan', '089-000-0001', '00000000-0000-0000-0000-00000000000a');
   insert into engineers (id, name) values ('20000000-0000-0000-0000-000000000002', 'Boon');
   insert into employees (id, name_th, contract, trigo_id, phone, board_id) values
     ('$PM', 'สมศักดิ์ ทดสอบ', 'permanent', 'T1047', null, '$BRD'),
     ('$OC', 'ณัฐพล ทดสอบ', 'oncall', null, '086-551-2390', '$BRD'),
     ('$P2', 'ปรีชา ทดสอบ', 'permanent', 'T2001', null, '$BRD'),
     ('$LV', 'ลา พักร้อน', 'permanent', 'T2002', null, '$BRD'),
     ('$SB', 'สแตนด์ บาย', 'permanent', 'T2003', null, '$BRD'),
     ('$LN', 'ยืม ตัว', 'permanent', 'T3001', null, '$OTH');" >/dev/null
T="$(q "select public.crew_today()")"
D="$(q "select public.crew_today() + 1")"
q "insert into employee_loans (employee_id, from_board_id, to_board_id, start_date, end_date) values ('$LN', '$OTH', '$BRD', '$T', '$D')" >/dev/null 2>&1 \
  || q "insert into employee_loans (employee_id, to_board_id, start_date, end_date) values ('$LN', '$BRD', '$T', '$D')" >/dev/null
q "insert into missions (id, board_id, plan_date, number, host, customer, shift, engineer_id) values
     ('$M1', '$BRD', '$D', 'AMATA.26.0004', 'Host A', 'Wolfen', 'day', '$ENG'),
     ('$M2', '$BRD', '$D', 'AMATA.26.0011', 'Host B', 'Guanghe', 'day', '20000000-0000-0000-0000-000000000002');
   insert into assignments (employee_id, plan_date, mission_id) values ('$PM', '$D', '$M1'), ('$OC', '$D', '$M1'), ('$P2', '$D', '$M2');
   insert into assignments (employee_id, plan_date, zone) values ('$LV', '$D', 'annual');" >/dev/null

as() { local id; id="$(q "select id from auth.users where email = '$1'")"; echo "set request.jwt.claims = '{\"sub\":\"$id\",\"email\":\"$1\"}'; set role authenticated;"; }
qa() { $P -d $DB -c "$(as "$1") $2" 2>&1 || true; }
qn() { $P -d $DB -c "set role anon; $1" 2>&1 || true; }
save() { qa "$1" "select public.crew_note_save($2)"; }

# ---------- the public key ----------
for t in crew_notes crew_note_reads; do
  out="$(qn "select count(*) from $t")"
  echo "$out" | grep -q "permission denied" || fail "the public key cannot read $t (got: $out)"
done
ok "the public key reads neither table"
out="$(qn "select public.crew_note_save(null, '$BRD', '$D', '$D', 'x', false, 'board')")"
echo "$out" | grep -q "permission denied" || fail "the public key cannot write a note (got: $out)"
ok "the public key cannot write a note"
out="$(qn "select public.crew_notes_status('$BRD', '$D')")"
echo "$out" | grep -q "permission denied" || fail "the public key cannot read the board's notes (got: $out)"
ok "the public key cannot read the board's read counts"

# ---------- who may write to whom ----------
out="$(save viewer.e@example.com "null, '$BRD', '$D', '$D', 'Hello', false, 'people', array['$PM']::uuid[]")"
echo "$out" | grep -q "needs Edit on the Board" || fail "a Viewer cannot write a note (got: $out)"
ok "a Viewer cannot write a note"
out="$(save eng.a@example.com "null, '$BRD', '$D', '$D', 'No work on 31 Dec', false, 'board'")"
echo "$out" | grep -q "cannot write a crew note to that group" || fail "an Engineer cannot write to the whole board (got: $out)"
ok "an Engineer cannot write to the whole board"
out="$(save eng.a@example.com "null, '$BRD', '$D', '$D', '$(printf 'ก%.0s' $(seq 1 301))', false, 'standby'")"
echo "$out" | grep -q "at most 300" || fail "a note is at most 300 characters, Thai counted as characters (got: $out)"
ok "a note is at most 300 characters (Thai counted as characters, not bytes)"
out="$(save eng.a@example.com "null, '$BRD', '$D', ('$D'::date + 14), 'Long', false, 'standby'")"
echo "$out" | grep -q "14 days at most" || fail "a note runs 14 days at most (got: $out)"
ok "a note runs 14 days at most"
out="$(save eng.a@example.com "null, '$BRD', '$D', '$D', '   ', false, 'standby'")"
echo "$out" | grep -q "Write the note first" || fail "an empty note is refused (got: $out)"
ok "an empty note is refused"

NM="$(save eng.a@example.com "null, '$BRD', '$D', '$D', 'Gate 3 is closed; use Gate 5', false, 'mission', null, ' amata.26.0004 '")"
NP="$(save eng.a@example.com "null, '$BRD', '$T', '$D', 'Bring your safety-passport card', true, 'people', array['$PM']::uuid[]")"
NL="$(save eng.a@example.com "null, '$BRD', '$D', '$D', 'Send your leave form', false, 'leave'")"
NS="$(save eng.a@example.com "null, '$BRD', '$D', '$D', 'Keep your phone on', false, 'standby'")"
NE="$(save eng.a@example.com "null, '$BRD', '$D', '$D', 'Toolbox meeting 07:45', false, 'engineer', null, null, '$ENG'")"
NB="$(save mgr.c@example.com "null, '$BRD', '$D', '$D', 'No work on 31 Dec', false, 'board'")"
NC="$(save mgr.c@example.com "null, '$BRD', '$D', '$D', 'On-call: send your bank book photo', false, 'contract', null, null, null, 'oncall'")"
for v in "$NM" "$NP" "$NL" "$NS" "$NE" "$NB" "$NC"; do [ ${#v} -eq 36 ] || fail "every allowed note is saved (got: $v)"; done
ok "an Engineer writes to a mission, a person, leave, Standby and their crews; a Manager to the board and on-call staff"
eq "select mission_number from crew_notes where id = '$NM'" "AMATA.26.0004" "the mission number is kept in capitals, trimmed"

# ---------- who a note reaches ----------
eq "select coalesce(string_agg(coalesce(e.trigo_id, e.phone), ',' order by coalesce(e.trigo_id, e.phone)), '') from public.crew_note_people('$NM', '$D') p join employees e on e.id = p.employee_id" "086-551-2390,T1047" "a mission's note reaches its crew, on-call included"
eq "select coalesce(string_agg(e.trigo_id, ',' order by e.trigo_id), '') from public.crew_note_people('$NL', '$D') p join employees e on e.id = p.employee_id" "T2002" "a leave note reaches the people on leave"
eq "select coalesce(string_agg(e.trigo_id, ',' order by e.trigo_id), '') from public.crew_note_people('$NS', '$D') p join employees e on e.id = p.employee_id" "T2003,T3001" "a Standby note reaches the roster with nothing placed, the person on loan included"
eq "select count(*) from public.crew_note_people('$NB', '$D')" 6 "a board note reaches the whole roster that day, with the loan"
eq "select count(*) from public.crew_note_people('$NE', '$D')" 2 "an engineer's note reaches only that engineer's crews"
eq "select count(*) from public.crew_note_people('$NC', '$D')" 1 "an on-call note reaches the on-call person"
eq "select count(*) from public.crew_note_people('$NM', '$T')" 0 "a note reaches no one outside its days"

# ---------- the phone ----------
qa mgr.c@example.com "select public.crew_set_pin('$BRD', '4821')" >/dev/null
TOK="$(qn "select public.crew_sign_in('T1047', '4821', 'dev-a')->>'token'")"
TSB="$(qn "select public.crew_sign_in('T2003', '4821', 'dev-b')->>'token'")"
[ ${#TOK} -eq 64 ] && [ ${#TSB} -eq 64 ] || fail "two people sign in"
eq "select string_agg(x->>'body', ' | ' order by x->>'body') from jsonb_array_elements(public.crew_notes_for('$TOK')->'notes') x" \
   "Bring your safety-passport card | Gate 3 is closed; use Gate 5 | No work on 31 Dec | Toolbox meeting 07:45" "Somsak sees his own note, his mission's, his engineer's and the board's"
eq "select public.crew_notes_for('$TOK')->'notes'->0->>'must_read'" true "a must-read note comes first"
eq "select public.crew_notes_for('$TOK')->'notes'->0->'days'" "[\"$T\", \"$D\"]" "a note lists the days it reaches him"
eq "select public.crew_notes_for('$TOK')->'notes'->0->'author'->>'name'" "Anan.K" "the note carries the writer's name"
eq "select public.crew_notes_for('$TOK')->'notes'->0->'author'->>'phone'" "089-000-0001" "and their phone, for the call button"
eq "select string_agg(x->>'body', ' | ' order by x->>'body') from jsonb_array_elements(public.crew_notes_for('$TSB')->'notes') x" \
   "Keep your phone on | No work on 31 Dec" "the Standby person sees the Standby and board notes only"
eq "select count(*) from crew_note_reads where employee_id = '$PM' and kind = 'open'" 4 "opening logs each note once"
q "select public.crew_notes_for('$TOK')" >/dev/null
eq "select count(*) from crew_note_reads where employee_id = '$PM' and kind = 'open'" 4 "opening again logs nothing new"
eq "select public.crew_notes_for('nonsense')->>'error'" signedout "an unknown key is signed out"

# a person moved onto the mission after the note was written gets it; one moved off loses it
q "insert into assignments (employee_id, plan_date, mission_id) values ('$SB', '$D', '$M1')" >/dev/null
eq "select count(*) from jsonb_array_elements(public.crew_notes_for('$TSB')->'notes') x where x->>'id' = '$NM'" 1 "someone moved onto the mission later gets its note"
eq "select count(*) from jsonb_array_elements(public.crew_notes_for('$TSB')->'notes') x where x->>'id' = '$NS'" 0 "and no longer gets the Standby note"
q "delete from assignments where employee_id = '$SB' and plan_date = '$D'" >/dev/null

# ---------- must read: Got it ----------
eq "select public.crew_note_confirm('$TOK', '$NM')->>'error'" nothing "Got it is refused on a note that is not must-read"
eq "select public.crew_note_confirm('$TSB', '$NP')->>'error'" nothing "Got it is refused on someone else's note"
eq "select public.crew_note_confirm('$TOK', '$NP')->>'ok'" true "Got it on his must-read note"
eq "select (public.crew_notes_for('$TOK')->'notes'->0->>'confirmed_at') is not null" t "the phone shows that he pressed Got it"
eq "$(as viewer.e@example.com) select (x->'people'->0->>'confirmed_at') is not null from jsonb_array_elements(public.crew_notes_status('$BRD', '$D')) x where x->>'id' = '$NP'" t "a Viewer sees on the board that he read it"
save eng.a@example.com "'$NP', '$BRD', '$T', '$D', 'Bring your safety-passport card and ID', true, 'people', array['$PM']::uuid[]" >/dev/null
eq "select (public.crew_notes_for('$TOK')->'notes'->0->>'confirmed_at') is null" t "changing the words of a must-read note asks for Got it again"
eq "select (public.crew_notes_for('$TOK')->'notes'->0->>'edited_at') is not null" t "and the slip says it was edited"

# ---------- who changes or withdraws ----------
out="$(save eng.b@example.com "'$NM', '$BRD', '$D', '$D', 'Changed by someone else', false, 'mission', null, 'AMATA.26.0004'")"
echo "$out" | grep -q "Only the person who wrote" || fail "another Engineer cannot change the note (got: $out)"
ok "another Engineer cannot change someone else's note"
out="$(qa eng.b@example.com "select public.crew_note_withdraw('$NM')")"
echo "$out" | grep -q "Only the person who wrote" || fail "another Engineer cannot withdraw the note (got: $out)"
ok "another Engineer cannot withdraw it"
out="$(save eng.a@example.com "'$NB', '$BRD', '$D', '$D', 'Changed', false, 'board'")"
echo "$out" | grep -q "cannot write a crew note to that group\|Only the person who wrote" || fail "an Engineer cannot change a board note (got: $out)"
ok "an Engineer cannot change a board note"
eq "$(as eng.a@example.com) select string_agg((x->>'can_edit'), ',' order by x->>'created_at') from jsonb_array_elements(public.crew_notes_status('$BRD', '$D')) x where x->>'id' in ('$NM', '$NB')" "true,false" "the board tells the writer which notes they may change"
qa mgr.c@example.com "select public.crew_note_withdraw('$NM')" >/dev/null
eq "select count(*) from jsonb_array_elements(public.crew_notes_for('$TOK')->'notes') x where x->>'id' = '$NM'" 0 "a Manager withdraws it and it leaves the phone"
eq "$(as viewer.e@example.com) select count(*) from jsonb_array_elements(public.crew_notes_status('$BRD', '$D')) x where x->>'id' = '$NM'" 0 "and the board's list"
eq "$(as viewer.e@example.com) select x->>'body' from jsonb_array_elements(public.crew_notes_status('$BRD', '$D')) x where x->>'id' = '$NL'" "Send your leave form" "the board lists the day's notes"
eq "$(as viewer.e@example.com) select jsonb_array_length(x->'people') from jsonb_array_elements(public.crew_notes_status('$BRD', '$D')) x where x->>'id' = '$NB'" 6 "with who each reaches that day"

# ---------- the switch, and keeping ----------
q "update boards set crew_link = false where id = '$BRD'" >/dev/null
eq "select public.crew_notes_for('$TOK')->>'error'" off "with the crew link off the phone gets no notes"
q "update boards set crew_link = true where id = '$BRD'" >/dev/null
q "insert into crew_notes (board_id, date_from, date_to, body, audience) values ('$BRD', '$T'::date - 120, '$T'::date - 110, 'Old', 'board')" >/dev/null
save eng.a@example.com "null, '$BRD', '$D', '$D', 'Fresh', false, 'standby'" >/dev/null
eq "select count(*) from crew_notes where body = 'Old'" 0 "notes 90 days past their last day are deleted when a note is saved"
out="$(save eng.a@example.com "null, '$BRD', ('$T'::date - 3), ('$T'::date - 1), 'Past', false, 'standby'")"
echo "$out" | grep -q "last day has passed" || fail "a note for days gone by is refused (got: $out)"
ok "a note for days gone by is refused"

echo "all crew notes checks passed"
