#!/usr/bin/env bash
# migration-2026-12-11 (the monthly suffix of a mission) against a throwaway database built from schema.sql.
# Checks: a new database gets everything from schema.sql; on an older database the migration adds the table and the functions
# and a re-run changes nothing; the suffix letters (AA, AB ... AZ, BA); starting a suffix (the one in force ends the day
# before, a mid-month one, a first one typed from Etraq, the refusals); the monthly routine (continue, close at month end,
# a mission that opens later in the month, all or nothing, a second run adds nothing); closing and reopening a mission;
# a new-year number (the old suffix ends, the new number starts at AA), a corrected number and a merged number; and who may
# read and change the periods (everybody reads, Admin, Manager and Site Admin change).
# Needs a local Postgres (PGHOST/PGPORT/PGUSER as for the other tests/sql scripts). Fixtures are fake.
set -euo pipefail
cd "$(dirname "$0")/../.."
DB=mission_suffix_test
export PGOPTIONS='-c client_min_messages=warning'
MIG=supabase/migration-2026-12-11-mission-suffix.sql
P="psql -v ON_ERROR_STOP=1 -q -X -At"
fail() { echo "FAIL: $*"; exit 1; }
ok() { echo "ok - $*"; }
q() { $P -d $DB -c "$1"; }
eq() { local got; got="$(q "$1")"; [ "$got" = "$2" ] || fail "$3 (expected '$2', got '$got')"; ok "$3"; }
refused() { if q "$1" >/dev/null 2>&1; then fail "$2 (was accepted)"; fi; ok "$2"; }
bash tests/sql/setup-db.sh $DB >/dev/null

eq "select to_regclass('public.mission_suffixes') is not null" t "schema.sql adds mission_suffixes"
eq "select count(*) from pg_proc where proname in ('next_mission_suffix', 'start_mission_suffix', 'start_monthly_suffixes')" 3 "and the three functions"
eq "select count(*) from pg_trigger where tgname in ('mission_suffix_follow_status', 'mission_suffix_follow_number')" 2 "and the two triggers"

# ---------- an older database: no suffixes yet ----------
q "drop trigger mission_suffix_follow_number on mission_number_history; drop trigger mission_suffix_follow_status on mission_register;
   drop function public.mission_suffix_follow_number(); drop function public.mission_suffix_follow_status();
   drop function public.start_monthly_suffixes(date, jsonb); drop function public.start_mission_suffix(text, date, text, text);
   drop function public.next_mission_suffix(text); drop table mission_suffixes;" >/dev/null
$P -d $DB -f $MIG >/dev/null
eq "select to_regclass('public.mission_suffixes') is not null and (select count(*) from pg_proc where proname like '%suffix%') = 5" t "the migration adds the table, the functions and the triggers to an older database"
$P -d $DB -f $MIG >/dev/null
eq "select count(*) from mission_suffixes" 0 "a re-run changes nothing"

# ---------- the suffix letters ----------
eq "select public.next_mission_suffix(null) || public.next_mission_suffix('AA') || public.next_mission_suffix('AY') || public.next_mission_suffix('AZ') || public.next_mission_suffix('BA') || public.next_mission_suffix('YZ')" "AAABAZBABBZA" "AA, then AB ... AZ, then BA, and YZ goes to ZA"
refused "select public.next_mission_suffix('ZZ')" "there is nothing after ZZ"
refused "select public.next_mission_suffix('ab')" "a suffix is two capital letters"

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
ADM=admin.e@example.com
call() { qa $ADM "select $1" | tail -1; }
refusedcall() { case "$(qa $ADM "select $1")" in *ERROR*) ok "$2";; *) fail "$2 (was accepted)";; esac; }

B1=10000000-0000-0000-0000-000000000001
q "insert into boards (id, name) values ('$B1', 'Board One');
   insert into missions (board_id, plan_date, number, host, customer, shift) values
   ('$B1', '2026-10-05', 'TSTTH.26.0005', 'Host A', 'Cust A', 'day'), ('$B1', '2026-10-05', 'TSTTH.26.0005', 'Host A', 'Cust A', 'night'),
   ('$B1', '2026-10-06', 'TSTTH.26.0006', 'Host B', 'Cust B', 'day'),
   ('$B1', '2026-10-07', 'TSTTH.26.0007', 'Host C', 'Cust C', 'day'),
   ('$B1', '2026-10-08', 'TSTTH.26.0008', 'Host D', 'Cust D', 'day'),
   ('$B1', '2026-12-20', 'TSTTH.26.0009', 'Host E', 'Cust E', 'day');" >/dev/null

