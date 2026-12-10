#!/usr/bin/env bash
# migration-2026-12-10 (the admin and invoicing details of a mission) against a throwaway database built from schema.sql.
# Checks: a new database gets everything from schema.sql; on an older database the migration adds the columns, the two
# tables, the three list kinds and the permission, and a re-run changes nothing (and keeps a permission changed in
# Settings); the values the database accepts (IN USED / UNUSED, the four invoicing types, lists that are lists); and,
# above all, who may read the money and the notes: Admin, Manager and Site Admin, not an Engineer or a Viewer; and that
# a renumber and a deleted register row take the rates and notes along.
# Needs a local Postgres (PGHOST/PGPORT/PGUSER as for the other tests/sql scripts). Fixtures are fake.
set -euo pipefail
cd "$(dirname "$0")/../.."
DB=mission_admin_test
export PGOPTIONS='-c client_min_messages=warning'
MIG=supabase/migration-2026-12-10-mission-admin.sql
P="psql -v ON_ERROR_STOP=1 -q -X -At"
fail() { echo "FAIL: $*"; exit 1; }
ok() { echo "ok - $*"; }
q() { $P -d $DB -c "$1"; }
eq() { local got; got="$(q "$1")"; [ "$got" = "$2" ] || fail "$3 (expected '$2', got '$got')"; ok "$3"; }
refused() { if q "$1" >/dev/null 2>&1; then fail "$2 (was accepted)"; fi; ok "$2"; }
bash tests/sql/setup-db.sh $DB >/dev/null

COLS="'data_entry','mo_status','finance_docs','finance_remark','invoicing_type','rate_profile','risk_analysis','invoice_timing'"
eq "select count(*) from information_schema.columns where table_name = 'mission_register' and column_name in ($COLS)" 8 "schema.sql adds the 8 admin columns"
eq "select count(*) from information_schema.columns where table_name = 'mission_register' and column_name in ('mo_type','po_status','po_number')" 0 "the three columns the team dropped are not there"
eq "select to_regclass('public.mission_rates') is not null and to_regclass('public.mission_fees') is not null and to_regclass('public.mission_notes') is not null" t "schema.sql adds mission_rates, mission_fees and mission_notes"
eq "select count(*) from information_schema.columns where table_name = 'mission_rates' and column_name in ('management_fee', 'transport')" 0 "the fee and the transport are not in the rates table"
eq "select count(*) from mission_lists where kind = 'invoice_timing'" 2 "the two standard remarks are a list"

# ---------- an older database: no admin fields yet, a mission already registered ----------
B1=10000000-0000-0000-0000-000000000001
q "insert into boards (id, name) values ('$B1', 'Board One');
   insert into missions (board_id, plan_date, number, host, customer, shift) values
   ('$B1', '2026-11-05', 'TSTTH.26.0005', 'Host A', 'Cust A', 'day'), ('$B1', '2026-11-05', 'TSTTH.26.0005', 'Host A', 'Cust A', 'night');" >/dev/null
q "alter table role_permissions disable trigger guard_admin_permissions;
   delete from role_permissions where area in ('missioncommercial', 'missionfees');
   alter table role_permissions enable trigger guard_admin_permissions;
   drop table mission_notes; drop table mission_fees; drop table mission_rates;
   delete from mission_lists where kind = 'invoice_timing';
   alter table mission_lists drop constraint mission_lists_kind_check;
   alter table mission_lists add constraint mission_lists_kind_check check (kind in ('system', 'subsystem', 'mission_type', 'operation'));
   alter table mission_register drop column data_entry, drop column mo_status, drop column finance_docs, drop column finance_remark,
     drop column invoicing_type, drop column rate_profile, drop column risk_analysis, drop column invoice_timing;" >/dev/null
$P -d $DB -f $MIG >/dev/null
eq "select count(*) from information_schema.columns where table_name = 'mission_register' and column_name in ($COLS)" 8 "the migration adds the 8 columns to an older database"
eq "select risk_analysis || '|' || finance_docs::text || '|' || coalesce(invoicing_type, '-') from mission_register where shift = 'day'" \
   "Yes: 1 audit per shift per day|[]|-" "an existing mission starts with the standard risk analysis and nothing else"
