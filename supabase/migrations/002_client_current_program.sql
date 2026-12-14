-- 002: a trainer can see which program their client is currently on.
-- The client's settings live in user_data, which a trainer only reads when the client shares their
-- profile. This exposes just the current program id, and only to a trainer with an active link.
-- Run once in the Supabase SQL editor (staging first, live at release). Safe to run again.

create or replace function public.client_current_program(athlete uuid) returns text
language sql stable security definer set search_path = '' as $$
  select d.data -> 'settings' ->> 'currentProgram'
    from public.user_data d
   where d.user_id = athlete and public.is_coach_of(athlete);
$$;

revoke execute on function public.client_current_program(uuid) from public, anon;
grant execute on function public.client_current_program(uuid) to authenticated;