# ---------- starting a suffix ----------
[ "$(call "public.start_mission_suffix('TSTTH.26.0005', '2026-10-01')")" = "AA" ] && ok "the first suffix of a mission is AA" || fail "the first suffix was not AA"
[ "$(call "public.start_mission_suffix('TSTTH.26.0005', '2026-11-01')")" = "AB" ] && ok "the next one is AB" || fail "the next one was not AB"
eq "select suffix || ' ' || ends_on from mission_suffixes where number = 'TSTTH.26.0005' and suffix = 'AA'" "AA 2026-10-31" "the one in force ends the day before the new one starts"
eq "select month from mission_suffixes where number = 'TSTTH.26.0005' and suffix = 'AB'" 2026-11-01 "the month is the first of the month it starts in"
eq "select count(*) from mission_suffixes where number = 'TSTTH.26.0005' and ends_on is null" 1 "one suffix is in force"
# in the middle of a month, with its reason
[ "$(call "public.start_mission_suffix('TSTTH.26.0005', '2026-11-16', 'New PO')")" = "AC" ] && ok "a suffix can start in the middle of a month" || fail "mid-month suffix"
eq "select ends_on::text || '|' || (select reason from mission_suffixes where suffix = 'AC' and number = 'TSTTH.26.0005') from mission_suffixes where number = 'TSTTH.26.0005' and suffix = 'AB'" "2026-11-15|New PO" "the one before ends the day before, and the reason is kept"
eq "select month from mission_suffixes where number = 'TSTTH.26.0005' and suffix = 'AC'" 2026-11-01 "the mid-month suffix is still in November"
refusedcall "public.start_mission_suffix('TSTTH.26.0005', '2026-11-16')" "a new suffix cannot start on or before the day the one in force started"
refusedcall "public.start_mission_suffix('TSTTH.26.0005', '2026-11-10')" "nor before it"
refusedcall "public.start_mission_suffix('TSTTH.26.0005', null)" "it needs a date"
refusedcall "public.start_mission_suffix('NOPE.26.0001', '2026-11-16')" "a mission that is not on the Missions list has no suffix"
refusedcall "public.start_mission_suffix('TSTTH.26.0005', '2026-12-01', null, 'AB')" "a typed suffix must come after the last one"
refusedcall "public.start_mission_suffix('TSTTH.26.0005', '2026-12-01', null, 'a1')" "and be two capital letters"
# a mission that already has a suffix in Etraq: the first one is typed
[ "$(call "public.start_mission_suffix('TSTTH.26.0006', '2026-10-01', null, 'AF')")" = "AF" ] && ok "a first suffix can be typed from Etraq" || fail "typed first suffix"
[ "$(call "public.start_mission_suffix('TSTTH.26.0006', '2026-11-01')")" = "AG" ] && ok "and the next one follows it" || fail "next after typed"
refused "insert into mission_suffixes (number, suffix, month, starts_on) values ('TSTTH.26.0006', 'AH', '2026-12-01', '2026-12-01')" "a second suffix cannot be in force at the same time"
refused "insert into mission_suffixes (number, suffix, month, starts_on, ends_on) values ('TSTTH.26.0006', 'AH', '2026-12-01', '2026-12-05', '2026-12-01')" "a suffix does not end before it starts"
refused "insert into mission_suffixes (number, suffix, month, starts_on, ends_on) values ('TSTTH.26.0006', 'AH', '2026-12-15', '2026-12-15', '2026-12-31')" "the month is a first of the month"
refused "insert into mission_suffixes (number, suffix, month, starts_on, ends_on) values ('TSTTH.26.0006', 'AG', '2026-12-01', '2026-12-01', '2026-12-31')" "a suffix is used once for a mission"
refused "update mission_suffixes set plan = 'later' where suffix = 'AG'" "the plan is Continue or Close"