eq "select string_agg(value, ',' order by sort) from mission_lists where kind = 'invoice_timing'" "URGENT INV CASE,INV process follow customer schedule" "the two standard remarks are seeded"
q "update role_permissions set level = 'view' where role_key = 'manager' and area = 'missioncommercial'" >/dev/null
$P -d $DB -f $MIG >/dev/null
eq "select count(*) from mission_lists where kind = 'invoice_timing'" 2 "a re-run adds nothing to the lists"
eq "select level from role_permissions where role_key = 'manager' and area = 'missioncommercial'" view "a re-run keeps a permission changed in Settings"
q "update role_permissions set level = 'edit' where role_key = 'manager' and area = 'missioncommercial'" >/dev/null
eq "select string_agg(role_key || '=' || level, ',' order by role_key) from role_permissions where area = 'missioncommercial'" \
   "admin=edit,engineer=none,manager=edit,siteadmin=edit,viewer=none" "Admin, Manager and Site Admin see and change the money; Engineer and Viewer see none of it"
eq "select string_agg(role_key || '=' || level, ',' order by role_key) from role_permissions where area = 'missionfees'" \
   "admin=edit,engineer=view,manager=edit,siteadmin=edit,viewer=none" "the fee and the transport: Engineer reads them, Admin, Manager and Site Admin change them, a Viewer sees none"

# ---------- the rules on the values ----------
R="select id from mission_register where shift = 'day'"
upd() { q "update mission_register set $1 where id = ($R)"; }
for v in "IN USED" UNUSED; do upd "data_entry = '$v'" >/dev/null; ok "DATA ENTRY $v is accepted"; done
refused "update mission_register set data_entry = 'USED' where id = ($R)" "any other DATA ENTRY word is refused"
for v in Hourly "Piece price" "Credit hours" "Not to be invoiced"; do upd "invoicing_type = '$v'" >/dev/null; ok "invoicing type $v is accepted"; done
refused "update mission_register set invoicing_type = 'Monthly' where id = ($R)" "an unknown invoicing type is refused"
upd "invoicing_type = null" >/dev/null; ok "a mission may have no invoicing type yet"
refused "update mission_register set finance_docs = '\"PO\"' where id = ($R)" "the documents sent to finance are a list"
upd "finance_docs = '[\"MO signed\",\"PO\"]', finance_remark = 'PO to follow', mo_status = 'Received', rate_profile = 'Standard', invoice_timing = 'URGENT INV CASE'" >/dev/null
eq "select (finance_docs ->> 1) || '|' || finance_remark || '|' || mo_status from mission_register where id = ($R)" "PO|PO to follow|Received" "the admin fields are saved as given"
RID="$(q "$R")"
refused "insert into mission_rates (register_id, customer_rates) values ('$RID', '{}')" "the customer rates are a list"
refused "insert into mission_rates (register_id, piece_rates) values ('$RID', '1')" "the piece rates are a list"
q "insert into mission_rates (register_id, customer_rates, piece_rates) values ('$RID',
   '[{\"label\":\"Inspector\",\"amount\":210,\"currency\":\"THB\",\"unit\":\"hour\"}]', '[]');
   insert into mission_fees (register_id, management_fee, transport) values ('$RID', 'Fee B', 'Taxi 300')" >/dev/null
eq "select (customer_rates -> 0 ->> 'amount') || ' ' || (customer_rates -> 0 ->> 'currency') from mission_rates where register_id = '$RID'" "210 THB" "the rates are saved as given"
refused "insert into mission_rates (register_id) values ('$RID')" "a register row has one rates row"
refused "insert into mission_fees (register_id) values ('$RID')" "a register row has one fees row"
refused "insert into mission_notes (register_id, body) values ('$RID', '   ')" "a note is never empty"
refused "insert into mission_lists (kind, value) values ('colour', 'Red')" "an unknown list kind is refused"
for k in management_fee rate_profile; do q "insert into mission_lists (kind, value) values ('$k', 'A')" >/dev/null; ok "the $k list takes values"; done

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
changed() { qa "$1" "with u as ($2 returning 1) select count(*) from u" | tail -1; }
count() { qa "$1" "select count(*) from $2" | tail -1; }
for who in admin.e@example.com mgr.d@example.com site.b@example.com; do
  [ "$(count $who mission_rates)" = 1 ] && ok "$who reads the rates" || fail "$who could not read the rates"
