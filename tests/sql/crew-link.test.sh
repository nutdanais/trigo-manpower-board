#!/usr/bin/env bash
# migration-2026-12-02b (the crew mission link) against a throwaway database built from schema.sql.
# Checks: a new database gets it from schema.sql and a re-run of the migration changes nothing; the
# public key reads no crew table and calls only the three crew functions; sign-in with a TRIGO ID or
# a mobile number and the board's PIN, a wrong PIN never says which part was wrong, and the try limit
# locks a browser after 5; one person per browser; a card holds only that person's mission, and an
# on-call card has no customer and no other names; send numbering, a 'major' change (asks to confirm)
# and a 'minor' one (a remark, quiet), Got it only on a major change; withdraw; the two PIN change
# modes; Clear phone and deactivating; a Viewer cannot send, see the PIN or clear a phone.
# Needs a local Postgres (PGHOST/PGPORT/PGUSER as for the other tests/sql scripts). Fixtures are fake.
set -euo pipefail
cd "$(dirname "$0")/../.."
DB=crew_link_test
export PGOPTIONS='-c client_min_messages=warning'
MIG=supabase/migration-2026-12-02b-crew-link.sql
P="psql -v ON_ERROR_STOP=1 -q -X -At"
fail() { echo "FAIL: $*"; exit 1; }
ok() { echo "ok - $*"; }
q() { $P -d $DB -c "$1"; }
eq() { local got; got="$(q "$1")"; [ "$got" = "$2" ] || fail "$3 (expected '$2', got '$got')"; ok "$3"; }
bash tests/sql/setup-db.sh $DB >/dev/null

eq "select to_regclass('public.crew_sends') is not null and to_regclass('public.crew_cards') is not null" t "schema.sql adds the crew tables"
$P -d $DB -f $MIG >/dev/null
eq "select count(*) from pg_policies where tablename in ('crew_sends','crew_views')" 2 "a re-run of the migration leaves two read policies"

# ---------- accounts, a board and its people ----------
BRD=10000000-0000-0000-0000-000000000001
OTH=10000000-0000-0000-0000-000000000002
PM=30000000-0000-0000-0000-000000000001   # permanent, T1047
OC=30000000-0000-0000-0000-000000000002   # on-call, no TRIGO ID
P2=30000000-0000-0000-0000-000000000003   # permanent, same mission
NO=30000000-0000-0000-0000-000000000004   # no ID, no phone
LN=30000000-0000-0000-0000-000000000005   # lent in from the other board
q "delete from allowed_email_domains;
   insert into auth.users (id, email) values
   ('00000000-0000-0000-0000-00000000000c', 'mgr.c@example.com'), ('00000000-0000-0000-0000-00000000000e', 'viewer.e@example.com');
   update profiles set status = 'active', role_key = 'manager' where email = 'mgr.c@example.com';
   update profiles set status = 'active', role_key = 'viewer'  where email = 'viewer.e@example.com';
   insert into boards (id, name, crew_link) values ('$BRD', 'Test board', true), ('$OTH', 'Other board', false);
   insert into engineers (id, name, phone) values ('20000000-0000-0000-0000-000000000001', 'Eng.K', '089-000-0001');
   insert into hosts (name, location, note) values ('Host A', 'Amata City', 'Hard hat');
   insert into employees (id, name_th, name_en, contract, trigo_id, phone, board_id) values
     ('$PM', 'สมศักดิ์ ทดสอบ', 'Somsak Test', 'permanent', 'T1047', '086-551-0001', '$BRD'),
     ('$OC', 'ณัฐพล ทดสอบ', 'Nattaphon Test', 'oncall', null, '086-551-2390', '$BRD'),
     ('$P2', 'ปรีชา ทดสอบ', null, 'permanent', 'T2001', null, '$BRD'),
     ('$NO', 'ไม่มี รหัส', null, 'permanent', null, null, '$BRD'),
     ('$LN', 'ยืม ตัว', null, 'permanent', 'T3001', null, '$OTH');" >/dev/null
