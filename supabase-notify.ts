// The Saintly Home: Supabase Edge Function "notify".
// Sends notifications for new messages, to-dos given to someone, new events, and events coming up.
// Paste this into Supabase > Edge Functions > Deploy a new function > Via Editor, name it notify,
// and turn OFF "Verify JWT" (the database proves who it is with its own key instead).
import webpush from 'npm:web-push@3.6.7';
import { createClient } from 'npm:@supabase/supabase-js@2';

const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
const APP = 'https://s41nty-ui.github.io/saintly-home/';
const TZ = 'Europe/London';

type Member = { id: string; name: string; email: string | null; gone: boolean };

// Read the private settings, making the notification keys the first time.
async function config() {
  let { data } = await db.from('push_config').select('*').eq('id', 1).single();
  if (data && !data.vapid_public) {
    const k = webpush.generateVAPIDKeys();
    await db.from('push_config').update({ vapid_public: k.publicKey, vapid_private: k.privateKey }).eq('id', 1).is('vapid_public', null);
    ({ data } = await db.from('push_config').select('*').eq('id', 1).single());
  }
  return data!;
}

// "2026-12-05 18:30" in UK time.
function ukTime(t: number) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date(t)).map(x => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
}
function niceDay(d: string) {
  const today = ukTime(Date.now()).slice(0, 10), tomorrow = ukTime(Date.now() + 86400e3).slice(0, 10);
  if (d === today) return 'today';
  if (d === tomorrow) return 'tomorrow';
  const [y, m, day] = d.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, day)).toLocaleDateString('en-GB', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' });
}
const cut = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

async function send(to: string[], msg: { title: string; body: string; url: string; tag: string }, ttl: number) {
  if (!to.length) return;
  const { data: subs } = await db.from('push_subs').select('endpoint, sub').in('member_id', to);
  await Promise.all((subs || []).map(s =>
    webpush.sendNotification(s.sub, JSON.stringify(msg), { TTL: ttl }).catch(async err => {
      // This phone has turned notifications off or the app was removed: forget it.
      if (err.statusCode === 404 || err.statusCode === 410) await db.from('push_subs').delete().eq('endpoint', s.endpoint);
      else console.error('push failed', err.statusCode, err.body);
    })));
}

async function item(b: { kind: string; id: string; data: Record<string, string>; by: string }, people: Member[]) {
  const live = people.filter(p => !p.gone), by = live.find(p => p.email && p.email === b.by);
  const name = (id: string) => live.find(p => p.id === id)?.name || 'Someone';
  if (b.kind === 'messages') {
    const from = by ? by.id : b.data.who;
    await send(live.filter(p => p.id !== from).map(p => p.id),
      { title: `${name(from)} wrote`, body: cut(b.data.text || '', 160), url: '#messages', tag: b.id }, 86400);
  } else if (b.kind === 'chores') {
    const who = b.data.who;
    if (!who || who === by?.id || !live.some(p => p.id === who)) return;
    await send([who],
      { title: 'New to-do for you', body: `${cut(b.data.title || '', 100)}, due ${niceDay(b.data.due)}${by ? ` (from ${by.name})` : ''}`, url: '#chores', tag: b.id }, 86400);
  } else if (b.kind === 'events') {
    // A new event on the calendar: tell the person it's for, or everyone if it's for the whole family
    // (never whoever added it).
    const d = b.data, day = d.date ? niceDay(d.date) : '';
    const when = day ? day[0].toUpperCase() + day.slice(1) + (d.time ? ` at ${d.time}` : '') : '';
    const forOne = d.who && live.some(p => p.id === d.who);
    await send((forOne ? live.filter(p => p.id === d.who) : live).filter(p => p.id !== by?.id).map(p => p.id),
      { title: `${by ? by.name : 'Someone'} added an event`, body: cut(d.title || 'Event', 100) + (when ? `, ${when}` : ''), url: '#events', tag: `new-${b.id}` }, 86400);
  }
}

// "2026-12-05 18:30" moved by some minutes (UK clock time, worked out as plain clock arithmetic).
function shift(at: string, min: number) {
  const [d, t] = at.split(' '), [y, m, day] = d.split('-').map(Number), [h, mi] = t.split(':').map(Number);
  return new Date(Date.UTC(y, m - 1, day, h, mi) + min * 60e3).toISOString().slice(0, 16).replace('T', ' ');
}
// Each event says when to remind (minutes before it starts, or "none"). All-day events start at 8am.
// Events made before the Reminder setting: 1 hour before, or 8am for all-day events.
async function reminders(people: Member[]) {
  const now = ukTime(Date.now());
  const { data: events } = await db.from('items').select('id, data').eq('kind', 'events').eq('deleted', false);
  const live = people.filter(p => !p.gone);
  for (const e of events || []) {
    const d = e.data as Record<string, string>;
    if (!d.date || d.remind === 'none') continue;
    const before = Number(d.remind ?? (d.time ? 60 : 0)) || 0;
    const start = `${d.date} ${d.time || '08:00'}`;
    const end = d.time ? shift(start, before ? 0 : 10) : `${d.date} 23:59`;
    if (!(shift(start, -before) <= now && now < end)) continue;
    const { error } = await db.from('reminders_sent').insert({ key: `${e.id}|${d.date}|${d.time || ''}|${before}` });
    if (error) continue; // already reminded
    const day = niceDay(d.date), when = day[0].toUpperCase() + day.slice(1) + (d.time ? ` at ${d.time}` : '');
    const to = d.who && live.some(p => p.id === d.who) ? [d.who] : live.map(p => p.id);
    await send(to, { title: cut(d.title || 'Event', 100), body: when, url: '#events', tag: e.id }, 3600);
  }
  await db.from('reminders_sent').delete().lt('at', new Date(Date.now() - 30 * 86400e3).toISOString());
}

Deno.serve(async req => {
  const c = await config();
  if (!c || req.headers.get('x-notify-secret') !== c.secret) return new Response('Not allowed', { status: 401 });
  webpush.setVapidDetails(APP, c.vapid_public, c.vapid_private);
  const b = await req.json().catch(() => ({}));
  const { data: people } = await db.from('members').select('id, name, email, gone');
  if (b.job === 'reminders') await reminders(people || []);
  else if (b.kind) await item(b, people || []);
  return new Response('ok');
});
