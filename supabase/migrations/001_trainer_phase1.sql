-- Lift Log migration 001: trainer accounts, phase 1 (trainer can follow a client's progress).
-- Run AFTER setup.sql, in the Supabase SQL Editor. Safe to run again.
-- Apply to the STAGING project first; apply to the live project only when releasing phase 1.
-- Everything here is additive: the current app keeps working before and after it runs.
--
-- What changes:
--   1. Either side can start a link: a client can invite their trainer (and a trainer a client).
--   2. Whoever accepts fills the empty side; accepting a client's invite marks you as a trainer.
--   3. A pending invite shows who sent it (name only) so the other person knows what they accept.
--   4. The client decides whether their trainer also sees their personal profile and bodyweight
--      (user_data). Programs and workout logs are always visible to an active trainer.

-- =====================================================================================
-- 1. coach_links: invites from either side, plus the client's sharing choice
-- =====================================================================================
alter table public.coach_links alter column trainer_id drop not null;
alter table public.coach_links add column if not exists created_by uuid references auth.users (id) on delete cascade;
alter table public.coach_links alter column created_by set default auth.uid();
update public.coach_links set created_by = trainer_id where created_by is null;
alter table public.coach_links add column if not exists share_profile boolean not null default false;
do $$ begin
  alter table public.coach_links add constraint coach_links_one_side check (trainer_id is not null or client_id is not null);
exception when duplicate_object then null; end $$;
create index if not exists coach_links_trainer_idx on public.coach_links (trainer_id) where status = 'active';

-- =====================================================================================
-- 2. Functions
-- =====================================================================================
-- Accept an invite code from either side. The empty side becomes you.
create or replace function public.accept_coach_invite(code text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare l public.coach_links%rowtype;
begin
  select * into l from public.coach_links where invite_code = code and status = 'pending' for update;
  if l.id is null then raise exception 'This invite was not found or has already been used'; end if;
  if coalesce(l.trainer_id, l.client_id) = auth.uid() then raise exception 'You cannot accept your own invite'; end if;
  if l.invite_email is not null and lower(l.invite_email) <> lower(auth.jwt() ->> 'email') then
    raise exception 'This invite was sent to a different email address';
  end if;
  if exists (select 1 from public.coach_links x where x.status = 'active'
             and x.trainer_id = coalesce(l.trainer_id, auth.uid()) and x.client_id = coalesce(l.client_id, auth.uid())) then
    raise exception 'You are already linked with this person';
  end if;
  update public.coach_links
     set trainer_id = coalesce(trainer_id, auth.uid()), client_id = coalesce(client_id, auth.uid()),
         status = 'active', accepted_at = now()
   where id = l.id;
  if l.trainer_id is null then update public.profiles set is_trainer = true where id = auth.uid(); end if;
  return l.id;
end $$;

-- What a pending invite is, before accepting it: who sent it and in which role.
create or replace function public.invite_info(code text)
returns table (from_name text, from_role text, status text)
language sql stable security definer set search_path = '' as $$
  select coalesce(nullif(p.display_name, ''), 'Someone'),
         case when l.trainer_id is not null then 'trainer' else 'client' end,
         l.status
    from public.coach_links l
    left join public.profiles p on p.id = coalesce(l.trainer_id, l.client_id)
   where l.invite_code = code;
$$;

-- The client turns sharing of their personal profile / bodyweight on or off.
create or replace function public.set_link_sharing(link uuid, share boolean) returns void
language sql security definer set search_path = '' as $$
  update public.coach_links set share_profile = share
   where id = link and client_id = auth.uid() and status = 'active';
$$;

-- Trainer may read the client's personal profile only when the client shares it.
create or replace function public.coach_sees_profile(athlete uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.coach_links l
                 where l.trainer_id = auth.uid() and l.client_id = athlete and l.status = 'active' and l.share_profile);
$$;

-- =====================================================================================
-- 3. Policies that change
-- =====================================================================================
drop policy if exists "user_data read" on public.user_data;
create policy "user_data read" on public.user_data for select to authenticated
  using (user_id = (select auth.uid()) or public.coach_sees_profile(user_id));

-- invites: a trainer invites (client empty) or a client invites (trainer empty); the creator can withdraw it
drop policy if exists "links invite" on public.coach_links;
drop policy if exists "links cancel" on public.coach_links;
create policy "links invite" on public.coach_links for insert to authenticated
  with check (status = 'pending' and created_by = (select auth.uid()) and (
    (trainer_id = (select auth.uid()) and client_id is null) or (client_id = (select auth.uid()) and trainer_id is null)));
create policy "links cancel" on public.coach_links for delete to authenticated
  using (status = 'pending' and created_by = (select auth.uid()));

-- =====================================================================================
-- 4. Grants
-- =====================================================================================
revoke execute on function public.invite_info(text), public.set_link_sharing(uuid, boolean),
  public.coach_sees_profile(uuid) from public, anon;
grant execute on function public.invite_info(text), public.set_link_sharing(uuid, boolean),
  public.coach_sees_profile(uuid), public.accept_coach_invite(text) to authenticated;
