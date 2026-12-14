-- 004: a client can have several current programs: one of their own and one from each trainer.
-- The client's app stores them in settings.currentBySource = { "self" | <trainer id>: { pid, at } }.
-- A trainer may read only two of those: the client's own current program and the one from that trainer
-- (never another trainer's). Older data with a single settings.currentProgram comes back as 'legacy'.
-- Replaces the reader from 002. Run in the Supabase SQL editor (staging first, live at release).
-- Safe to run again.

drop function if exists public.client_current_program(uuid);
create function public.client_current_program(athlete uuid)
returns table (source text, program text, set_at text)
language sql stable security definer set search_path = '' as $$
  select e.k, e.v ->> 'pid', e.v ->> 'at'
    from public.user_data d,
         jsonb_each(coalesce(d.data -> 'settings' -> 'currentBySource', '{}'::jsonb)) as e(k, v)
   where d.user_id = athlete and public.is_coach_of(athlete)
     and e.k in ('self', auth.uid()::text)
  union all
  select 'legacy', d.data -> 'settings' ->> 'currentProgram', d.data -> 'settings' ->> 'currentSetAt'
    from public.user_data d
   where d.user_id = athlete and public.is_coach_of(athlete)
     and d.data -> 'settings' -> 'currentBySource' is null;
$$;

revoke execute on function public.client_current_program(uuid) from public, anon;
grant execute on function public.client_current_program(uuid) to authenticated;
