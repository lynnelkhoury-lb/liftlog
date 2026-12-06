-- Lift Log database. Paste into Supabase: SQL Editor -> New query -> Run. Safe to run again.
--
-- Layout (built for v1 = solo athletes today, v2 = trainers + clients later):
--   profiles      one row per account: display name + whether they coach. Visible to linked trainer/client.
--   user_data     one private row per account: personal profile, bodyweight, settings.
--   programs      one row per program. owner_id = the athlete who trains it; author_id = who wrote it
--                 (the athlete, or a trainer who assigned it). A trainer's template library = programs they own.
--   program_logs  one row per athlete per program: logged sets, weights, reps, notes, completed workouts.
--   coach_links   trainer <-> client relationship (invite -> active -> ended). This is what lets a trainer
--                 read a client's data and assign programs to them; nothing is shared without it.
-- Saving only rewrites the rows that changed (usually one program's logs), so payloads stay small as history grows.

-- =====================================================================================
-- Tables
-- =====================================================================================
create table if not exists public.profiles (
  id           uuid primary key references auth.users (id) on delete cascade,
  display_name text not null default '',
  is_trainer   boolean not null default false,
  created_at   timestamptz not null default now()
);

create table if not exists public.user_data (
  user_id    uuid primary key references auth.users (id) on delete cascade,
  data       jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  constraint user_data_size check (pg_column_size(data) < 5000000)
);

create table if not exists public.programs (
  id         uuid primary key,
  owner_id   uuid not null references auth.users (id) on delete cascade,
  author_id  uuid not null default auth.uid() references auth.users (id) on delete cascade,
  source_id  uuid references public.programs (id) on delete set null,  -- the trainer template it was copied from
  data       jsonb not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint programs_size check (pg_column_size(data) < 1000000)
);
create index if not exists programs_owner_idx  on public.programs (owner_id);
create index if not exists programs_author_idx on public.programs (author_id);
create index if not exists programs_source_idx on public.programs (source_id);

create table if not exists public.program_logs (
  user_id    uuid not null references auth.users (id) on delete cascade,
  program_id uuid not null references public.programs (id) on delete cascade,
  data       jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  primary key (user_id, program_id),
  constraint program_logs_size check (pg_column_size(data) < 5000000)
);
create index if not exists program_logs_program_idx on public.program_logs (program_id);

create table if not exists public.coach_links (
  id           uuid primary key default gen_random_uuid(),
  trainer_id   uuid not null references auth.users (id) on delete cascade,
  client_id    uuid references auth.users (id) on delete cascade,      -- empty until the client accepts
  invite_email text,                                                    -- optional: only this email may accept
  invite_code  text not null unique default substr(replace(gen_random_uuid()::text, '-', ''), 1, 12),
  status       text not null default 'pending' check (status in ('pending', 'active', 'ended')),
  created_at   timestamptz not null default now(),
  accepted_at  timestamptz,
  ended_at     timestamptz
);
create unique index if not exists coach_links_pair_idx on public.coach_links (trainer_id, client_id) where status <> 'ended';
create index if not exists coach_links_client_idx  on public.coach_links (client_id) where status = 'active';

-- =====================================================================================
-- Helpers (security definer so policies can check links without recursive RLS lookups)
-- =====================================================================================
create or replace function public.is_coach_of(athlete uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.coach_links l
                 where l.trainer_id = auth.uid() and l.client_id = athlete and l.status = 'active');
$$;

create or replace function public.is_linked(other uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.coach_links l
                 where l.status = 'active'
                   and ((l.trainer_id = auth.uid() and l.client_id = other)
                     or (l.client_id = auth.uid() and l.trainer_id = other)));
$$;

-- A client accepts a trainer's invite code (the only way client_id can be set on a link).
create or replace function public.accept_coach_invite(code text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare link_id uuid;
begin
  update public.coach_links
     set client_id = auth.uid(), status = 'active', accepted_at = now()
   where invite_code = code and status = 'pending' and client_id is null
     and trainer_id <> auth.uid()
     and (invite_email is null or lower(invite_email) = lower(auth.jwt() ->> 'email'))
  returning id into link_id;
  if link_id is null then raise exception 'Invite not found, already used, or meant for another email'; end if;
  return link_id;
end $$;

-- Either side can end the relationship; the trainer immediately loses access to the client's data.
create or replace function public.end_coach_link(link uuid) returns void
language sql security definer set search_path = '' as $$
  update public.coach_links set status = 'ended', ended_at = now()
   where id = link and status <> 'ended' and (trainer_id = auth.uid() or client_id = auth.uid());
$$;

-- Stale-write guard: a device that was offline sends an OLDER copy -> keep the newer row instead.
create or replace function public.keep_newest() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.updated_at < old.updated_at then
    return null;
  end if;
  return new;
end $$;

drop trigger if exists keep_newest on public.user_data;
create trigger keep_newest before update on public.user_data    for each row execute function public.keep_newest();
drop trigger if exists keep_newest on public.programs;
create trigger keep_newest before update on public.programs     for each row execute function public.keep_newest();
drop trigger if exists keep_newest on public.program_logs;
create trigger keep_newest before update on public.program_logs for each row execute function public.keep_newest();

-- Create the profile row automatically when someone signs up.
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id, display_name)
  values (new.id, coalesce(new.raw_user_meta_data ->> 'name', ''))
  on conflict (id) do nothing;
  return new;
end $$;
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users for each row execute function public.handle_new_user();

-- =====================================================================================
-- Row Level Security: every table is closed unless a policy below opens it.
-- =====================================================================================
alter table public.profiles     enable row level security;
alter table public.user_data    enable row level security;
alter table public.programs     enable row level security;
alter table public.program_logs enable row level security;
alter table public.coach_links  enable row level security;

-- profiles: see yourself and people you are actively linked with; edit only yourself.
drop policy if exists "profiles read"   on public.profiles;
drop policy if exists "profiles update" on public.profiles;
create policy "profiles read"   on public.profiles for select to authenticated
  using (id = (select auth.uid()) or public.is_linked(id));
create policy "profiles update" on public.profiles for update to authenticated
  using (id = (select auth.uid())) with check (id = (select auth.uid()));

-- user_data: yours to read/write; your active trainer can read it.
drop policy if exists "user_data read"   on public.user_data;
drop policy if exists "user_data insert" on public.user_data;
drop policy if exists "user_data update" on public.user_data;
drop policy if exists "user_data delete" on public.user_data;
create policy "user_data read"   on public.user_data for select to authenticated
  using (user_id = (select auth.uid()) or public.is_coach_of(user_id));
create policy "user_data insert" on public.user_data for insert to authenticated with check (user_id = (select auth.uid()));
create policy "user_data update" on public.user_data for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "user_data delete" on public.user_data for delete to authenticated using (user_id = (select auth.uid()));

-- programs: athletes manage their own; a trainer can read their clients' programs,
-- create programs for them (assign) and edit the ones they wrote.
drop policy if exists "programs read"   on public.programs;
drop policy if exists "programs insert" on public.programs;
drop policy if exists "programs update" on public.programs;
drop policy if exists "programs delete" on public.programs;
create policy "programs read" on public.programs for select to authenticated
  using (owner_id = (select auth.uid()) or public.is_coach_of(owner_id));
create policy "programs insert" on public.programs for insert to authenticated
  with check (author_id = (select auth.uid()) and (owner_id = (select auth.uid()) or public.is_coach_of(owner_id)));
create policy "programs update" on public.programs for update to authenticated
  using (owner_id = (select auth.uid()) or (author_id = (select auth.uid()) and public.is_coach_of(owner_id)))
  with check (owner_id = (select auth.uid()) or (author_id = (select auth.uid()) and public.is_coach_of(owner_id)));
create policy "programs delete" on public.programs for delete to authenticated
  using (owner_id = (select auth.uid()));

-- program_logs: only the athlete writes their training; their active trainer can read it.
drop policy if exists "logs read"   on public.program_logs;
drop policy if exists "logs insert" on public.program_logs;
drop policy if exists "logs update" on public.program_logs;
drop policy if exists "logs delete" on public.program_logs;
create policy "logs read"   on public.program_logs for select to authenticated
  using (user_id = (select auth.uid()) or public.is_coach_of(user_id));
create policy "logs insert" on public.program_logs for insert to authenticated with check (user_id = (select auth.uid()));
create policy "logs update" on public.program_logs for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "logs delete" on public.program_logs for delete to authenticated using (user_id = (select auth.uid()));

-- coach_links: both sides can see their links; trainers create invites and can withdraw pending ones.
-- Accepting and ending go through the functions above (so nobody can attach themselves to someone else).
drop policy if exists "links read"   on public.coach_links;
drop policy if exists "links invite" on public.coach_links;
drop policy if exists "links cancel" on public.coach_links;
create policy "links read"   on public.coach_links for select to authenticated
  using (trainer_id = (select auth.uid()) or client_id = (select auth.uid()));
create policy "links invite" on public.coach_links for insert to authenticated
  with check (trainer_id = (select auth.uid()) and client_id is null and status = 'pending');
create policy "links cancel" on public.coach_links for delete to authenticated
  using (trainer_id = (select auth.uid()) and status = 'pending');

-- =====================================================================================
-- Grants: signed-out visitors get nothing; signed-in users get only what the policies allow.
-- =====================================================================================
revoke all on public.profiles, public.user_data, public.programs, public.program_logs, public.coach_links from anon;
grant select, update                 on public.profiles     to authenticated;
grant select, insert, update, delete on public.user_data    to authenticated;
grant select, insert, update, delete on public.programs     to authenticated;
grant select, insert, update, delete on public.program_logs to authenticated;
grant select, insert, delete         on public.coach_links  to authenticated;

revoke execute on function public.is_coach_of(uuid), public.is_linked(uuid), public.accept_coach_invite(text),
  public.end_coach_link(uuid), public.keep_newest(), public.handle_new_user() from public, anon;
grant execute on function public.is_coach_of(uuid), public.is_linked(uuid), public.accept_coach_invite(text),
  public.end_coach_link(uuid) to authenticated;
