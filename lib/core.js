import crypto from 'node:crypto';

export const DRAW_AT = Date.UTC(2026, 11, 18, 18, 29, 0); // REOPENED: 11:59 pm IST, Fri 18 Dec 2026 (was Thu 17 Dec)
// Round 2 keys: the 17 Dec draw stays in 'draw'/'assign' untouched; the redraw uses these
export const K = { draw: 'draw:r2', assign: 'assign:r2', drawreport: 'drawreport:r2', drawlock: 'drawlock:r2', notified: 'notified:r2', notifylock: 'notifylock:r2' };
export const TEAM_CHANNEL = 'C09RC7F5Z63'; // #circle-team
// Pairs kept from the 17 Dec draw in the redraw (santa -> giftee, by name). Deeksha already ordered her gift.
export const PINNED = { 'Deeksha Ravi': 'Chitrangad Patil' };
export const MIN = 3, MAX = 10, PRICE_LIMIT = 800;
export const SITE = process.env.SITE_URL || 'https://circle-secret-santa.vercel.app';
export const EMAIL_DOMAIN = '@circlestore.in';

export const TEAM = ["Ankit Misra","Chirag Kataruka","Chitrangad Patil","Sanjana Padmanabhan","Hardik Garbyal","Kashan Khan","Sofi Mudabir Lateef","Shivalika Sinha","Sarvesh Patil","Kasyap Singampalli","Srushti Gangurde","Harvinder Singh","Mridul Mehra","Parag Jagtap","Veer Sharma","Anushka Kapadia","Karun Pahwa","Himanshu Wakode","Sanya Shah","Suvimal Veerendranath","Jayanth Jonathan","Deeksha Ravi","Balaji BS","Saumya Agarwal","Manthan Dalwaii","Janavi Sawadia","Himanshu Agarwal","Ayush Swami","Mohammed Aslam","Vijay Bharathi","Madhvik Nemani","Vishakha Lath","Ayush Dixit","Yohaan Karian","Shashank Upadhyay","Rohan Prasad","Dhanush Gowda","M Mohiyuddin Sakhib","Anisha Jain","Parth Jaiswal","Namrata Suresh","Sambasivarao Velpuri","Akash Reddy L","Smiti Chaurasia","Praveen Kumar","Harshit Malik","Rajveer","K. Vineeth"];

/* ---------- Redis (Upstash REST) ---------- */
const RURL = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const RTOK = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
export async function redis(...cmd) {
  if (!RURL || !RTOK) throw new Error('Database is not connected yet');
  const r = await fetch(RURL, { method: 'POST', headers: { Authorization: `Bearer ${RTOK}`, 'Content-Type': 'application/json' }, body: JSON.stringify(cmd) });
  const j = await r.json();
  if (j.error) throw new Error(j.error);
  return j.result;
}
const parse = s => { try { return s ? JSON.parse(s) : null } catch { return null } };
export async function allPlayers() {
  const flat = (await redis('HGETALL', 'players')) || [];
  const out = {};
  for (let i = 0; i < flat.length; i += 2) out[flat[i]] = parse(flat[i + 1]);
  return out; // email -> player
}

