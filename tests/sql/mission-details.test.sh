#!/usr/bin/env bash
# migration-2026-12-09 (the job details of a mission, the Mission lists, the host contacts) against a throwaway database
# built from schema.sql. Checks: a new database gets everything from schema.sql; on an older database (the columns, the
# lists table, hosts.contacts and the permission removed) the migration adds them, starts every mission on the Work
# Instruction status Waiting and the usual mission type, seeds the lists, and a re-run changes nothing (and keeps a
# permission changed in Settings); the customer code is 6 digits or P and 9 digits; the Work Instruction status is one of
# three; the lists are lists; a sub-system belongs to a System and nothing else has one; who may edit the job details
# (Engineer and up, Site Admin) and who may change the Mission lists (Admin and Manager); the renumber keeps the details.
# Needs a local Postgres (PGHOST/PGPORT/PGUSER as for the other tests/sql scripts). Fixtures are fake.
set -euo pipefail
cd "$(dirname "$0")/../.."
DB=mission_details_test
export PGOPTIONS='-c client_min_messages=warning'
MIG=supabase/migration-2026-12-09-mission-details.sql
P="psql -v ON_ERROR_STOP=1 -q -X -At"
fail() { echo "FAIL: $*"; exit 1; }
ok() { echo "ok - $*"; }
q() { $P -d $DB -c "$1"; }
eq() { local got; got="$(q "$1")"; [ "$got" = "$2" ] || fail "$3 (expected '$2', got '$got')"; ok "$3"; }
refused() { if q "$1" >/dev/null 2>&1; then fail "$2 (was accepted)"; fi; ok "$2"; }
bash tests/sql/setup-db.sh $DB >/dev/null

COLS="'customer_code','prescriber','parts','description','system','sub_system','mission_type','operation','breakpoint_qty','breakpoint_unit','breakpoint_tbc','agreed_pace','wished_pace','customer_contacts','wi_status'"
eq "select count(*) from information_schema.columns where table_name = 'mission_register' and column_name in ($COLS)" 15 "schema.sql adds the 15 job-detail columns"
eq "select count(*) from information_schema.columns where table_name = 'hosts' and column_name = 'contacts'" 1 "schema.sql adds hosts.contacts"
eq "select to_regclass('public.mission_lists') is not null" t "schema.sql adds mission_lists"
eq "select count(*) from information_schema.columns where table_name = 'mission_register' and column_name in ('defect_category', 'wi_rev')" 0 "the two columns the team dropped are not there"

# ---------- an older database: no job details yet, missions already registered ----------
B1=10000000-0000-0000-0000-000000000001
q "insert into boards (id, name) values ('$B1', 'Board One');
   insert into missions (board_id, plan_date, number, host, customer, shift) values
   ('$B1', '2026-11-05', 'TSTTH.26.0005', 'Host A', 'Cust A', 'day'), ('$B1', '2026-11-05', 'TSTTH.26.0005', 'Host A', 'Cust A', 'night');" >/dev/null
q "alter table role_permissions disable trigger guard_admin_permissions;
   delete from role_permissions where area = 'missionlists';
   alter table role_permissions enable trigger guard_admin_permissions;
   drop table mission_lists;
   alter table hosts drop column contacts;
   alter table mission_register drop column customer_code, drop column prescriber, drop column parts, drop column description,
     drop column system, drop column sub_system, drop column mission_type, drop column operation, drop column breakpoint_qty,
     drop column breakpoint_unit, drop column breakpoint_tbc, drop column agreed_pace, drop column wished_pace,
     drop column customer_contacts, drop column wi_status;" >/dev/null
$P -d $DB -f $MIG >/dev/null
eq "select count(*) from information_schema.columns where table_name = 'mission_register' and column_name in ($COLS)" 15 "the migration adds the 15 columns to an older database"
eq "select wi_status || '|' || mission_type || '|' || parts::text || '|' || customer_contacts::text || '|' || breakpoint_tbc::text from mission_register where shift = 'day'" \
   "Waiting|INSPECTION - corrective sorting & basic rework / containment|[]|[]|false" "an existing mission starts on Waiting, the usual type and empty lists"
