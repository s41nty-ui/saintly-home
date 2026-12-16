-- The Saintly Home: notifications (new messages, to-dos given to someone, new events, event reminders).
-- Paste all of this into Supabase > SQL Editor and click Run. Run it once, after supabase-setup.sql.
-- Then create the Edge Function "notify" from supabase-notify.ts.

create extension if not exists pg_net;
create extension if not exists pg_cron;

-- Private settings: the key that lets the database call the notify function, and the
-- notification keys (made by the notify function the first time it runs). No one can read this from the app.
create table public.push_config (
  id            int primary key default 1 check (id = 1),
  secret        text not null default encode(extensions.gen_random_bytes(24), 'hex'),
  vapid_public  text,
  vapid_private text
);
insert into public.push_config default values;
alter table public.push_config enable row level security;

-- Each phone that has turned notifications on, and whose it is.
create table public.push_subs (
  endpoint   text primary key,
  member_id  text not null references public.members(id) on delete cascade,
  sub        jsonb not null,
  created_at timestamptz not null default now()
);
alter table public.push_subs enable row level security;

-- Event reminders already sent, so each is only sent once.
create table public.reminders_sent (
  key text primary key,
  at  timestamptz not null default now()
);
alter table public.reminders_sent enable row level security;

revoke all on public.push_config, public.push_subs, public.reminders_sent from anon, authenticated;
-- The notify function reads and writes these with the service role.
grant select, insert, update, delete on public.push_config, public.push_subs, public.reminders_sent to service_role;
grant select on public.members, public.items to service_role;

-- The app asks for the public notification key before turning notifications on.
create function public.push_key() returns text language sql stable security definer set search_path = public as $$
  select vapid_public from push_config where is_member()
$$;

-- Turn notifications on or off for this phone.
create function public.save_push(p_sub jsonb) returns boolean language plpgsql security definer set search_path = public as $$
declare me text;
begin
  select id into me from members where email = my_email() and not gone;
  if me is null or coalesce(p_sub->>'endpoint', '') = '' then return false; end if;
  insert into push_subs (endpoint, member_id, sub) values (p_sub->>'endpoint', me, p_sub)
  on conflict (endpoint) do update set member_id = excluded.member_id, sub = excluded.sub;
  return true;
end $$;

create function public.drop_push(p_endpoint text) returns void language sql security definer set search_path = public as $$
  delete from push_subs where endpoint = p_endpoint
$$;

revoke execute on function public.push_key(), public.save_push(jsonb), public.drop_push(text) from public, anon;
grant execute on function public.push_key(), public.save_push(jsonb), public.drop_push(text) to authenticated;

-- Calls the notify function.
create function public.call_notify(body jsonb) returns void language sql security definer set search_path = public as $$
  select null from (select net.http_post(
    url     := 'https://avanmoxzhsfpubgqtjpw.supabase.co/functions/v1/notify',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-notify-secret', (select secret from push_config)),
    body    := body,
    timeout_milliseconds := 20000
  )) x
$$;
revoke execute on function public.call_notify(jsonb) from public, anon, authenticated;

-- When a message is posted, an event is added, or a to-do is given to someone, ask the notify function to tell them.
create function public.notify_item() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.deleted then return new; end if;
  if (new.kind in ('messages', 'events') and tg_op = 'INSERT')
     or (new.kind = 'chores'
         and coalesce(new.data->>'who', '') <> ''
         and coalesce(new.data->>'done', 'false') <> 'true'
         and (tg_op = 'INSERT' or new.data->>'who' is distinct from old.data->>'who')) then
    perform call_notify(jsonb_build_object('kind', new.kind, 'id', new.id, 'data', new.data, 'by', my_email()));
  end if;
  return new;
end $$;
create trigger items_notify after insert or update on public.items for each row execute function public.notify_item();

-- Every 5 minutes, check for events coming up.
select cron.schedule('saintly-reminders', '*/5 * * * *', $$select public.call_notify('{"job":"reminders"}'::jsonb)$$);
