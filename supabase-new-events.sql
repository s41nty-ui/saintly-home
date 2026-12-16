-- The Saintly Home: also notify the family when a new event is added to the calendar.
-- Paste all of this into Supabase > SQL Editor and click Run. Run it once.
-- (supabase-notifications.sql already includes this for a fresh setup.)
create or replace function public.notify_item() returns trigger language plpgsql security definer set search_path = public as $$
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
