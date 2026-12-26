-- The Saintly Home: Sunderland fixtures on the calendar.
-- Paste all of this into Supabase > SQL Editor and click Run. Run it once, after the "fixtures" function is deployed.

-- The fixtures function adds and updates calendar events.
grant select, insert, update on public.items to service_role;
grant select on public.push_config to service_role;

-- No "new event" notification for fixtures (event reminders still work).
create or replace function public.notify_item() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.deleted then return new; end if;
  if (new.kind in ('messages', 'events') and tg_op = 'INSERT' and coalesce(new.data->>'src', '') <> 'fixtures')
     or (new.kind = 'chores'
         and coalesce(new.data->>'who', '') <> ''
         and coalesce(new.data->>'done', 'false') <> 'true'
         and (tg_op = 'INSERT' or new.data->>'who' is distinct from old.data->>'who')) then
    perform call_notify(jsonb_build_object('kind', new.kind, 'id', new.id, 'data', new.data, 'by', my_email()));
  end if;
  return new;
end $$;

-- Calls the fixtures function.
create or replace function public.call_fixtures() returns void language sql security definer set search_path = public as $$
  select null from (select net.http_post(
    url     := 'https://avanmoxzhsfpubgqtjpw.supabase.co/functions/v1/fixtures',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-notify-secret', (select secret from push_config)),
    body    := '{}'::jsonb,
    timeout_milliseconds := 20000
  )) x
$$;
revoke execute on function public.call_fixtures() from public, anon, authenticated;

-- Every day at 6am (UK winter time; 7am in summer), check for new games and moved kick-off times.
select cron.schedule('saintly-fixtures', '0 6 * * *', $$select public.call_fixtures()$$);

-- And once now, so the games show up straight away.
select public.call_fixtures();