eq "select count(*) from mission_lists" 5 "the lists are seeded: the usual mission type and four types of operation"
eq "select string_agg(value, ',' order by sort) from mission_lists where kind = 'operation'" "Sort,Rework,Sort & Rework,Other" "in that order"
q "update role_permissions set level = 'none' where role_key = 'manager' and area = 'missionlists'" >/dev/null
$P -d $DB -f $MIG >/dev/null
eq "select count(*) from mission_lists" 5 "a re-run adds nothing to the lists"
eq "select level from role_permissions where role_key = 'manager' and area = 'missionlists'" none "a re-run keeps a permission changed in Settings"
q "update role_permissions set level = 'edit' where role_key = 'manager' and area = 'missionlists'" >/dev/null
eq "select string_agg(role_key || '=' || level, ',' order by role_key) from role_permissions where area = 'missionlists'" \
   "admin=edit,engineer=view,manager=edit,siteadmin=view,viewer=view" "Admin and Manager change the lists, everyone else reads them"

# ---------- the rules on the values ----------
R="select id from mission_register where shift = 'day'"
upd() { q "update mission_register set $1 where id = ($R)"; }
for code in 123456 P123456789 TH000774; do upd "customer_code = '$code'" >/dev/null; ok "customer code $code is accepted"; done
for code in 12345 1234567 P12345 p123456789 ABC123 TH12345 TH1234567 th000774 "123 456"; do refused "update mission_register set customer_code = '$code' where id = ($R)" "customer code '$code' is refused"; done
upd "customer_code = null" >/dev/null; ok "a mission may have no customer code"
# the migration that added TH codes widens an older check, and a re-run changes nothing
q "alter table mission_register drop constraint mission_register_customer_code_check; alter table mission_register add constraint mission_register_customer_code_check check (customer_code is null or customer_code ~ '^([0-9]{6}|P[0-9]{9})\$')"
refused "update mission_register set customer_code = 'TH000774' where id = ($R)" "an older database refuses a TH code"
for i in 1 2; do $P -d $DB -f supabase/migration-2026-12-15-customer-code-th.sql; done
upd "customer_code = 'TH000774'" >/dev/null; ok "after the migration (run twice) TH000774 is accepted"
upd "customer_code = null" >/dev/null
for s in Uploaded Waiting N/A; do upd "wi_status = '$s'" >/dev/null; ok "Work Instruction status $s is accepted"; done
refused "update mission_register set wi_status = 'Received' where id = ($R)" "the old workbook word Received is refused"
refused "update mission_register set wi_status = null where id = ($R)" "a Work Instruction status is never empty"
refused "update mission_register set parts = '{\"no\":\"A1\"}' where id = ($R)" "parts must be a list"
refused "update mission_register set customer_contacts = '\"x\"' where id = ($R)" "contacts must be a list"
refused "update mission_register set agreed_pace = '1' where id = ($R)" "a pace must be a list"
refused "update mission_register set breakpoint_qty = -5 where id = ($R)" "a breakpoint is not negative"
upd "parts = '[{\"no\":\"A-1\",\"name\":\"Cap\",\"note\":\"waiting for material\"}]', breakpoint_qty = 99554, breakpoint_unit = 'pcs',
     agreed_pace = '[{\"for\":\"A-1\",\"pace\":800}]', wished_pace = '[{\"for\":\"\",\"pace\":\"N/A\"}]',
     customer_contacts = '[{\"name\":\"Test Person\",\"email\":\"person@example.com\"}]', description = 'Sort the caps', system = 'Engine', sub_system = 'Pump', operation = 'Sort'" >/dev/null
eq "select (parts -> 0 ->> 'name') || '|' || breakpoint_qty || ' ' || breakpoint_unit || '|' || (customer_contacts -> 0 ->> 'email') from mission_register where id = ($R)" \
   "Cap|99554 pcs|person@example.com" "the details are saved as given"
q "insert into hosts (name) values ('Host A')" >/dev/null
eq "select contacts::text from hosts where name = 'Host A'" "[]" "a host starts with no contacts"
refused "update hosts set contacts = '{}' where name = 'Host A'" "host contacts must be a list"
q "update hosts set contacts = '[{\"name\":\"Gate\",\"email\":\"gate@example.com\"}]' where name = 'Host A'" >/dev/null
eq "select contacts -> 0 ->> 'name' from hosts where name = 'Host A'" Gate "host contacts are saved as given"