done
for who in eng.a@example.com viewer.c@example.com; do
  [ "$(count $who mission_rates)" = 0 ] && ok "$who sees no rates" || fail "$who read the rates"
  [ "$(count $who mission_notes)" = 0 ] && ok "$who sees no notes" || fail "$who read the notes"
done
case "$(qa eng.a@example.com "insert into mission_rates (register_id) select id from mission_register where shift = 'night' returning register_id")" in *"row-level security"*) ok "an engineer cannot add rates";; *) fail "an engineer added rates";; esac
[ "$(changed eng.a@example.com "update mission_rates set updated_by = 'hacked'")" = 0 ] && ok "an engineer cannot change rates" || fail "an engineer changed rates"
[ "$(changed site.b@example.com "update mission_rates set updated_by = 'site.b'")" = 1 ] && ok "a Site Admin changes rates" || fail "a Site Admin could not change rates"
eq "select updated_by from mission_rates" "site.b" "and the engineer's attempt changed nothing"
# the fee and the transport have their own right: an Engineer reads them, and only Admin, Manager and Site Admin change them
for who in admin.e@example.com mgr.d@example.com site.b@example.com eng.a@example.com; do
  [ "$(count $who mission_fees)" = 1 ] && ok "$who reads the fee and the transport" || fail "$who could not read the fee and the transport"
done
[ "$(count viewer.c@example.com mission_fees)" = 0 ] && ok "a viewer sees no fee" || fail "a viewer read the fee"
[ "$(changed eng.a@example.com "update mission_fees set transport = 'hacked'")" = 0 ] && ok "an engineer cannot change the transport" || fail "an engineer changed the transport"
case "$(qa eng.a@example.com "insert into mission_fees (register_id) select id from mission_register where shift = 'night' returning register_id")" in *"row-level security"*) ok "an engineer cannot add a fee";; *) fail "an engineer added a fee";; esac
[ "$(changed site.b@example.com "update mission_fees set transport = 'Taxi 350'")" = 1 ] && ok "a Site Admin changes the transport" || fail "a Site Admin could not change the transport"
eq "select transport from mission_fees" "Taxi 350" "and the engineer's attempt changed nothing"
# a role's right can be moved in Settings: an Engineer given Edit changes it, a Manager set to None no longer reads it
q "update role_permissions set level = 'edit' where role_key = 'engineer' and area = 'missionfees'; update role_permissions set level = 'none' where role_key = 'manager' and area = 'missionfees'" >/dev/null
[ "$(changed eng.a@example.com "update mission_fees set transport = 'Taxi 400'")" = 1 ] && ok "an Engineer given Edit changes it" || fail "an Engineer given Edit could not"
[ "$(count mgr.d@example.com mission_fees)" = 0 ] && ok "a Manager set to None sees nothing" || fail "a Manager set to None still read it"
q "update role_permissions set level = 'view' where role_key = 'engineer' and area = 'missionfees'; update role_permissions set level = 'edit' where role_key = 'manager' and area = 'missionfees'" >/dev/null
case "$(qa site.b@example.com "insert into mission_notes (register_id, body, created_by) values ('$RID', 'Invoice sent 5 Dec', 'site.b@example.com') returning id")" in *ERROR*) fail "a Site Admin could not add a note";; *) ok "a Site Admin adds a note";; esac
case "$(qa viewer.c@example.com "insert into mission_notes (register_id, body) values ('$RID', 'x') returning id")" in *"row-level security"*) ok "a viewer cannot add a note";; *) fail "a viewer added a note";; esac
[ "$(count mgr.d@example.com mission_notes)" = 1 ] && ok "a Manager reads the note" || fail "a Manager could not read the note"
[ "$(changed mgr.d@example.com "delete from mission_notes")" = 1 ] && ok "a Manager deletes a note" || fail "a Manager could not delete a note"
# the admin fields themselves follow the register's own rule (the Missions edit right), not the money's
[ "$(changed eng.a@example.com "update mission_register set rate_profile = 'Gold' where id = '$RID'")" = 1 ] && ok "the admin fields on the register follow the Missions edit right (the app shows them only to the money's roles)" || fail "an engineer could not edit the register"

