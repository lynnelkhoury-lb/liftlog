-- 003: trainers don't see each other's programs.
-- A client can have several trainers. Each trainer now sees only:
--   - the client's own programs (written by the client), and
--   - the programs that trainer assigned,
-- plus the workouts logged in those programs. Programs (and their logs) from another trainer stay hidden.
-- The client always sees everything of their own. Run in the Supabase SQL editor (staging first,
-- live at release). Safe to run again.

drop policy if exists "programs read" on public.programs;
create policy "programs read" on public.programs for select to authenticated
  using (
    owner_id = (select auth.uid())
    or (public.is_coach_of(owner_id) and author_id in ((select auth.uid()), owner_id))
  );

drop policy if exists "logs read" on public.program_logs;
create policy "logs read" on public.program_logs for select to authenticated
  using (
    user_id = (select auth.uid())
    or (public.is_coach_of(user_id) and exists (
          select 1 from public.programs p
           where p.id = program_logs.program_id
             and p.owner_id = program_logs.user_id
             and p.author_id in ((select auth.uid()), p.owner_id)))
  );