# ---------- the lists ----------
q "insert into mission_lists (kind, value) values ('system', 'Engine')" >/dev/null
q "insert into mission_lists (kind, value, parent) values ('subsystem', 'Pump', 'Engine'), ('subsystem', 'Pump', 'Brake')" >/dev/null
ok "the same sub-system under two Systems is allowed"
refused "insert into mission_lists (kind, value, parent) values ('subsystem', 'Pump', 'Engine')" "the same sub-system twice under one System is refused"
refused "insert into mission_lists (kind, value) values ('system', 'Engine')" "the same System twice is refused"
refused "insert into mission_lists (kind, value, parent) values ('system', 'Gearbox', 'Engine')" "only a sub-system has a System above it"
refused "insert into mission_lists (kind, value) values ('system', '   ')" "a value is never empty"
refused "insert into mission_lists (kind, value) values ('colour', 'Red')" "an unknown kind is refused"

# ---------- who may do what ----------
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
# an update that RLS refuses changes no row (Postgres says nothing), so count what changed
changed() { qa "$1" "with u as ($2 returning 1) select count(*) from u" | tail -1; }
RID="$(q "$R")"
[ "$(changed eng.a@example.com "update mission_register set description = 'by engineer' where id = '$RID'")" = 1 ] && ok "an engineer edits the job details" || fail "an engineer could not edit the job details"
[ "$(changed site.b@example.com "update mission_register set description = 'by site admin' where id = '$RID'")" = 1 ] && ok "a Site Admin edits the job details" || fail "a Site Admin could not edit the job details"
[ "$(changed viewer.c@example.com "update mission_register set description = 'by viewer' where id = '$RID'")" = 0 ] && ok "a viewer cannot edit the job details" || fail "a viewer edited the job details"
eq "select description from mission_register where id = '$RID'" "by site admin" "and the viewer's edit changed nothing"
case "$(qa viewer.c@example.com "select count(*) from mission_lists")" in *[1-9]*) ok "a viewer reads the lists";; *) fail "a viewer cannot read the lists";; esac
case "$(qa eng.a@example.com "insert into mission_lists (kind, value) values ('system', 'Hacked') returning id")" in *"row-level security"*) ok "an engineer cannot change the lists";; *) fail "an engineer changed the lists";; esac
case "$(qa site.b@example.com "insert into mission_lists (kind, value) values ('system', 'Hacked') returning id")" in *"row-level security"*) ok "a Site Admin cannot change the lists";; *) fail "a Site Admin changed the lists";; esac
case "$(qa mgr.d@example.com "insert into mission_lists (kind, value) values ('system', 'Gearbox') returning id")" in *"row-level"*|*ERROR*) fail "a manager could not add to the lists";; *) ok "a manager adds to the lists";; esac
case "$(qa admin.e@example.com "insert into mission_lists (kind, value, sort) values ('system', 'Brake', 5) returning id")" in *"row-level"*|*ERROR*) fail "an admin could not add to the lists";; *) ok "an admin adds to the lists";; esac
[ "$(changed mgr.d@example.com "update mission_lists set active = false where kind = 'system' and value = 'Gearbox'")" = 1 ] && ok "a manager hides a value" || fail "a manager could not hide a value"
[ "$(changed mgr.d@example.com "delete from mission_lists where kind = 'system' and value = 'Gearbox'")" = 1 ] && ok "a manager deletes a value" || fail "a manager could not delete a value"
eq "select count(*) from mission_lists where value = 'Hacked'" 0 "nothing was added by someone who may not"

# ---------- the renumber keeps the details ----------
q "update mission_register set customer_code = '123456', wi_status = 'Uploaded' where number = 'TSTTH.26.0005'" >/dev/null
qa admin.e@example.com "select public.renumber_missions('[{\"old\":\"TSTTH.26.0005\",\"new\":\"TSTTH.27.0001\"}]'::jsonb, '2027-01-01')" >/dev/null
eq "select string_agg(distinct customer_code || ' ' || wi_status, ',') from mission_register where number = 'TSTTH.27.0001'" "123456 Uploaded" "a new-year number keeps the details of the mission"
eq "select count(*) from mission_register where number = 'TSTTH.27.0001'" 2 "on both shifts"

# ---------- a day saved on the board does not touch the details ----------
q "insert into missions (board_id, plan_date, number, host, customer, shift) values ('$B1', '2027-01-04', 'TSTTH.27.0001', 'Host Z', 'Cust Z', 'day')" >/dev/null
eq "select customer_code || ' ' || host from mission_register where number = 'TSTTH.27.0001' and shift = 'day'" "123456 Host Z" "saving a day refreshes the host and keeps the job details"

echo "all mission details checks passed"
