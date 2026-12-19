// The Saintly Home: Supabase Edge Function "alexa".
// Lets the family say "Alexa, open home list", then "milk" (or "Alexa, tell home list we need milk") to put things on the shopping list.
// Paste this into Supabase > Edge Functions > Deploy a new function > Via Editor, name it alexa,
// and turn OFF "Verify JWT" (Alexa can't send a Supabase key).
// Needs the secret ALEXA_SKILL_ID (the skill's ID from the Alexa developer console), so only
// your own skill can add things.
import { createClient } from 'npm:@supabase/supabase-js@2';

const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
const SKILL = Deno.env.get('ALEXA_SKILL_ID') || '';

// Best guess at a category from the words in the item; anything else is General.
const GUESS: [string, string[]][] = [
  ['Toiletries', ['toothpaste', 'toothbrush', 'shampoo', 'conditioner', 'soap', 'shower gel', 'deodorant', 'toilet roll', 'toilet paper', 'loo roll', 'razor', 'shaving', 'tissues', 'cotton', 'mouthwash', 'sun cream', 'plasters', 'body wash', 'hand wash']],
  ['Frozen', ['frozen', 'ice cream', 'ice lolly', 'lollies', 'ice cubes', 'fish fingers', 'chips', 'peas', 'pizza']],
  ['Dairy', ['milk', 'cheese', 'butter', 'yoghurt', 'yogurt', 'cream', 'eggs', 'cheddar', 'margarine']],
  ['Meat', ['chicken', 'beef', 'pork', 'lamb', 'mince', 'bacon', 'sausage', 'ham', 'turkey', 'steak', 'gammon', 'burgers', 'meat']],
  ['Bakery', ['bread', 'rolls', 'baps', 'croissant', 'muffin', 'crumpet', 'bagel', 'wraps', 'pitta', 'loaf', 'teacake', 'scones']],
  ['Treats', ['chocolate', 'chocolates', 'sweets', 'crisps', 'biscuit', 'cake', 'cookie', 'doughnut', 'donut', 'popcorn', 'haribo', 'mints', 'toffee', 'fudge', 'jaffa cake', 'kit kat', 'maltesers', 'buttons', 'treat']],
  ['Drinks', ['juice', 'squash', 'water', 'coke', 'cola', 'lemonade', 'beer', 'lager', 'wine', 'gin', 'vodka', 'whisky', 'tea bags', 'coffee', 'cider']],
  ['Fruit & Vegetables', ['apple', 'banana', 'orange', 'grape', 'pear', 'lemon', 'lime', 'strawberry', 'strawberries', 'raspberry', 'raspberries', 'blueberry', 'blueberries', 'melon', 'pineapple', 'mango', 'potato', 'carrot', 'onion', 'garlic', 'tomato', 'lettuce', 'cucumber', 'pepper', 'mushroom', 'broccoli', 'cauliflower', 'cabbage', 'sprout', 'parsnip', 'leek', 'celery', 'spinach', 'courgette', 'avocado', 'salad', 'swede', 'turnip']],
];
const guess = (t: string) => /peanut butter/.test(t) ? 'General' : GUESS.find(([, words]) => words.some(w => new RegExp(`\\b${w}(s|es)?\\b`).test(t)))?.[0] || 'General';

const say = (text: string, end = true) => Response.json({
  version: '1.0',
  response: { outputSpeech: { type: 'PlainText', text }, shouldEndSession: end, ...(end ? {} : { reprompt: { outputSpeech: { type: 'PlainText', text: 'What else do we need?' } } }) },
});
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const key = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();

async function add(raw: string) {
  const title = raw.trim().replace(/^(some|a|an)\s+/i, '').replace(/\s+(please|to the list|to the shopping list|on the list)$/i, '');
  if (/^(no|nope|nothing( else)?|that'?s (it|all|everything)|no thanks?|done|finished|stop)$/i.test(title)) return say('OK.');
  if (!title) return say("Sorry, I didn't catch that. What should I add?", false);
  const nice = title[0].toUpperCase() + title.slice(1);
  const { data: rows, error } = await db.from('items').select('data').eq('kind', 'shop').eq('deleted', false);
  if (error) { console.error(error); return say("Sorry, I couldn't reach the Saintly Home list. Try again in a minute."); }
  if ((rows || []).some(r => !r.data.done && key(r.data.title) === key(title)))
    return say(`${nice} is already on the list. Anything else?`, false);
  const id = uid();
  const { error: e2 } = await db.from('items').insert({ id, kind: 'shop', data: { id, title: nice, cat: guess(key(title)), who: 'alexa' } });
  if (e2) { console.error(e2); return say("Sorry, I couldn't add that. Try again in a minute."); }
  return say(`Added ${title}. Anything else?`, false);
}

Deno.serve(async req => {
  if (req.method !== 'POST') return new Response('Not allowed', { status: 405 });
  let b: any;
  try { b = await req.json(); } catch { return new Response('Bad request', { status: 400 }); }
  // Only our own skill, and only fresh requests (Alexa's rule: within 150 seconds).
  const app = b?.context?.System?.application?.applicationId || b?.session?.application?.applicationId;
  if (!SKILL || app !== SKILL) { console.error('wrong skill id', app); return new Response('Not allowed', { status: 401 }); }
  if (Math.abs(Date.now() - Date.parse(b?.request?.timestamp)) > 150e3) return new Response('Too old', { status: 400 });

  const r = b.request;
  if (r.type === 'LaunchRequest') return say('What do we need?', false);
  if (r.type === 'SessionEndedRequest') return Response.json({ version: '1.0', response: {} });
  if (r.type !== 'IntentRequest') return say('Sorry, something went wrong.');
  switch (r.intent.name) {
    case 'AddItemIntent': return add(r.intent.slots?.Item?.value || '');
    case 'AMAZON.HelpIntent': return say('Say an item, like milk, and I\'ll put it on the Saintly Home shopping list. What do we need?', false);
    case 'AMAZON.NoIntent': case 'AMAZON.StopIntent': case 'AMAZON.CancelIntent': return say('OK.');
    default: return say("Sorry, I can only add things to the shopping list. What do we need?", false);
  }
});
