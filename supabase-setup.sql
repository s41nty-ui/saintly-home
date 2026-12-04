-- The Saintly Home: shared family data.
-- Paste all of this into Supabase > SQL Editor and click Run. Safe to run once on a new project.

-- Family members. Only people listed here (by email) can see or change anything.
create table public.members (
  id         text primary key,
  name       text not null check (char_length(name) between 1 and 20),
  colour     text not null default '#55655a',
  email      text unique check (email = lower(email)),
  is_admin   boolean not null default false,
  gone       boolean not null default false,
  created_at timestamptz not null default now()
);

-- Chores, done-log, shopping, events and messages. One row per entry.
create table public.items (
  id         text primary key,
  kind       text not null check (kind in ('chores','log','shop','events','messages')),
  data       jsonb not null,
  deleted    boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create function public.touch() returns trigger language plpgsql as $$
begin new.updated_at := now(); return new; end $$;
create trigger items_touch before update on public.items for each row execute function public.touch();

-- Who is asking (the email they proved they own with the emailed code).
create function public.my_email() returns text language sql stable as $$
  select lower(coalesce(auth.jwt() ->> 'email', ''))
$$;

create function public.is_member() returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from members where email = my_email() and not gone)
$$;

create function public.is_admin() returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from members where email = my_email() and is_admin and not gone)
$$;

-- The very first person to sign in becomes the one who manages the family list. Only works while the list is empty.
create function public.become_first_admin(p_id text, p_name text, p_colour text) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if my_email() = '' then return false; end if;
  lock table members in exclusive mode;
  if exists (select 1 from members) then return false; end if;
  insert into members (id, name, colour, email, is_admin) values (p_id, p_name, p_colour, my_email(), true);
  return true;
end $$;

-- Lets the app tell "no family set up yet" apart from "you're not on the list". Reveals nothing else.
create function public.family_exists() returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from members)
$$;

alter table public.members enable row level security;
alter table public.items   enable row level security;

create policy "family can see the family"   on public.members for select to authenticated using (is_member());
create policy "admin adds people"           on public.members for insert to authenticated with check (is_admin());
create policy "admin changes people"        on public.members for update to authenticated using (is_admin()) with check (is_admin());
create policy "admin deletes people"        on public.members for delete to authenticated using (is_admin());

create policy "family can see entries"      on public.items for select to authenticated using (is_member());
create policy "family adds entries"         on public.items for insert to authenticated with check (is_member());
create policy "family changes entries"      on public.items for update to authenticated using (is_member()) with check (is_member());

revoke all on public.members, public.items from anon;
grant select, insert, update, delete on public.members to authenticated;
grant select, insert, update on public.items to authenticated;
revoke execute on function public.become_first_admin(text, text, text) from public, anon;
grant execute on function public.become_first_admin(text, text, text) to authenticated;
revoke execute on function public.family_exists() from public, anon;
grant execute on function public.family_exists() to authenticated;

-- Let phones hear about changes straight away.
alter publication supabase_realtime add table public.members, public.items;
