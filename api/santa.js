import { K, DRAW_AT, MIN, MAX, PRICE_LIMIT, TEAM, EMAIL_DOMAIN, redis, allPlayers, slack, dm, token, code6, checkUrl, lookupProduct, overBudgetText, cancelReminders, soldOutCheck, drawIfDue } from '../lib/core.js';

const send = (res, status, body) => { res.status(status).setHeader('Cache-Control', 'no-store'); res.json(body); };
const fail = (res, msg, status = 400) => send(res, status, { ok: false, error: msg });
const parse = s => { try { return s ? JSON.parse(s) : null } catch { return null } };

async function session(tok) {
  if (!tok || typeof tok !== 'string' || tok.length > 100) return null;
  return parse(await redis('GET', 'sess:' + tok));
}
function nameTaken(players, name, email) {
  return Object.entries(players).some(([e, p]) => e !== email && p?.name === name);
}

export default async function handler(req, res) {
  try {
    if (Date.now() >= DRAW_AT) await drawIfDue().catch(() => {});
    const draw = parse(await redis('GET', K.draw)) || {};
    const closed = Date.now() >= DRAW_AT || !!draw.done;

    if (req.method === 'GET' && req.query?.check) {
      const u = String(req.query.check);
      if (!checkUrl(u)) return fail(res, 'Only Circle links please.');
      return send(res, 200, { ok: true, ...(await lookupProduct(u)) });
    }
    if (req.method === 'GET') {
      if (!closed) await soldOutCheck(false).catch(() => {});
      const players = await allPlayers();
      const list = Object.values(players).filter(Boolean).map(p => ({ name: p.name, n: p.items?.length || 0 }));
      return send(res, 200, { ok: true, drawAt: DRAW_AT, drawDone: !!draw.done, closed, players: list });
    }
    if (req.method !== 'POST') return fail(res, 'Method not allowed', 405);

    const b = typeof req.body === 'string' ? parse(req.body) || {} : (req.body || {});
    const act = b.action;

    if (act === 'sendCode') {
      const email = String(b.email || '').trim().toLowerCase();
      if (!email.endsWith(EMAIL_DOMAIN) || email.length > 80) return fail(res, `Use your Circle email (ending in ${EMAIL_DOMAIN}).`);
      const players = await allPlayers();
      const existing = players[email];
      let name = existing?.name || String(b.name || '');
      if (!existing) {
        if (closed) return fail(res, 'Sign-ups are closed. The names have been drawn.');
        if (!TEAM.includes(name)) return fail(res, 'Pick your name from the list first.');
        if (nameTaken(players, name, email)) return fail(res, 'Someone already signed up with that name. Tell Janavi if that wasn’t you.');
      }
      const cd = await redis('SET', 'cd:' + email, '1', 'NX', 'EX', '30');
      if (!cd) return fail(res, 'We just sent you a code. Wait 30 seconds before asking again.');
      const look = await slack('users.lookupByEmail', { email });
      if (!look.ok) return fail(res, 'We couldn’t find a Slack account with that email. Use the email you sign in to Slack with.');
      const code = code6();
      await redis('SET', 'code:' + email, JSON.stringify({ code, name, slackId: look.user.id, tries: 0 }), 'EX', '600');
      const j = await dm(look.user.id, `Your Circle Secret Santa code is *${code}* 🎄\nType it on the site to open your wishlist. It works for 10 minutes.`);
      if (!j.ok) return fail(res, 'The Santa bot couldn’t DM you on Slack. Ask Janavi to check the bot.');
      return send(res, 200, { ok: true });
    }

    if (act === 'verify') {
      const email = String(b.email || '').trim().toLowerCase();
      const rec = parse(await redis('GET', 'code:' + email));
      if (!rec) return fail(res, 'That code has expired. Ask for a new one.');
      if (rec.tries >= 5) { await redis('DEL', 'code:' + email); return fail(res, 'Too many wrong tries. Ask for a new code.'); }
      if (String(b.code || '').trim() !== rec.code) {
        rec.tries++; await redis('SET', 'code:' + email, JSON.stringify(rec), 'KEEPTTL');
        return fail(res, 'That code isn’t right. Check your Slack DM from Secret Santa.');
      }
      await redis('DEL', 'code:' + email);
      const tok = token();
      await redis('SET', 'sess:' + tok, JSON.stringify({ email, name: rec.name, slackId: rec.slackId }), 'EX', String(60 * 60 * 24 * 30));
      return send(res, 200, { ok: true, token: tok });
    }

    const s = await session(b.token);
    if (!s) return fail(res, 'Please sign in again.', 401);

    if (act === 'me') {
      const players = await allPlayers();
      const me = players[s.email] || null;
      let match = null;
      if (draw.done && me) {
        const a = parse(await redis('HGET', K.assign, s.email));
        const r = a && players[a.recipient];
        if (r) match = { name: r.name, items: r.items };
      }
      return send(res, 200, { ok: true, name: me?.name || s.name, items: me?.items || [], registered: !!me, drawDone: !!draw.done, closed, match });
    }

    if (act === 'save') {
      if (closed) return fail(res, 'Sign-ups are closed. The names have been drawn.');
      const players = await allPlayers();
      const name = players[s.email]?.name || s.name;
      if (!TEAM.includes(name)) return fail(res, 'Pick your name from the list first.');
      if (nameTaken(players, name, s.email)) return fail(res, 'Someone already signed up with that name.');
      const urls = Array.isArray(b.items) ? b.items.map(u => String(u || '').trim()).filter(Boolean) : [];
      if (urls.length < MIN) return fail(res, `${MIN} wishes are compulsory. You have ${urls.length}.`);
      if (urls.length > MAX) return fail(res, `${MAX} wishes max.`);
      if (urls.some(u => !checkUrl(u) || u.length > 500)) return fail(res, 'Only Circle links please (https://circlestore.in/…).');
      if (new Set(urls).size < urls.length) return fail(res, 'You’ve added the same link twice.');
      // check every price on Circle before accepting
      const items = await Promise.all(urls.map(lookupProduct));
      const unknown = items.map((it, i) => it.price == null ? i + 1 : 0).filter(Boolean);
      if (unknown.length) return fail(res, `We couldn't read the price for wish ${unknown.join(', ')}. Use the product page link from Circle (it looks like circlestore.in/product/…).`);
      const gone = items.map((it, i) => it.available === false ? i + 1 : 0).filter(Boolean);
      if (gone.length) return fail(res, `Wish ${gone.join(', ')} ${gone.length === 1 ? 'is' : 'are'} already sold out on Circle. Pick something that's still available.`);
      const over = items.filter(it => it.price > PRICE_LIMIT);
      if (over.length) {
        if (s.slackId) await dm(s.slackId, overBudgetText(over)).catch(() => {});
        return fail(res, `Not saved: ${over.map(it => `${it.title} is ₹${it.price.toLocaleString('en-IN')}`).join(', ')}. Every pick must be ₹800 or less. We've sent you the details on Slack too.`, 422);
      }
      await redis('HSET', 'players', s.email, JSON.stringify({ name, email: s.email, slackId: s.slackId, items, updatedAt: Date.now() }));
      await cancelReminders(name, s.slackId).catch(() => {});
      await redis('HDEL', 'soldalert', s.email).catch(() => {});
      return send(res, 200, { ok: true, name, items });
    }

    return fail(res, 'Unknown action');
  } catch (e) {
    return fail(res, e.message || 'Something went wrong', 500);
  }
}