/* ---------- Slack ---------- */
export async function slack(method, body) {
  const tok = process.env.SLACK_BOT_TOKEN;
  if (!tok) throw new Error('Slack bot is not connected yet');
  const isGet = method === 'users.lookupByEmail' || method === 'users.list' || method === 'chat.scheduledMessages.list';
  const url = `https://slack.com/api/${method}` + (isGet ? '?' + new URLSearchParams(body) : '');
  const r = await fetch(url, isGet ? { headers: { Authorization: `Bearer ${tok}` } } :
    { method: 'POST', headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json; charset=utf-8' }, body: JSON.stringify(body) });
  return r.json();
}
export async function dm(userId, text) {
  let j = await slack('chat.postMessage', { channel: userId, text, unfurl_links: false, unfurl_media: false });
  if (!j.ok && j.error === 'ratelimited') { await new Promise(r => setTimeout(r, 1500)); j = await slack('chat.postMessage', { channel: userId, text, unfurl_links: false, unfurl_media: false }); }
  return j;
}

/* ---------- helpers ---------- */
export const token = () => crypto.randomBytes(24).toString('hex');
export const code6 = () => String(crypto.randomInt(0, 1000000)).padStart(6, '0');
export function checkUrl(u) {
  let x; try { x = new URL(String(u).trim()) } catch { return false }
  const h = x.hostname.toLowerCase();
  return x.protocol === 'https:' && (h === 'circlestore.in' || h.endsWith('.circlestore.in'));
}
export function titleFrom(u) {
  try {
    const p = new URL(u).pathname.split('/').filter(Boolean);
    let seg = p.filter(x => /[a-z]/i.test(x) && x.length > 3).pop() || '';
    seg = decodeURIComponent(seg).replace(/[-_]+/g, ' ').replace(/\b[0-9a-f]{6,}\b/gi, '').replace(/\s+/g, ' ').trim();
    return seg ? seg.charAt(0).toUpperCase() + seg.slice(1) : 'Circle product';
  } catch { return 'Circle product' }
}

/* ---------- price check (reads the Product JSON-LD on Circle product pages) ---------- */
function findProduct(node) {
  if (!node || typeof node !== 'object') return null;
  if (Array.isArray(node)) { for (const n of node) { const p = findProduct(n); if (p) return p } return null }
  const t = node['@type']; if (t === 'Product' || (Array.isArray(t) && t.includes('Product'))) return node;
  if (node['@graph']) return findProduct(node['@graph']);
  return null;
}
export async function lookupProduct(url) {
  const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), 9000);
  try {
    const r = await fetch(url, { signal: ctl.signal, redirect: 'follow', headers: { 'User-Agent': 'Mozilla/5.0 (compatible; CircleSecretSanta/1.0)', Accept: 'text/html' } });
    if (r.status === 404 || r.status === 410) return { url, price: null, available: false };
    if (!r.ok) return { url, price: null, available: null };
    const html = await r.text();
    for (const m of html.matchAll(/<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
      let j; try { j = JSON.parse(m[1]) } catch { continue }
      const p = findProduct(j); if (!p) continue;
      const offers = Array.isArray(p.offers) ? p.offers : [p.offers || {}];
      const prices = offers.map(o => Number(o.price ?? o.lowPrice)).filter(n => Number.isFinite(n) && n > 0);
      if (!prices.length) continue;
      const av = offers.map(o => String(o.availability || ''));
      const available = av.some(a => /InStock|LimitedAvailability|PreOrder/i.test(a)) ? true : av.some(a => /OutOfStock|SoldOut|Discontinued/i.test(a)) ? false : null;
      return { url, title: String(p.name || '').slice(0, 120) || titleFrom(url), price: Math.min(...prices), available };
    }
    return { url, price: null, available: null };
  } catch { return { url, price: null, available: null } } finally { clearTimeout(timer) }
}
export function overBudgetText(items) {
  const lines = items.map(it => `• ${it.title} – ₹${it.price.toLocaleString('en-IN')}`).join('\n');
  return `Ho ho hold on! 🎅 Your Secret Santa wishlist wasn't saved because ${items.length === 1 ? 'this pick is' : 'these picks are'} over the ₹800 limit:\n${lines}\nSwap ${items.length === 1 ? 'it' : 'them'} for something ₹800 or less and submit again: ${SITE}`;
}

/* ---------- reminders (scheduled inside Slack, cancelled when someone submits) ---------- */
export const LINK = 'https://circle-secret-santa.vercel.app/?v=2';
export const announceText = f => `Ho ho ho ${f} 🎅 Circle Secret Santa is live!\n👉 ${LINK}\n\n*How it works*\n1. Open the link, pick your name and enter your Circle email\n2. I'll DM you a 6-digit code here. Type it on the site\n3. Add 3–10 Circle product links of things you'd love to get as a gift, each ₹800 or less\n4. Submit before *11:59 pm, Thu 17 Dec*. No list, no Santa 😬\n5. Right after, I'll DM you whose Secret Santa you are, with their wishlist\n6. Buy any one gift from their list on Circle, wrap it and bring it to office on *24 Dec*\n\nWe're doing a small celebration that day, so wear red, green or white 🎄 Keep it hush 🤫`;
// Round 2 reminders (Fri 18 Dec, wishlists close 11:59 pm IST = 18:29 UTC)
export const REMINDERS = [
  { key: 'r2-5h', at: Date.UTC(2026, 11, 18, 13, 29), text: f => `Hey ${f} 🎅 just 5 hours left to grab your second chance at Circle Secret Santa! Wishlists close at 11:59 pm tonight. Add 3+ Circle picks (₹800 or less) here: ${LINK}` },
  { key: 'r2-3h', at: Date.UTC(2026, 11, 18, 15, 29), text: () => `3 hours to go 🎄 Add your Secret Santa wishlist before 11:59 pm tonight and you're in the draw: ${LINK}\n\nWon't be in the office on 24 Dec? That's totally okay! Just make sure the elf you're assigned still gets their gift 🎁` },
  { key: 'r2-1h', at: Date.UTC(2026, 11, 18, 17, 29), text: () => `Only 1 hour left! ⏳ Secret Santa wishlists close at 11:59 pm. ${LINK}` },
  { key: 'r2-30m', at: Date.UTC(2026, 11, 18, 17, 59), text: () => `Last call 🔔 30 minutes left to join Circle Secret Santa. This is the final chance, after 11:59 pm the names get drawn. ${LINK}` },
];
const norm = s => String(s || '').toLowerCase().replace(/\(.*?\)/g, ' ').replace(/[^a-z\s]/g, ' ').replace(/\s+/g, ' ').trim();
export async function slackDirectory() {
  const users = []; let cursor = '';
  for (let i = 0; i < 20; i++) {
    const j = await slack('users.list', { limit: '200', ...(cursor ? { cursor } : {}) });
    if (!j.ok) throw new Error('Slack users.list: ' + j.error);
    users.push(...j.members.filter(m => !m.deleted && !m.is_bot && m.id !== 'USLACKBOT'));
    cursor = j.response_metadata?.next_cursor; if (!cursor) break;
  }
  return users;
}
// Slack accounts checked by hand (Slack names are mostly first names only)
export const SLACK_IDS = {"Ankit Misra": "U08NA3V2S1J", "Chitrangad Patil": "U098RF56NDR", "Sanjana Padmanabhan": "U09K98FEP5J", "Kashan Khan": "U0AQEQB6TAN", "Sofi Mudabir Lateef": "U0A5X51DUSW", "Shivalika Sinha": "U0A5V7EHE3Y", "Sarvesh Patil": "U0BTXSWKU6P", "Srushti Gangurde": "U0C6PM4CQ3B", "Mridul Mehra": "U0CMXUTSV6W", "Suvimal Veerendranath": "U0AFBEDTPQE", "Balaji BS": "U0B0X96JJKU", "Saumya Agarwal": "U0BADB7L1MM", "Manthan Dalwaii": "U0BCB1CCRNG", "Himanshu Agarwal": "U0A6REK7BEU", "Himanshu Wakode": "U09A21GTFKP", "Ayush Swami": "U0A5FMCPC5V", "Ayush Dixit": "U0BQEPB2K0C", "Mohammed Aslam": "U0BGPRVR6HH", "Vijay Bharathi": "U0BMR1YE6CV", "Madhvik Nemani": "U0BNYBHJZ8B", "Vishakha Lath": "U0BQ9457GKG", "Shashank Upadhyay": "U0BS1BRPVT5", "Rohan Prasad": "U0BTWHTC3ND", "Anisha Jain": "U0C1Y52GNBT", "Parth Jaiswal": "U0C209YHJ2G", "Namrata Suresh": "U0C2TBJSF2T", "Sambasivarao Velpuri": "U0C8EM82MFG", "Akash Reddy L": "U0CBND6BESG", "Smiti Chaurasia": "U0CMG7Q7TJM", "Praveen Kumar": "U0CMSRPN0H3", "Harshit Malik": "U0BNRE9MWJF", "K. Vineeth": "U0CP1GQ03ML", "Janavi Sawadia": "U0BE6CQ1D19", "Hardik Garbyal": "U0AS8K5837Z", "M Mohiyuddin Sakhib": "U0C2Q42MLM6", "Rajveer": "U0CP5CE0K8R"};
export function matchTeam(users) {
  const out = {};
  for (const name of TEAM) {
    if (SLACK_IDS[name]) { out[name] = { id: SLACK_IDS[name] }; continue; }
    const n = norm(name), parts = n.split(' ');
    const names = u => [u.real_name, u.profile?.real_name, u.profile?.display_name, u.name].map(norm).filter(Boolean);
    let hits = users.filter(u => names(u).includes(n));
    if (hits.length !== 1) hits = users.filter(u => names(u).some(x => parts.every(p => x.split(' ').includes(p))));
    if (hits.length !== 1 && parts.length > 1) hits = users.filter(u => names(u).some(x => { const xs = x.split(' '); return xs[0] === parts[0] && xs.at(-1) === parts.at(-1) }));
    out[name] = hits.length === 1 ? { id: hits[0].id } : { id: null, count: hits.length };
  }
  return out;
}
export async function dmChannel(userId) {
  const j = await slack('conversations.open', { users: userId });
  return j.ok ? j.channel.id : null;
}
export async function listScheduled(channel) {
  const out = []; let cursor = '';
  for (let i = 0; i < 20; i++) {
    const j = await slack('chat.scheduledMessages.list', { limit: '100', ...(channel ? { channel } : {}), ...(cursor ? { cursor } : {}) });
    if (!j.ok) throw new Error('scheduledMessages.list: ' + j.error);
    out.push(...j.scheduled_messages);
    cursor = j.response_metadata?.next_cursor; if (!cursor) break;
  }
  return out;
}
// Deletes EVERY reminder the bot has queued in this person's DM (tracked or not)
export async function cancelReminders(name, slackId) {
  await redis('HSET', 'remindDone:r2', name, 'cancelled');
  const ids = [...new Set([slackId, SLACK_IDS[name], JSON.parse((await redis('GET', 'slackmap')) || '{}')[name]?.id].filter(Boolean))];
  let deleted = 0;
  for (const id of ids) {
    const ch = await dmChannel(id);
    if (ch) for (const m of await listScheduled(ch)) {
      const j = await slack('chat.deleteScheduledMessage', { channel: ch, scheduled_message_id: m.id });
      if (j.ok) deleted++;
    }
  }
  await redis('HDEL', 'remind:r2', name);
  return deleted;
}

/* ---------- sold-out alert: everything on someone's list sold before the deadline ---------- */
export const soldOutText = f => `Uh oh ${f} 🎅 everything on your Secret Santa wishlist just sold out on Circle. Add a few new picks (₹800 or less) before 11:59 pm tonight (Fri 18 Dec) so your Santa has something to buy: ${LINK}`;
export async function soldOutCheck(force) {
  if (Date.now() >= DRAW_AT) return { skipped: 'after deadline' };
  if ((await redis('GET', 'soldalert:on')) !== '1') return { skipped: 'alerts off' };
  if (!force && !(await redis('SET', 'soldcheck', '1', 'NX', 'EX', '1800'))) return { skipped: 'checked recently' };
  const players = Object.entries(await allPlayers()).filter(([, p]) => p?.items?.length);
  const alerted = new Set((await redis('HKEYS', 'soldalert')) || []);
  const out = [];
  for (const [email, p] of players) {
    if (alerted.has(email)) continue;
    const res = await Promise.all(p.items.map(it => lookupProduct(it.url)));
    if (res.every(r => r.available === false)) {
      const j = p.slackId ? await dm(p.slackId, soldOutText(p.name.split(' ')[0])) : { ok: false };
      await redis('HSET', 'soldalert', email, new Date().toISOString());
      out.push({ name: p.name, dm: !!j.ok });
    }
  }
  return { checked: players.length, alerted: out };
}

/* ---------- combo helper: bundles of the giftee's own picks that fit the ₹800 budget ---------- */
const rupees = n => '₹' + Number(n).toLocaleString('en-IN');
export function wishCombos(items, limit = 800, max = 3) {
  const list = (items || []).filter(it => Number.isFinite(it?.price) && it.price > 0 && it.price <= limit).slice(0, 10);
  const n = list.length, found = [];
  for (let mask = 1; mask < (1 << n); mask++) {
    let total = 0, size = 0;
    for (let i = 0; i < n; i++) if (mask & (1 << i)) { total += list[i].price; size++; }
    if (size < 2 || total > limit) continue;
    // keep only full bundles: nothing else from the list still fits
    let canAdd = false;
    for (let i = 0; i < n && !canAdd; i++) if (!(mask & (1 << i)) && total + list[i].price <= limit) canAdd = true;
    if (!canAdd) found.push({ mask, total, size });
  }
  found.sort((a, b) => b.total - a.total || b.size - a.size);
  const picked = [];
  for (const f of found) {
    // prefer combos that don't overlap much with ones already picked
    if (picked.some(p => p.mask === f.mask)) continue;
    picked.push(f);
    if (picked.length >= max) break;
  }
  return picked.map(f => ({ total: f.total, items: list.filter((_, i) => f.mask & (1 << i)) }));
}
export function comboText(name, items, limit = 800) {
  const combos = wishCombos(items, limit);
  if (!combos.length) return null;
  const first = String(name).split(' ')[0];
  const body = combos.map((c, k) => `*Combo ${k + 1}: ${rupees(c.total)}*\n` + c.items.map(it => `• ${it.title} (${rupees(it.price)}) ${it.url}`).join('\n')).join('\n\n');
  return `💡 *Budget tip for your Secret Santa gift*\nA lot of ${first}'s picks cost well under ${rupees(limit)}, so you don't have to stop at one. You can put together a few things from their list, as long as the total stays within ${rupees(limit)}. Here are some combos from their wishlist:\n\n${body}\n\nPrices are from when ${first} added them, so check the cart total on Circle before you pay. One gift is still totally fine too 🎁`;
}

/* ---------- the draw ---------- */
export function wishText(name, items, same) {
  const lines = items.map((it, i) => `${i + 1}. ${it.title} ${it.url}`).join('\n');
  return (same
    ? `Ho ho ho! 🎅 The Circle Secret Santa names have been redrawn, and good news: you're keeping the same giftee, *${name}*! Go ahead with the gift you've already got.\nTheir wishlist:`
    : `Ho ho ho! 🎅 The Circle Secret Santa names have been *redrawn*, and your new giftee is *${name}*! Forget the match you got on 17 Dec, this one is final.\nTheir wishlist:`) + `\n${lines}\n\nWhat to do: pick any one gift from this list, negotiate and buy it on Circle, wrap it up, and bring it to the office on *24 Dec* if you can. We'll hand out all the gifts together at a small celebration, so wear green, red or white 🎄\nKeep it hush 🤫 You can also see it on the site: ${SITE}`;
}

export async function drawIfDue() {
  if (Date.now() < DRAW_AT) return { due: false };
  const done = parse(await redis('GET', K.draw));
  if (done?.done) return { due: true, done: true, already: true, ...(await notifyPending()) };
  const lock = await redis('SET', K.drawlock, '1', 'NX', 'EX', '240');
  if (!lock) return { due: true, done: false, running: true };
  let count = 0;
  try {
    const players = Object.entries(await allPlayers()).filter(([, p]) => p && p.items?.length >= MIN);
    // shuffle (crypto-random Fisher–Yates) then chain into one loop
    for (let i = players.length - 1; i > 0; i--) { const j = crypto.randomInt(0, i + 1); [players[i], players[j]] = [players[j], players[i]]; }
    // pinned pairs: move each pinned giftee to sit right after their santa in the loop
    for (const [sName, gName] of Object.entries(PINNED)) {
      const gi = players.findIndex(([, p]) => p.name === gName);
      if (gi < 0 || !players.some(([, p]) => p.name === sName)) continue;
      const [g] = players.splice(gi, 1);
      players.splice(players.findIndex(([, p]) => p.name === sName) + 1, 0, g);
    }
    const pairs = players.length >= 2 ? players.map((p, i) => [p, players[(i + 1) % players.length]]) : [];
    if (pairs.length) {
      const args = [];
      for (const [[santa], [rcp]] of pairs) args.push(santa, JSON.stringify({ recipient: rcp }));
      await redis('HSET', K.assign, ...args);
    }
    count = pairs.length;
    await redis('SET', K.draw, JSON.stringify({ done: true, at: new Date().toISOString(), count }));
  } finally {
    await redis('DEL', K.drawlock);
  }
  return { due: true, done: true, count, ...(await notifyPending()) };
}

// Sends each Santa their match (+ budget tip) once. Resumable: if a run times out, the next cron run or site visit carries on.
export async function notifyPending() {
  const total = Number(await redis('HLEN', K.assign)) || 0;
  const doneN = Number(await redis('HLEN', K.notified)) || 0;
  if (!total || doneN >= total) return { sent: doneN, pending: 0 };
  if (!(await redis('SET', K.notifylock, '1', 'NX', 'EX', '70'))) return { sent: doneN, pending: total - doneN, busy: true };
  const failed = [];
  try {
    const players = await allPlayers();
    const flat = (await redis('HGETALL', K.assign)) || [];
    const notified = new Set((await redis('HKEYS', K.notified)) || []);
    const started = Date.now();
    for (let i = 0; i < flat.length; i += 2) {
      const email = flat[i]; if (notified.has(email)) continue;
      if (Date.now() - started > 45000) break;
      const santa = players[email], rcp = players[parse(flat[i + 1])?.recipient];
      if (!santa?.slackId || !rcp) { failed.push(santa?.name || email); continue; }
      const j = await dm(santa.slackId, wishText(rcp.name, rcp.items, PINNED[santa.name] === rcp.name));
      if (!j.ok) { failed.push(santa.name); continue; }
      await redis('HSET', K.notified, email, new Date().toISOString());
      // budget tip: combos from the giftee's list that fit ₹800 (only when 2+ of their picks fit together)
      const tip = comboText(rcp.name, rcp.items, PRICE_LIMIT);
      if (tip) await dm(santa.slackId, tip).catch(() => {});
    }
  } finally {
    await redis('DEL', K.notifylock);
  }
  const sent = Number(await redis('HLEN', K.notified)) || 0;
  await redis('SET', K.drawreport, JSON.stringify({ count: total, sent, failed }));
  return { sent, pending: total - sent, failed };
}

/* ---------- reopen (18 Dec): one channel post + one DM per person, all from the Santa bot ---------- */
export const reopenChannelText = () => `🎅 *Circle Secret Santa is open again, till 11:59 pm tonight (Fri 18 Dec)!*\n\n20 of us missed the deadline, so we're giving everyone one more shot. If you haven't made your wishlist yet, add 3–10 Circle picks (₹800 or less each) here: ${LINK}\n\n*Heads up: because new people are joining, all Secret Santas will be redrawn after tonight's deadline. Ignore the match you got earlier, your new giftee will land in your DMs right after 11:59 pm.*\n\nAlready submitted? Your wishlist is safe, and you can still sign in and edit it.\n\nGifts and the party are still on *24 Dec* in the office 🎄 (wear green, red or white)`;
export const reopenDmText = (f, registered) => registered
  ? `Hey ${f}! 🎄 Quick Secret Santa update: we've reopened wishlists till *11:59 pm tonight (Fri 18 Dec)* so the people who missed it can join, which means *we're redrawing all the matches*.\n\n*Please don't buy anything for the giftee you got earlier, your new match will come here right after the deadline.*\n\nYour wishlist is safe. Feel free to tweak it before tonight: ${LINK}`
  : `Hey ${f}! 🎄 Good news: Circle Secret Santa is open again and you've got *one more chance* to join!\n\nAdd 3–10 Circle picks (₹800 or less each) before *11:59 pm tonight (Fri 18 Dec)* and you're in the draw: ${LINK}\n\nYour giftee will land here right after the deadline. Gifts get handed out in the office on *24 Dec* 🎁`;
