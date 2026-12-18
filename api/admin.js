import crypto from 'node:crypto';
import { K, PRICE_LIMIT, redis, allPlayers, comboText } from '../lib/core.js';

// Admin-only read of the draws. GET /api/admin?key=...  (only the SHA-256 of the key is stored here)
const KEY_HASH = '55023fcdc750007bffeb3085c65700a450c36b00ccd83317ca62bd258c2d33ba';
const parse = s => { try { return s ? JSON.parse(s) : null } catch { return null } };

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const given = crypto.createHash('sha256').update(String(req.query?.key || '')).digest('hex');
  if (given.length !== KEY_HASH.length || !crypto.timingSafeEqual(Buffer.from(given), Buffer.from(KEY_HASH))) return res.status(401).json({ ok: false });
  try {
    const players = await allPlayers();
    const read = async (hash) => {
      const flat = (await redis('HGETALL', hash)) || [];
      const out = [];
      for (let i = 0; i < flat.length; i += 2) {
        const a = parse(flat[i + 1]);
        out.push({ santa: players[flat[i]]?.name || flat[i], giftee: players[a?.recipient]?.name || a?.recipient || null });
      }
      return out.sort((x, y) => x.santa.localeCompare(y.santa));
    };
    if (req.query?.combos) {
      // preview only: the budget-tip DM each person's Santa would get (nothing is sent)
      const tips = Object.values(players).filter(p => p?.items?.length).map(p => ({ giftee: p.name, prices: p.items.map(i => i.price), tip: comboText(p.name, p.items, PRICE_LIMIT) }));
      return res.status(200).json({ ok: true, withTip: tips.filter(t => t.tip).length, of: tips.length, tips });
    }
    const round = String(req.query?.round || '1');
    const pairs = await read(round === '2' ? K.assign : 'assign');
    const meta = parse(await redis('GET', round === '2' ? K.draw : 'draw'));
    const report = parse(await redis('GET', round === '2' ? K.drawreport : 'drawreport'));
    return res.status(200).json({ ok: true, round, draw: meta, report, pairs });
  } catch (e) { return res.status(500).json({ ok: false, error: e.message }); }
}
