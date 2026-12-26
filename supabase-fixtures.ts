// The Saintly Home: Supabase Edge Function "fixtures".
// Puts Sunderland's upcoming games on the family calendar (for Everyone, reminder 1 hour before)
// and keeps kick-off times up to date. The database runs it once a day (see supabase-fixtures.sql).
// Paste this into Supabase > Edge Functions > Deploy a new function > Via Editor, name it fixtures,
// and turn OFF "Verify JWT" (the database proves who it is with its own key instead).
// Needs the secret FOOTBALL_DATA_KEY (the free key from football-data.org).
import { createClient } from 'npm:@supabase/supabase-js@2';

const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
const KEY = Deno.env.get('FOOTBALL_DATA_KEY') || '';
const API = 'https://api.football-data.org/v4';
const TZ = 'Europe/London';

const get = async (path: string) => {
  const r = await fetch(API + path, { headers: { 'X-Auth-Token': KEY } });
  if (!r.ok) throw new Error(`football-data ${path}: ${r.status} ${await r.text()}`);
  return r.json();
};

// Sunderland's id, found from the Premier League or Championship team list.
async function team() {
  for (const c of ['PL', 'ELC']) {
    const { teams } = await get(`/competitions/${c}/teams`);
    const t = teams.find((t: any) => /sunderland/i.test(t.name));
    if (t) return t.id;
  }
  throw new Error('Sunderland not found');
}

// "2026-12-28" and "15:00" in UK time.
function uk(utc: string) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date(utc)).map(x => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}
const name = (t: any) => (t.shortName || t.name || '').replace(/\s+(A?FC)$/i, '');
const OFF = ['POSTPONED', 'CANCELLED', 'SUSPENDED'];

async function sync() {
  const id = await team();
  const from = uk(new Date().toISOString()).date, to = uk(new Date(Date.now() + 365 * 86400e3).toISOString()).date;
  const { matches } = await get(`/teams/${id}/matches?dateFrom=${from}&dateTo=${to}`);
  const { data: rows, error } = await db.from('items').select('id, data, deleted').eq('kind', 'events').like('id', 'safc-%');
  if (error) throw error;
  const have = new Map<string, any>((rows || []).map((r: any) => [r.id, r]));
  let added = 0, changed = 0;
  for (const m of matches) {
    const key = `safc-${m.id}`, old = have.get(key);
    const { date, time } = uk(m.utcDate);
    // SCHEDULED means the kick-off time isn't fixed yet, so it shows as All day until it is.
    const title = `${name(m.homeTeam)} v ${name(m.awayTeam)}` + (m.competition?.code === 'PL' ? '' : ` (${m.competition?.name})`);
    const now = { title, date, time: m.status === 'SCHEDULED' ? '' : time };
    if (OFF.includes(m.status)) {
      // Take postponed games off the calendar; they come back when they get a new date.
      if (old && !old.deleted) { await db.from('items').update({ deleted: true, data: { ...old.data, postponed: true } }).eq('id', key); changed++ }
      continue;
    }
    if (!old) {
      const { error } = await db.from('items').insert({ id: key, kind: 'events', data: { id: key, ...now, who: '', remind: '60', src: 'fixtures' } });
      if (error) throw error;
      added++;
    } else if (old.deleted && !old.data.postponed) {
      continue; // someone deleted it on purpose
    } else if (old.deleted || old.data.title !== now.title || old.data.date !== now.date || (old.data.time || '') !== now.time) {
      // Keep any Who or Reminder change the family made.
      const { postponed, ...data } = old.data;
      const { error } = await db.from('items').update({ deleted: false, data: { ...data, ...now } }).eq('id', key);
      if (error) throw error;
      changed++;
    }
  }
  return { added, changed, games: matches.length };
}

Deno.serve(async req => {
  const { data: c } = await db.from('push_config').select('secret').eq('id', 1).single();
  if (!c || req.headers.get('x-notify-secret') !== c.secret) return new Response('Not allowed', { status: 401 });
  if (!KEY) return new Response('FOOTBALL_DATA_KEY secret is missing', { status: 500 });
  try { return Response.json(await sync()) }
  catch (e) { console.error(e); return new Response(String(e), { status: 500 }) }
});
