#!/usr/bin/env bash
# migration-2026-12-14 (Sites) against a throwaway database built from schema.sql, then the migration run on top (it must be
# safe to re-run). Checks: the sites already in mission numbers are added once with no full name; from the first site on a
# number cannot be written (mission, forecast day, Missions list, the replace and new-year functions) unless its site is in
# the list, and a number that was there before, or one not in the form, is left alone; who may add, rename and remove a site; a
# code is capitals and never changes; a site in use is not removed; the shortest site code follows the list. Needs a local
# Postgres (PGHOST/PGPORT/PGUSER as for the other tests/sql scripts). Fixtures are fake.
set -euo pipefail
cd "$(dirname "$0")/../.."
DB=sites_test
export PGOPTIONS='-c client_min_messages=warning'
P="psql -v ON_ERROR_STOP=1 -q -X -At"
fail() { echo "FAIL: $*"; exit 1; }
ok() { echo "ok - $*"; }
q() { $P -d $DB -c "$1"; }
eq() { local got; got="$(q "$1")"; [ "$got" = "$2" ] || fail "$3 (expected '$2', got '$got')"; ok "$3"; }
bash tests/sql/setup-db.sh $DB >/dev/null

B() { echo "10000000-0000-0000-0000-00000000000$1"; }
q "insert into boards (id, name) values ('$(B 1)', 'Board One');
   insert into missions (board_id, plan_date, number, host, customer, shift) values
   ('$(B 1)', '2026-12-01', 'BANGN.26.0001', 'Host A', 'Cust A', 'day'),
   ('$(B 1)', '2026-12-02', 'BANGN.26.0001', 'Host A', 'Cust A', 'day'),
   ('$(B 1)', '2026-12-01', 'HEVMITH.26.0002', 'Host B', 'Cust B', 'day'),
   ('$(B 1)', '2026-12-01', 'ESIE1.26.TMP001', 'Host C', 'Cust C', 'day'),
   ('$(B 1)', '2026-12-01', 'AB.26.0001', 'Host D', 'Cust D', 'day'),
   ('$(B 1)', '2026-12-01', '108', 'Host E', 'Cust E', 'day');" >/dev/null
eq "select count(*) from sites" 0 "no site in a new database: the rule is off, any number is written"
bash tests/sql/setup-db.sh $DB >/dev/null
q "insert into boards (id, name) values ('$(B 1)', 'Board One');
   insert into missions (board_id, plan_date, number, host, customer, shift) values
   ('$(B 1)', '2026-12-01', 'BANGN.26.0001', 'Host A', 'Cust A', 'day'),
   ('$(B 1)', '2026-12-02', 'BANGN.26.0001', 'Host A', 'Cust A', 'day'),
   ('$(B 1)', '2026-12-01', 'HEVMITH.26.0002', 'Host B', 'Cust B', 'day'),
   ('$(B 1)', '2026-12-01', 'ESIE1.26.TMP001', 'Host C', 'Cust C', 'day'),
   ('$(B 1)', '2026-12-01', 'AB.26.0001', 'Host D', 'Cust D', 'day'),
   ('$(B 1)', '2026-12-01', '108', 'Host E', 'Cust E', 'day');
   delete from sites;" >/dev/null
eq "select public.mission_prefix_length()" 5 "with no site the shortest site code is the setting (5)"

$P -d $DB -f supabase/migration-2026-12-14-sites.sql >/dev/null
$P -d $DB -f supabase/migration-2026-12-14-sites.sql >/dev/null
ok "the migration runs twice on a database built from schema.sql"
eq "select string_agg(code || ':' || name || ':' || created_by, ',' order by code) from sites" "BANGN::migration,ESIE1::migration,HEVMITH::migration" "every site code already in a number is added once, with no full name (a short code and a plain number are not)"
eq "select public.mission_prefix_length()" 2 "with sites the shortest site code is 2"

q "delete from allowed_email_domains;
   insert into auth.users (id, email) values
   ('00000000-0000-0000-0000-00000000000a', 'eng.a@example.com'), ('00000000-0000-0000-0000-00000000000b', 'site.b@example.com'),
   ('00000000-0000-0000-0000-00000000000c', 'viewer.c@example.com');
   update profiles set status = 'active', role_key = 'engineer'  where email = 'eng.a@example.com';
   update profiles set status = 'active', role_key = 'siteadmin' where email = 'site.b@example.com';
   update profiles set status = 'active', role_key = 'viewer'    where email = 'viewer.c@example.com';" >/dev/null
as() { local id; id="$(q "select id from auth.users where email = '$1'")"; echo "set request.jwt.claims = '{\"sub\":\"$id\",\"email\":\"$1\"}'; set role authenticated;"; }
qa() { $P -d $DB -c "$(as "$1") $2" 2>&1 || true; }

