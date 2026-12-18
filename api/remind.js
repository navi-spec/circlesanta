import { TEAM, TEAM_CHANNEL, reopenChannelText, reopenDmText, REMINDERS, announceText, redis, allPlayers, slack, dm, slackDirectory, matchTeam, cancelReminders, listScheduled, soldOutCheck } from '../lib/core.js';

// GET  -> dry run: who would get reminders, who can't be found on Slack (no messages sent)
// POST {action:'setup'} -> schedules the reminders in Slack, a few people per call (safe to repeat)
const sleep = ms => new Promise(r => setTimeout(r, ms));
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const registered = new Set(Object.values(await allPlayers()).filter(Boolean).map(p => p.name));
    let map = JSON.parse((await redis('GET', 'slackmap')) || 'null');
    if (!map || req.query?.refresh) { map = matchTeam(await slackDirectory()); await redis('SET', 'slackmap', JSON.stringify(map), 'EX', '86400'); }
    const done = {}; const flat = (await redis('HGETALL', 'remindDone:r2')) || [];
    for (let i = 0; i < flat.length; i += 2) done[flat[i]] = flat[i + 1];
    const todo = TEAM.filter(n => !registered.has(n) && map[n]?.id && !done[n]);
    const notOnSlack = TEAM.filter(n => !map[n]?.id);
    const summary = { team: TEAM.length, registered: registered.size, toRemind: TEAM.filter(n => !registered.has(n) && map[n]?.id).length, scheduledFor: Object.values(done).filter(v => v === 'scheduled').length, remaining: todo.length, notOnSlack };
    if (req.method !== 'POST') return res.status(200).json({ ok: true, ...summary });

    const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
    if (body.action === 'soldalerts-on') { await redis('SET', 'soldalert:on', '1'); return res.status(200).json({ ok: true, ...(await soldOutCheck(true)) }); }
    if (body.action === 'soldcheck') return res.status(200).json({ ok: true, ...(await soldOutCheck(true)) });
    if (body.action === 'cleanup') {
      // 1) registered people: delete everything queued in their DM
      const players = Object.values(await allPlayers()).filter(Boolean);
      const cleared = [];
      for (const p of players) { const n = await cancelReminders(p.name, p.slackId || map[p.name]?.id); cleared.push({ name: p.name, deleted: n }); }
      // 2) everyone else: keep one reminder per time slot, delete duplicates
      const all = await listScheduled(); const seen = new Set(); let dupes = 0;
      for (const m of all.sort((x, y) => x.date_created - y.date_created)) {
        const k = m.channel_id + ':' + m.post_at;
        if (seen.has(k)) { const j = await slack('chat.deleteScheduledMessage', { channel: m.channel_id, scheduled_message_id: m.id }); if (j.ok) dupes++; }
        else seen.add(k);
      }
      const left = await listScheduled();
      return res.status(200).json({ ok: true, cleared, duplicatesDeleted: dupes, stillScheduled: left.length, people: new Set(left.map(m => m.channel_id)).size });
    }
    if (body.action === 'retext') {
      // swap the not-yet-sent reminder with this key for its current text (people who still haven't filled)
      const R = REMINDERS.find(x => x.key === body.key);
      if (!R) return res.status(400).json({ ok: false, error: 'Unknown reminder key' });
      if (R.at < Date.now() + 3 * 60000) return res.status(400).json({ ok: false, error: 'Too close to send time' });
      const flatR = (await redis('HGETALL', 'remind:r2')) || [];
      const started = Date.now(); let swapped = 0; const failed = [], skipped = [];
      const doneSet = new Set((await redis('HKEYS', 'retext:' + R.key)) || []);
      for (let i = 0; i < flatR.length; i += 2) {
        const name = flatR[i]; if (doneSet.has(name)) continue;
        if (Date.now() - started > 40000) break;
        if (registered.has(name)) { skipped.push(name); continue; }
        const ids = JSON.parse(flatR[i + 1] || '[]');
        const old = ids.find(x => x.key === R.key);
        if (!old) { skipped.push(name); continue; }
        const del = await slack('chat.deleteScheduledMessage', { channel: old.channel, scheduled_message_id: old.id });
        if (!del.ok && del.error !== 'invalid_scheduled_message_id') { failed.push(name + ': ' + del.error); continue; }
        let j = await slack('chat.scheduleMessage', { channel: old.channel, post_at: Math.floor(R.at / 1000), text: R.text(name.split(' ')[0]) });
        if (!j.ok && j.error === 'ratelimited') { await sleep(3000); j = await slack('chat.scheduleMessage', { channel: old.channel, post_at: Math.floor(R.at / 1000), text: R.text(name.split(' ')[0]) }); }
        if (!j.ok) { failed.push(name + ': ' + j.error); continue; }
        old.id = j.scheduled_message_id;
        await redis('HSET', 'remind:r2', name, JSON.stringify(ids));
        await redis('HSET', 'retext:' + R.key, name, '1');
        swapped++; await sleep(350);
      }
      return res.status(200).json({ ok: true, key: R.key, swapped, failed, skipped: skipped.length });
    }
    if (body.action === 'reopen-channel') {
      if (!(await redis('SET', 'reopen:channel', '1', 'NX'))) return res.status(409).json({ ok: false, error: 'Already posted' });
      const j = await slack('chat.postMessage', { channel: TEAM_CHANNEL, text: reopenChannelText(), unfurl_links: false, unfurl_media: false });
      if (!j.ok) await redis('DEL', 'reopen:channel');
      return res.status(j.ok ? 200 : 500).json({ ok: j.ok, error: j.error, ts: j.ts });
    }
    if (body.action === 'reopen-dm') {
      const sentTo = new Set(((await redis('HKEYS', 'reopened')) || []));
      const started = Date.now(); let sent = 0; const failed = [];
      for (const name of TEAM) {
        if (!map[name]?.id || sentTo.has(name)) continue;
        if (Date.now() - started > 40000) break;
        const j = await dm(map[name].id, reopenDmText(name.split(' ')[0], registered.has(name)));
        if (j.ok) { await redis('HSET', 'reopened', name, '1'); sent++ } else failed.push(name + ': ' + j.error);
        await sleep(400);
      }
      const total = ((await redis('HKEYS', 'reopened')) || []).length;
      return res.status(200).json({ ok: true, sentNow: sent, reopenedTotal: total, failed, notOnSlack });
    }
    if (body.action === 'announce') {
      const sentTo = new Set(((await redis('HKEYS', 'announced')) || []));
      const started = Date.now(); let sent = 0; const failed = [];
      for (const name of TEAM) {
        if (!map[name]?.id || sentTo.has(name)) continue;
        if (Date.now() - started > 40000) break;
        const j = await dm(map[name].id, announceText(name.split(' ')[0]));
        if (j.ok) { await redis('HSET', 'announced', name, '1'); sent++ } else failed.push(name);
        await sleep(400);
      }
      const total = ((await redis('HKEYS', 'announced')) || []).length;
      return res.status(200).json({ ok: true, sentNow: sent, announcedTotal: total, failed, notOnSlack });
    }
    if (body.action !== 'setup') return res.status(400).json({ ok: false, error: 'Unknown action' });
    if (!(await redis('SET', 'setuplock', '1', 'NX', 'EX', '60'))) return res.status(409).json({ ok: false, error: 'Setup already running' });
    const started = Date.now(); let n = 0;
    for (const name of todo) {
      if (Date.now() - started > 40000) break;
      if (await redis('HGET', 'remindDone:r2', name)) continue;
      const first = name.split(' ')[0];
      const ids = [];
      for (const r of REMINDERS) {
        if (r.at < Date.now() + 5 * 60000) continue;
        let j = await slack('chat.scheduleMessage', { channel: map[name].id, post_at: Math.floor(r.at / 1000), text: r.text(first) });
        if (!j.ok && j.error === 'ratelimited') { await sleep(3000); j = await slack('chat.scheduleMessage', { channel: map[name].id, post_at: Math.floor(r.at / 1000), text: r.text(first) }); }
        if (j.ok) ids.push({ channel: j.channel, id: j.scheduled_message_id, key: r.key });
        await sleep(350);
      }
      await redis('HSET', 'remind:r2', name, JSON.stringify(ids));
      await redis('HSET', 'remindDone:r2', name, 'scheduled');
      n++;
    }
    await redis('DEL', 'setuplock');
    return res.status(200).json({ ok: true, scheduledNow: n, remaining: todo.length - n, ...summary, scheduledFor: summary.scheduledFor + n });
  } catch (e) { return res.status(500).json({ ok: false, error: e.message }); }
}