D="$(q "select public.crew_today() + 1")"
q "insert into employee_loans (employee_id, from_board_id, to_board_id, start_date, end_date) values ('$LN', '$OTH', '$BRD', '$D', '$D')" >/dev/null 2>&1 \
  || q "insert into employee_loans (employee_id, to_board_id, start_date, end_date) values ('$LN', '$BRD', '$D', '$D')" >/dev/null
q "insert into missions (id, board_id, plan_date, number, host, customer, shift, start_time, end_time, ppe, remark, engineer_id) values
     ('40000000-0000-0000-0000-000000000001', '$BRD', '$D', 'AMATA.26.0004', 'Host A', 'Wolfen Electric', 'night', '20:00', '05:00', 'Safety shoes', 'Men 4', '20000000-0000-0000-0000-000000000001');
   insert into assignments (employee_id, plan_date, mission_id) values ('$PM', '$D', '40000000-0000-0000-0000-000000000001'),
     ('$OC', '$D', '40000000-0000-0000-0000-000000000001'), ('$P2', '$D', '40000000-0000-0000-0000-000000000001');
   update missions set lead_employee_id = '$P2' where id = '40000000-0000-0000-0000-000000000001';
   insert into assignments (employee_id, plan_date, zone) values ('$NO', '$D', 'annual');" >/dev/null

as() { local id; id="$(q "select id from auth.users where email = '$1'")"; echo "set request.jwt.claims = '{\"sub\":\"$id\",\"email\":\"$1\"}'; set role authenticated;"; }
qa() { $P -d $DB -c "$(as "$1") $2" 2>&1 || true; }
qn() { $P -d $DB -c "set role anon; $1" 2>&1 || true; }

# ---------- the public key ----------
for t in crew_board_pins crew_phones crew_attempts crew_sends crew_cards crew_views; do
  out="$(qn "select count(*) from $t")"
  echo "$out" | grep -q "permission denied" || fail "the public key cannot read $t (got: $out)"
done
ok "the public key reads no crew table"
out="$(qn "select public.crew_send('$BRD', '$D')")"
echo "$out" | grep -q "permission denied" || fail "the public key cannot call crew_send (got: $out)"
ok "the public key cannot call a planner function"

# ---------- planners: PIN and send ----------
out="$(qa viewer.e@example.com "select public.crew_set_pin('$BRD', '4821')")"
echo "$out" | grep -q "needs Edit" || fail "a Viewer cannot set the PIN (got: $out)"
ok "a Viewer cannot set the PIN"
out="$(qa mgr.c@example.com "select public.crew_send('$BRD', '$D')")"
echo "$out" | grep -q "Set the board PIN" || fail "sending needs a PIN first (got: $out)"
ok "sending needs a PIN first"
out="$(qa mgr.c@example.com "select public.crew_set_pin('$BRD', '1234')")"
echo "$out" | grep -q "too easy" || fail "1234 is refused (got: $out)"
ok "an easy PIN is refused"
qa mgr.c@example.com "select public.crew_set_pin('$BRD', '4821')" >/dev/null
eq "$(as mgr.c@example.com) select public.crew_pin('$BRD')" 4821 "a Manager sees the PIN"
out="$(qa viewer.e@example.com "select public.crew_pin('$BRD')")"
echo "$out" | grep -q "needs Edit" || fail "a Viewer cannot see the PIN (got: $out)"
ok "a Viewer cannot see the PIN"
eq "$(as mgr.c@example.com) select (public.crew_preview('$BRD', '$D')->'counts')::text" '{"none": 1, "leave": 1, "total": 5, "mission": 3}' "the preview counts the day (the person on loan is on Standby)"
eq "$(as mgr.c@example.com) select string_agg(x->>'why', ',' order by x->>'why') from jsonb_array_elements(public.crew_preview('$BRD', '$D')->'cannot') x" "no_id,other_board" "who cannot sign in: no ID or phone, and lent from a board without the link"
eq "$(as mgr.c@example.com) select public.crew_send('$BRD', '$D')->>'seq'" 1 "the first send is number 1"