# ---------- the rule on a number ----------
case "$(qa eng.a@example.com "insert into missions (board_id, plan_date, number, host, customer, shift) values ('$(B 1)', '2026-12-03', 'BANGM.26.0003', 'Host F', 'Cust F', 'day')")" in *"not in the Sites list"*) ok "a number whose site is not in the list is refused (BANGM, a typo of BANGN)";; *) fail "an unknown site was accepted";; esac
case "$(qa eng.a@example.com "insert into missions (board_id, plan_date, number, host, customer, shift) values ('$(B 1)', '2026-12-03', 'bangm.26.TMP001', 'Host F', 'Cust F', 'day')")" in *"not in the Sites list"*) ok "so is a temporary number, typed in lower case";; *) fail "an unknown site's temporary number was accepted";; esac
q "insert into missions (board_id, plan_date, number, host, customer, shift) values ('$(B 1)', '2026-12-03', 'hevmith.26.0004', 'Host G', 'Cust G', 'day')" >/dev/null
eq "select number from missions where host = 'Host G'" HEVMITH.26.0004 "a registered site is accepted, in capitals"
q "insert into missions (board_id, plan_date, number, host, customer, shift) values ('$(B 1)', '2026-12-03', 'X-1', 'Host H', 'Cust H', 'day')" >/dev/null
ok "a number not in the form is left to the checks that were there before"
q "update missions set customer = 'Cust E2' where number = '108'; update missions set customer = 'Cust D2' where number = 'AB.26.0001'" >/dev/null
ok "a number already on a day is not checked again when something else on the day changes"
case "$(qa eng.a@example.com "update missions set number = 'NEWST.26.0009' where number = 'X-1'")" in *"not in the Sites list"*) ok "a changed number is checked";; *) fail "a changed number to an unknown site was accepted";; esac
case "$(qa eng.a@example.com "select public.replace_mission_number('X-1', 'NEWST.26.0009')")" in *"not in the Sites list"*) ok "Fix number (replace_mission_number) to an unknown site is refused";; *) fail "replace_mission_number accepted an unknown site";; esac
eq "$(as eng.a@example.com) select public.replace_mission_number('X-1', 'BANGN.26.0009')" 1 "and to a registered site is accepted"
case "$(qa site.b@example.com "select public.renumber_missions('[{\"old\":\"BANGN.26.0009\",\"new\":\"NEWST.27.0001\"}]', '2027-01-01')")" in *"not in the Sites list"*|*"not in the Missions list"*) ok "the new-year number to an unknown site is refused";; *) fail "renumber_missions accepted an unknown site";; esac

# ---------- who may change the list ----------
case "$(qa viewer.c@example.com "insert into sites (code, name) values ('NEWST', 'New site')")" in *"row-level security"*) ok "a viewer cannot add a site";; *) fail "a viewer added a site";; esac
eq "$(as viewer.c@example.com) select count(*) from sites" 3 "a viewer reads the list"
eq "$(as eng.a@example.com) insert into sites (code, name) values ('newst', '  New site  ') returning code || ':' || name" "NEWST:New site" "an Engineer adds a site: the code in capitals, the name trimmed"
eq "$(as site.b@example.com) insert into sites (code, name) values ('ABCDEFGHIJ', 'Ten letters') returning code" "ABCDEFGHIJ" "a Site Admin adds one too (10 characters is the longest)"
for bad in "A" "ABCDEFGHIJK" "1ABC" "AB-C"; do
  case "$(qa eng.a@example.com "insert into sites (code, name) values ('$bad', 'x')")" in *"check constraint"*|*"violates"*) ok "the code '$bad' is refused";; *) fail "the code '$bad' was accepted";; esac
done
case "$(qa eng.a@example.com "insert into sites (code, name) values ('NEWST', 'Again')")" in *"duplicate key"*) ok "a site code is only added once";; *) fail "a duplicate code was accepted";; esac
eq "$(as eng.a@example.com) update sites set name = 'Renamed site' where code = 'NEWST' returning name" "Renamed site" "a full name is changed"
eq "select updated_by from sites where code = 'NEWST'" "eng.a@example.com" "and who changed it is kept"
case "$(qa eng.a@example.com "update sites set code = 'NEWST2' where code = 'NEWST'")" in *"cannot be changed"*) ok "a site code is never changed";; *) fail "a site code was changed";; esac
eq "$(as viewer.c@example.com) update sites set name = 'x' where code = 'NEWST' returning 1" "" "a viewer changes nothing"
eq "select name from sites where code = 'NEWST'" "Renamed site" "(the name is as it was)"

# ---------- removing ----------
case "$(qa eng.a@example.com "delete from sites where code = 'BANGN'")" in *"in use by mission numbers"*) ok "a site that a mission number starts with is not removed";; *) fail "a used site was removed";; esac
eq "$(as eng.a@example.com) delete from sites where code = 'ABCDEFGHIJ' returning code" "ABCDEFGHIJ" "an unused site is removed"
q "delete from sites; insert into sites (code, name) values ('ZZZZ', 'Only')" >/dev/null 2>&1 && ok "(clean up)" || true

echo "all Sites checks passed"