# ---------- the monthly routine ----------
# TSTTH.26.0005 (AC, from 16 Nov), TSTTH.26.0006 (AG, from 1 Nov), 0007 and 0008 have none, 0009 opens on 20 Dec
R1="call \"public.start_monthly_suffixes('2026-12-01', '[{\\\"number\\\":\\\"TSTTH.26.0005\\\"},{\\\"number\\\":\\\"TSTTH.26.0006\\\",\\\"plan\\\":\\\"continue\\\"},{\\\"number\\\":\\\"TSTTH.26.0007\\\"},{\\\"number\\\":\\\"TSTTH.26.0009\\\"}]'::jsonb)\""
[ "$(eval $R1)" = '{"closed": 0, "started": 4}' ] && ok "December: four missions continue" || fail "December start gave $(eval $R1)"
eq "select suffix || ' ' || starts_on from mission_suffixes where number = 'TSTTH.26.0005' and ends_on is null" "AD 2026-12-01" "a mission with suffixes gets the next one from the 1st"
eq "select suffix || ' ' || ends_on from mission_suffixes where number = 'TSTTH.26.0005' and suffix = 'AC'" "AC 2026-11-30" "and the one before ends on the last day of November"
eq "select suffix || ' ' || starts_on from mission_suffixes where number = 'TSTTH.26.0007' and ends_on is null" "AA 2026-12-01" "a mission with none starts at AA"
eq "select suffix || ' ' || starts_on from mission_suffixes where number = 'TSTTH.26.0009' and ends_on is null" "AA 2026-12-20" "a mission that opens later in the month starts on its first day"
[ "$(eval $R1)" = '{"closed": 0, "started": 0}' ] && ok "a second run adds nothing" || fail "second run"
# a mission that opens next month is not due this month
q "insert into missions (board_id, plan_date, number, host, customer, shift) values ('$B1', '2027-01-12', 'TSTTH.27.0001', 'Host F', 'Cust F', 'day')" >/dev/null
[ "$(call "public.start_monthly_suffixes('2026-12-01', '[{\"number\":\"TSTTH.27.0001\"}]'::jsonb)")" = '{"closed": 0, "started": 0}' ] && ok "a mission that opens next month is not due in December" || fail "not-due mission"
# all or nothing
refusedcall "public.start_monthly_suffixes('2027-01-01', '[{\"number\":\"TSTTH.26.0007\"},{\"number\":\"NOPE.26.0001\"}]'::jsonb)" "a list with a mission that is not open is refused"
eq "select count(*) from mission_suffixes where number = 'TSTTH.26.0007'" 1 "and the good one in it did not start either"
refusedcall "public.start_monthly_suffixes('2027-01-01', '[{\"number\":\"TSTTH.26.0007\",\"plan\":\"close\"}]'::jsonb)" "closing at month end needs the last working day"
refusedcall "public.start_monthly_suffixes('2027-01-01', '[{\"number\":\"TSTTH.26.0007\",\"plan\":\"stop\"}]'::jsonb)" "the plan is Continue or Close"
# close at month end: every board and shift, the suffix ends that day
[ "$(call "public.start_monthly_suffixes('2027-01-01', '[{\"number\":\"TSTTH.26.0005\",\"plan\":\"close\",\"finish\":\"2026-12-31\"},{\"number\":\"TSTTH.26.0006\"}]'::jsonb)")" = '{"closed": 1, "started": 1}' ] && ok "January: one closes, one continues" || fail "January run"
eq "select string_agg(status || ' ' || closed_on, ',' order by shift) from mission_register where number = 'TSTTH.26.0005'" "closed 2026-12-31,closed 2026-12-31" "the mission closes on every shift"
eq "select suffix || ' ' || ends_on || ' ' || plan from mission_suffixes where number = 'TSTTH.26.0005' and suffix = 'AD'" "AD 2026-12-31 close" "its suffix ends that day and is marked Close"
eq "select suffix || ' ' || starts_on from mission_suffixes where number = 'TSTTH.26.0006' and ends_on is null" "AI 2027-01-01" "the one that continues has its next suffix"

# ---------- closing and reopening ----------
qa $ADM "select public.start_mission_suffix('TSTTH.26.0008', '2026-12-01')" >/dev/null
qa $ADM "select public.close_mission((select id from mission_register where number = 'TSTTH.26.0008'), '2026-12-10', null)" >/dev/null
eq "select ends_on || ' ' || plan from mission_suffixes where number = 'TSTTH.26.0008'" "2026-12-10 close" "closing a mission ends its suffix on its last working day"
qa $ADM "select public.reopen_mission((select id from mission_register where number = 'TSTTH.26.0008'))" >/dev/null
eq "select coalesce(ends_on::text, 'open') || ' ' || plan from mission_suffixes where number = 'TSTTH.26.0008'" "open continue" "reopening it continues that suffix"
# a mission closed on one shift only keeps its suffix
q "insert into missions (board_id, plan_date, number, host, customer, shift) values ('$B1', '2026-12-02', 'TSTTH.26.0010', 'Host G', 'Cust G', 'day'), ('$B1', '2026-12-02', 'TSTTH.26.0010', 'Host G', 'Cust G', 'night')" >/dev/null
qa $ADM "select public.start_mission_suffix('TSTTH.26.0010', '2026-12-01')" >/dev/null
qa $ADM "select public.close_mission((select id from mission_register where number = 'TSTTH.26.0010' and shift = 'night'), '2026-12-10', null)" >/dev/null
eq "select coalesce(ends_on::text, 'open') from mission_suffixes where number = 'TSTTH.26.0010'" open "a mission still open on another shift keeps its suffix"