# ---------- crew: sign in ----------
out="$(qn "select public.crew_sign_in('T1047', '0000', 'dev-a')")"
echo "$out" | grep -q '"error": "nomatch"' || fail "a wrong PIN is refused (got: $out)"
out2="$(qn "select public.crew_sign_in('T9999', '4821', 'dev-a')")"
[ "$(echo "$out2" | sed 's/"left": [0-9]*//')" = "$(echo "$out" | sed 's/"left": [0-9]*//')" ] || fail "an unknown ID answers the same as a wrong PIN"
ok "a wrong PIN and an unknown ID get the same answer"
TOK="$(qn "select public.crew_sign_in('t-1047', '4821', 'dev-b')->>'token'")"
[ ${#TOK} -eq 64 ] || fail "signing in with a TRIGO ID typed loosely gives a key (got: $TOK)"
ok "signing in with t-1047 and the PIN gives a 64-character key"
eq "select count(*) from crew_phones where token_hash = '$TOK'" 0 "the key itself is not stored, only its hash"
TOC="$(qn "select public.crew_sign_in('+66 86 551 2390', '4821', 'dev-c')->>'token'")"
[ ${#TOC} -eq 64 ] || fail "an on-call person signs in with their mobile number (got: $TOC)"
ok "an on-call person signs in with their mobile number in +66 form"
out="$(qn "select public.crew_sign_in('T2001', '4821', 'dev-b', '$TOK')")"
echo "$out" | grep -q '"error": "taken"' || fail "a browser set up for one person cannot sign in as another (got: $out)"
ok "one person per browser: a set-up browser cannot sign in as someone else"
for i in 1 2 3 4 5; do qn "select public.crew_sign_in('T1047', '1111', 'dev-x')" >/dev/null; done
out="$(qn "select public.crew_sign_in('T1047', '4821', 'dev-x')")"
echo "$out" | grep -q '"error": "locked"' || fail "5 wrong tries lock that browser, even with the right PIN (got: $out)"
ok "5 wrong tries lock the browser for 15 minutes"
out="$(qn "select public.crew_sign_in('T3001', '4821', 'dev-d')")"
echo "$out" | grep -q '"error": "nomatch"' || fail "someone lent in uses their own board's PIN (got: $out)"
ok "someone lent in cannot sign in with this board's PIN"

# ---------- crew: the cards ----------
eq "select jsonb_array_length(public.crew_cards_for('$TOK')->'cards')" 1 "a person gets one card for the day"
eq "select public.crew_cards_for('$TOK')->'cards'->0->'card'->>'host'" "Host A" "the card holds their host"
eq "select public.crew_cards_for('$TOK')->'cards'->0->'card'->>'ppe'" "Hard hat + Safety shoes" "PPE is the host's note and the mission's"
eq "select public.crew_cards_for('$TOK')->'cards'->0->'card'->>'customer'" "Wolfen Electric" "a permanent card shows the customer"
eq "select jsonb_array_length(public.crew_cards_for('$TOK')->'cards'->0->'card'->'crew')" 2 "a permanent card lists the other crew members"
eq "select public.crew_cards_for('$TOC')->'cards'->0->'card'->>'customer' is null" t "an on-call card has no customer"
eq "select public.crew_cards_for('$TOC')->'cards'->0->'card'->'crew' = 'null'::jsonb" t "an on-call card has no names but the Leader's"
eq "select public.crew_cards_for('$TOC')->'cards'->0->'card'->>'crew_count'" 3 "an on-call card has the crew count"
eq "select public.crew_cards_for('$TOC')->'cards'->0->'card'->'leader'->>'th'" "ปรีชา ทดสอบ" "the Leader's name is on the card"
eq "select count(*) from crew_views where employee_id = '$PM' and kind = 'open'" 1 "opening is logged once per send"
eq "select public.crew_cards_for('nonsense')->>'error'" signedout "an unknown key is signed out"

# ---------- a re-send: major, minor, Got it ----------
q "update missions set remark = 'Men 5' where id = '40000000-0000-0000-0000-000000000001'" >/dev/null
q "insert into missions (id, board_id, plan_date, number, host, customer, shift) values ('40000000-0000-0000-0000-000000000002', '$BRD', '$D', 'AMATA.26.0011', 'Host B', 'Guanghe', 'day');
   update assignments set mission_id = '40000000-0000-0000-0000-000000000002' where employee_id = '$PM' and plan_date = '$D'" >/dev/null
eq "$(as mgr.c@example.com) select string_agg((x->>'change'), ',' order by x->>'change') from jsonb_array_elements(public.crew_preview('$BRD', '$D')->'changes') x" "major,minor,minor" "the preview: Somsak's move is major, the others' remark is minor"
eq "$(as mgr.c@example.com) select public.crew_send('$BRD', '$D')->>'seq'" 2 "the second send is number 2"
eq "select public.crew_cards_for('$TOK')->'cards'->0->>'change'" major "Somsak's card is marked major"
eq "select public.crew_cards_for('$TOK')->'cards'->0->'was'->>'host'" "Host A" "and says where he was before"
eq "select public.crew_cards_for('$TOC')->'cards'->0->>'change'" minor "the on-call card is a quiet update"
S2="$(q "select id from crew_sends where board_id = '$BRD' and plan_date = '$D' and seq = 2")"
eq "select public.crew_confirm('$TOC', '$S2')->>'error'" nothing "Got it is refused on a quiet update"
eq "select public.crew_confirm('$TOK', '$S2')->>'ok'" true "Got it on a major change"
eq "$(as viewer.e@example.com) select (x->>'confirmed_at') is not null from jsonb_array_elements(public.crew_status('$BRD', '$D')->'people') x where x->>'employee_id' = '$PM'" t "a Viewer sees on the steps that he confirmed"
eq "$(as viewer.e@example.com) select (x->>'opened_at') is not null from jsonb_array_elements(public.crew_status('$BRD', '$D')->'people') x where x->>'employee_id' = '$P2'" f "and that the Leader has not opened it"

eq "$(as viewer.e@example.com) select string_agg((x->>'seq') || ':' || (x->>'people') || ':' || (x->>'major'), ',' order by (x->>'seq')::int) from jsonb_array_elements(public.crew_status('$BRD', '$D')->'sends') x" "1:5:0,2:5:1" "the status lists every send, with its people and changes (the Sent timeline)"
eq "select column_name from information_schema.columns where table_name = 'boards' and column_name like 'crew_message%' order by 1" "crew_message
crew_message_again" "boards keep a group message per board"

# ---------- withdraw ----------
qa mgr.c@example.com "select public.crew_withdraw('$BRD', '$D')" >/dev/null
eq "select public.crew_cards_for('$TOK')->'cards'->0->>'withdrawn'" true "after Withdraw the crew sees the plan as being revised"
eq "select public.crew_cards_for('$TOK')->'cards'->0->'card' = 'null'::jsonb" t "and no card"
qa mgr.c@example.com "select public.crew_send('$BRD', '$D')" >/dev/null
eq "select public.crew_cards_for('$TOK')->'cards'->0->>'withdrawn'" false "the next send shows the card again"

# ---------- PIN changes, Clear phone, deactivating ----------
qa mgr.c@example.com "select public.crew_set_pin('$BRD', '5039', false)" >/dev/null
eq "select public.crew_cards_for('$TOK')->>'error' is null" t "a routine PIN change keeps set-up phones working"
qa mgr.c@example.com "select public.crew_set_pin('$BRD', '6142', true)" >/dev/null
eq "select public.crew_cards_for('$TOK')->>'error'" pinchanged "signing every phone out asks for the new PIN"
TOK="$(qn "select public.crew_sign_in('T1047', '6142', 'dev-b', '$TOK')->>'token'")"
eq "$(as mgr.c@example.com) select (x->>'phones') from jsonb_array_elements(public.crew_status('$BRD', '$D')->'people') x where x->>'employee_id' = '$PM'" 1 "signing in again counts one phone, not the old key as well"
out="$(qa viewer.e@example.com "select public.crew_clear_phone('$PM')")"
echo "$out" | grep -q "needs Edit" || fail "a Viewer cannot clear a phone (got: $out)"
ok "a Viewer cannot clear a phone"
eq "$(as mgr.c@example.com) select public.crew_clear_phone('$PM')" 1 "a Manager clears Somsak's phone"
eq "select public.crew_cards_for('$TOK')->>'error'" signedout "a cleared phone is signed out"
TOC="$(qn "select public.crew_sign_in('0865512390', '6142', 'dev-c')->>'token'")"
q "update employees set active = false, deactivated_on = public.crew_today() where id = '$OC'" >/dev/null
eq "select public.crew_cards_for('$TOC')->>'error'" signedout "deactivating someone signs their phones out"
out="$(qn "select public.crew_sign_in('0865512390', '6142', 'dev-e')")"
echo "$out" | grep -q '"error": "nomatch"' || fail "someone deactivated cannot sign in (got: $out)"
ok "someone deactivated cannot sign in"

# ---------- Settings -> Crew link (app_settings) ----------
q "insert into app_settings (key, value) values ('crew_tries_browser', '2') on conflict (key) do update set value = excluded.value" >/dev/null
for i in 1 2; do qn "select public.crew_sign_in('T2001', '1111', 'dev-s')" >/dev/null; done
out="$(qn "select public.crew_sign_in('T2001', '6142', 'dev-s')")"
echo "$out" | grep -q '"error": "locked"' || fail "the try limit follows Settings (got: $out)"
ok "the try limit follows Settings: 2 wrong tries lock the browser"
q "delete from app_settings where key = 'crew_tries_browser'" >/dev/null
TS="$(qn "select public.crew_sign_in('T2001', '6142', 'dev-t')->>'token'")"
q "update crew_phones set last_used_at = now() - interval '31 days' where token_hash = public.crew_hash('$TS')" >/dev/null
eq "select public.crew_cards_for('$TS')->>'error'" signedout "a phone unused for 31 days is signed out (30 days by default)"
q "insert into app_settings (key, value) values ('crew_session_days', '60') on conflict (key) do update set value = excluded.value" >/dev/null
eq "select public.crew_cards_for('$TS')->>'error' is null" t "with 60 days in Settings the same phone is still signed in"
q "insert into employees (id, name_th, contract, phone, board_id) values ('30000000-0000-0000-0000-000000000006', 'ออนคอล สอง', 'oncall', '089-123-4567', '$BRD');
   insert into assignments (employee_id, plan_date, mission_id) values ('30000000-0000-0000-0000-000000000006', '$D', '40000000-0000-0000-0000-000000000001');
   insert into app_settings (key, value) values ('crew_oc_customer', '1'), ('crew_oc_number', '0') on conflict (key) do update set value = excluded.value" >/dev/null
qa mgr.c@example.com "select public.crew_send('$BRD', '$D')" >/dev/null
TO2="$(qn "select public.crew_sign_in('0891234567', '6142', 'dev-u')->>'token'")"
eq "select public.crew_cards_for('$TO2')->'cards'->0->'card'->>'customer'" "Wolfen Electric" "Settings can show the customer on on-call cards"
eq "select public.crew_cards_for('$TO2')->'cards'->0->'card'->>'number' is null" t "and leave out the mission number"
eq "select public.crew_cards_for('$TO2')->'cards'->0->'card'->'crew' = 'null'::jsonb" t "the crew names stay left out while that box is off"

# ---------- the switch ----------
q "update boards set crew_link = false where id = '$BRD'" >/dev/null
TOK2="$(qn "select public.crew_sign_in('T2001', '6142', 'dev-f')")"
echo "$TOK2" | grep -q '"error": "off"' || fail "with the link off the page says it is not in use (got: $TOK2)"
ok "with the link off, sign-in says it is not in use"
out="$(qa mgr.c@example.com "select public.crew_send('$BRD', '$D')")"
echo "$out" | grep -q "crew link is off" || fail "with the link off, nothing can be sent (got: $out)"
ok "with the link off, nothing can be sent"

echo "all crew link checks passed"
