import { drawIfDue } from '../lib/core.js';

// Vercel Cron calls this around draw time; visits to the site also trigger the draw once it's due.
export default async function handler(req, res) {
  if (process.env.CRON_SECRET && req.headers.authorization !== `Bearer ${process.env.CRON_SECRET}`) {
    return res.status(401).json({ ok: false });
  }
  try {
    const r = await drawIfDue();
    res.status(200).json({ ok: true, due: r.due, done: !!r.done, count: r.count, sent: r.sent, failedCount: r.failed?.length });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
}