# ---------- a new-year number, a corrected number, a merged number ----------
qa $ADM "select public.renumber_missions('[{\"old\":\"TSTTH.26.0009\",\"new\":\"TSTTH.27.0009\"}]'::jsonb, '2027-01-01')" >/dev/null
eq "select suffix || ' ' || ends_on from mission_suffixes where number = 'TSTTH.26.0009' and suffix = 'AA'" "AA 2026-12-31" "a new-year number ends the old number's suffix the day before"
eq "select count(*) from mission_suffixes where number = 'TSTTH.27.0009'" 0 "and the new number has no suffix yet"
[ "$(call "public.start_mission_suffix('TSTTH.27.0009', '2027-01-01')")" = "AA" ] && ok "so it starts again at AA" || fail "new year did not restart at AA"
q "insert into missions (board_id, plan_date, number, host, customer, shift) values ('$B1', '2026-12-03', 'TSTTH.26.TMP001', 'Host H', 'Cust H', 'day')" >/dev/null
qa $ADM "select public.start_mission_suffix('TSTTH.26.TMP001', '2026-12-01')" >/dev/null
qa $ADM "select public.replace_mission_number('TSTTH.26.TMP001', 'TSTTH.26.0050')" >/dev/null
eq "select number || ' ' || suffix from mission_suffixes where suffix = 'AA' and number in ('TSTTH.26.TMP001', 'TSTTH.26.0050')" "TSTTH.26.0050 AA" "a corrected number takes its suffixes with it"
# merged: the two spellings of one job
q "insert into missions (board_id, plan_date, number, host, customer, shift) values
   ('$B1', '2026-12-04', 'TSTTH.26.0091', 'Host M', 'Cust M', 'day'), ('$B1', '2026-12-05', 'TSTTH.26.0091.', 'Host M', 'Cust M', 'day'),
   ('$B1', '2026-12-04', 'TSTTH.26.0092', 'Host N', 'Cust N', 'day'), ('$B1', '2026-12-05', 'TSTTH.26.0092.', 'Host N', 'Cust N', 'day')" >/dev/null
qa $ADM "select public.start_mission_suffix('TSTTH.26.0091.', '2026-12-01', null, 'AC'); select public.start_mission_suffix('TSTTH.26.0092.', '2026-12-01', null, 'AC'); select public.start_mission_suffix('TSTTH.26.0092', '2026-12-01', null, 'AE')" >/dev/null
qa $ADM "select public.merge_mission_number('TSTTH.26.0091.', 'TSTTH.26.0091')" >/dev/null
qa $ADM "select public.merge_mission_number('TSTTH.26.0092.', 'TSTTH.26.0092')" >/dev/null
eq "select string_agg(number || ' ' || suffix, ',' order by number) from mission_suffixes where number like 'TSTTH.26.009%' and number <> 'TSTTH.26.0091.'" "TSTTH.26.0091 AC,TSTTH.26.0092 AE" "a merged number: the suffixes move to the job that stays, or, when it has its own, are dropped"

# ---------- who may do what ----------
for who in admin.e@example.com mgr.d@example.com site.b@example.com eng.a@example.com viewer.c@example.com; do
  [ "$(qa $who "select count(*) from mission_suffixes" | tail -1)" -gt 0 ] && ok "$who reads the suffixes" || fail "$who could not read the suffixes"
done
for who in eng.a@example.com viewer.c@example.com; do
  case "$(qa $who "select public.start_mission_suffix('TSTTH.26.0007', '2027-02-01')")" in *"cannot start suffixes"*) ok "$who cannot start a suffix";; *) fail "$who started a suffix";; esac
  case "$(qa $who "select public.start_monthly_suffixes('2027-02-01', '[]'::jsonb)")" in *"cannot start suffixes"*) ok "$who cannot run the monthly routine";; *) fail "$who ran the monthly routine";; esac
  [ "$(qa $who "with u as (update mission_suffixes set etraq_created = true returning 1) select count(*) from u" | tail -1)" = 0 ] && ok "$who cannot tick Created in Etraq" || fail "$who changed a suffix"
done
for who in mgr.d@example.com site.b@example.com; do
  [ "$(qa $who "with u as (update mission_suffixes set etraq_created = true where number = 'TSTTH.26.0007' returning 1) select count(*) from u" | tail -1)" = 1 ] && ok "$who ticks Created in Etraq" || fail "$who could not tick it"
done
case "$(qa site.b@example.com "select public.start_mission_suffix('TSTTH.26.0007', '2027-02-01')")" in *ERROR*) fail "a Site Admin could not start a suffix";; *) ok "a Site Admin starts a suffix";; esac
# the right can be moved in Settings: an Engineer given the right to enter new-year numbers starts suffixes
q "update role_permissions set level = 'edit' where role_key = 'engineer' and area = 'missionadmin'" >/dev/null
case "$(qa eng.a@example.com "select public.start_mission_suffix('TSTTH.26.0007', '2027-03-01')")" in *ERROR*) fail "an Engineer given the right could not";; *) ok "an Engineer given the right starts a suffix";; esac

echo "all mission suffix checks passed"