# ---------- the renumber and a deleted row take the rates and notes along ----------
q "insert into mission_notes (register_id, body) values ('$RID', 'kept through the renumber')" >/dev/null
qa admin.e@example.com "select public.renumber_missions('[{\"old\":\"TSTTH.26.0005\",\"new\":\"TSTTH.27.0001\"}]'::jsonb, '2027-01-01')" >/dev/null
eq "select count(*) from mission_rates r join mission_register g on g.id = r.register_id where g.number = 'TSTTH.27.0001'" 1 "the rates follow a new-year number"
eq "select count(*) from mission_notes n join mission_register g on g.id = n.register_id where g.number = 'TSTTH.27.0001'" 1 "and so do the notes"
eq "select risk_analysis from mission_register where number = 'TSTTH.27.0001' and shift = 'day'" "Yes: 1 audit per shift per day" "and the admin fields"
q "delete from mission_register where id = '$RID'" >/dev/null
eq "select (select count(*) from mission_rates) || '|' || (select count(*) from mission_fees) || '|' || (select count(*) from mission_notes)" "0|0|0" "deleting a register row deletes its rates, fees and notes"

# ---------- a merged number (Fix number) keeps the rates and notes of the row that goes ----------
q "insert into missions (board_id, plan_date, number, host, customer, shift) values
   ('$B1', '2026-11-05', 'TSTTH.26.0091', 'Host M', 'Cust M', 'day'), ('$B1', '2026-11-06', 'TSTTH.26.0091.', 'Host M', 'Cust M', 'day'),
   ('$B1', '2026-11-05', 'TSTTH.26.0092', 'Host N', 'Cust N', 'day'), ('$B1', '2026-11-06', 'TSTTH.26.0092.', 'Host N', 'Cust N', 'day');" >/dev/null
reg() { q "select id from mission_register where number = '$1' and board_id = '$B1'"; }
GONE="$(reg TSTTH.26.0091.)"; STAYS="$(reg TSTTH.26.0091)"
q "insert into mission_rates (register_id, updated_by) values ('$GONE', 'from the old row');
   insert into mission_fees (register_id, transport) values ('$GONE', 'fee from the old row');
   insert into mission_notes (register_id, body) values ('$GONE', 'note on the old row'), ('$STAYS', 'note on the row that stays');" >/dev/null
GONE2="$(reg TSTTH.26.0092.)"; STAYS2="$(reg TSTTH.26.0092)"
q "insert into mission_rates (register_id, updated_by) values ('$GONE2', 'old'), ('$STAYS2', 'own');
   insert into mission_fees (register_id, transport) values ('$GONE2', 'old'), ('$STAYS2', 'own')" >/dev/null
qa admin.e@example.com "select public.merge_mission_number('TSTTH.26.0091.', 'TSTTH.26.0091')" >/dev/null
qa admin.e@example.com "select public.merge_mission_number('TSTTH.26.0092.', 'TSTTH.26.0092')" >/dev/null
eq "select count(*) from mission_register where number like 'TSTTH.26.009%'" 2 "the two Missions list rows of each job became one"
eq "select string_agg(body, ',' order by body) from mission_notes where register_id = '$STAYS'" "note on the old row,note on the row that stays" "the notes of the row that went follow the one that stays"
eq "select updated_by from mission_rates where register_id = '$STAYS'" "from the old row" "its rates follow when the row that stays has none"
eq "select transport from mission_fees where register_id = '$STAYS'" "fee from the old row" "and so do its fee and transport"
eq "select updated_by || '|' || (select transport from mission_fees where register_id = '$STAYS2') from mission_rates where register_id = '$STAYS2'" "own|own" "the rates and fees of the row that stays are kept when it has its own"
eq "select (select count(*) from mission_rates where register_id in ('$GONE', '$GONE2')) + (select count(*) from mission_fees where register_id in ('$GONE', '$GONE2'))" 0 "nothing is left on the row that went"

echo "all mission admin checks passed"
