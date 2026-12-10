-- Migration 2026-12-15: an Etraq customer code may also be TH and six digits (TH000774), besides six digits and P and nine digits.
-- Run once in the Supabase SQL Editor (safe to re-run). Needs migration-2026-12-09-mission-details.sql first. Nothing is
-- changed in the data: only the check on mission_register.customer_code is widened.
-- To undo: run the two statements again with the pattern '^([0-9]{6}|P[0-9]{9})$' (after changing any TH code).

alter table mission_register drop constraint if exists mission_register_customer_code_check;
alter table mission_register add constraint mission_register_customer_code_check
  check (customer_code is null or customer_code ~ '^([0-9]{6}|P[0-9]{9}|TH[0-9]{6})$');
