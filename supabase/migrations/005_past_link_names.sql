-- 005: names of past trainers / clients.
-- Profiles are only readable while a link is active, so after a trainer and client stop working
-- together neither side could see the other's name any more. This returns ONLY the display name of
-- people you have (or had) an accepted link with. Nothing else about them, and nothing about anyone else.
-- Run in the Supabase SQL editor (staging first, live at release). Safe to run again.

create or replace function public.linked_names()
returns table (id uuid, display_name text)
language sql stable security definer set search_path = '' as $$
  select distinct p.id, p.display_name
    from public.coach_links l
    join public.profiles p
      on p.id = case when l.trainer_id = auth.uid() then l.client_id else l.trainer_id end
   where (l.trainer_id = auth.uid() or l.client_id = auth.uid())
     and l.client_id is not null
     and l.status <> 'pending';
$$;

revoke execute on function public.linked_names() from public, anon;
grant execute on function public.linked_names() to authenticated;
