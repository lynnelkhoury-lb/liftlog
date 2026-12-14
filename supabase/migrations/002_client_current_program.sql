-- 002: current program, set from either side.
--   The client picks it in their app (saved in their private settings, with the time they picked it).
--   A trainer can set it too: that choice is saved on the coach link, because a trainer can't write
--   the client's settings. The client's app applies it when it opens. The most recent choice wins.
-- Run in the Supabase SQL editor (staging first, live at release). Safe to run again.

-- the trainer's choice, on the link between them
alter table public.coach_links
  add column if not exists current_program text,
  add column if not exists current_set_at  timestamptz;

-- a linked trainer reads just the client's current program (and when they chose it), nothing else
drop function if exists public.client_current_program(uuid);
create function public.client_current_program(athlete uuid)
returns table (program text, set_at text)
language sql stable security definer set search_path = '' as $$
  select d.data -> 'settings' ->> 'currentProgram', d.data -> 'settings' ->> 'currentSetAt'
    from public.user_data d
   where d.user_id = athlete and public.is_coach_of(athlete);
$$;

-- a trainer sets their client's current program
create or replace function public.set_client_current_program(athlete uuid, program text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  update public.coach_links set current_program = program, current_set_at = now()
   where trainer_id = auth.uid() and client_id = athlete and status = 'active';
  if not found then raise exception 'This person is not your client'; end if;
end $$;

revoke execute on function public.client_current_program(uuid), public.set_client_current_program(uuid, text) from public, anon;
grant execute on function public.client_current_program(uuid), public.set_client_current_program(uuid, text) to authenticated;
