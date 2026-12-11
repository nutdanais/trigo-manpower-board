-- Migration 2026-12-20: engineers choose their own colour
-- Run once in the Supabase SQL Editor (safe to re-run), after the app update that comes with it is deployed.
-- Needs migration-2026-09-06-display-names.sql (engineers.profile_id) to have run first.
--
--   * set_my_engineer_color(p_color): Settings -> My account lets an engineer pick the colour of their own mission
--     cards (and their dot in Filter & sort). Only the engineer record linked to the signed-in account changes; the
--     table's own rules still let only Settings-edit roles change anyone else's colour (Settings -> Engineers).
--     An Engineer by role who has no record yet (nobody has put them on a mission) gets one, as
--     ensure_engineer_for_profile would make it. Anybody else who is not on the Engineers list is refused.
--
-- To undo: drop function if exists public.set_my_engineer_color(text);

create or replace function public.set_my_engineer_color(p_color text)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $fn$
declare
  v_id    uuid;
  v_name  text;
  v_color text := lower(btrim(coalesce(p_color, '')));
begin
  if auth.uid() is null or not (select public.is_active()) then
    raise exception 'Only an active account can choose a colour.' using errcode = 'insufficient_privilege';
  end if;
  if v_color !~ '^#[0-9a-f]{6}$' then
    raise exception 'That is not a colour (use one like #2a78d6).' using errcode = 'check_violation';
  end if;

  select e.id into v_id from engineers e where e.profile_id = auth.uid();
  if v_id is null then
    select coalesce(nullif(btrim(p.display_name), ''), public.derive_display_name(p.full_name, p.email))
      into v_name
      from profiles p
     where p.id = auth.uid() and p.status = 'active' and p.role_key = 'engineer';
    if v_name is null then
      raise exception 'You are not on the Engineers list. An admin can add you under Settings -> Engineers.' using errcode = 'insufficient_privilege';
    end if;
    insert into engineers (name, phone, color, profile_id)
    values (v_name, '', v_color, auth.uid())
    returning id into v_id;
    return v_id;
  end if;

  update engineers set color = v_color where id = v_id;
  return v_id;
end;
$fn$;
revoke all on function public.set_my_engineer_color(text) from public, anon;
grant execute on function public.set_my_engineer_color(text) to authenticated;
