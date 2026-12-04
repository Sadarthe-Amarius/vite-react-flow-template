// BranchLab sync (v1.4): stores every map of one person in Upstash Redis, under a private sync code.
// Needs the two variables that the Upstash Redis integration adds to the Vercel project (KV_REST_API_URL and KV_REST_API_TOKEN,
// or UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN). Nothing else to install.
import { createHash } from 'node:crypto';

const BASE = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
const MAX = 900000; // characters of one map (Upstash accepts about 1 MB per request)

const run = async cmds => {
  const r = await fetch(BASE + '/pipeline', { method: 'POST', headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' }, body: JSON.stringify(cmds) });
  if (!r.ok) throw new Error('redis ' + r.status);
  const out = await r.json();
  return out.map(x => { if (x && x.error) throw new Error(x.error); return x.result; });
};

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
  if (!BASE || !TOKEN) return res.status(501).json({ error: 'not-configured' });
  try {
    let b = req.body;
    if (typeof b === 'string') { try { b = JSON.parse(b); } catch { b = null; } }
    if (!b || typeof b !== 'object') return res.status(400).json({ error: 'bad request' });
    const code = String(b.code || '');
    if (code.length < 6) return res.status(400).json({ error: 'code too short' });
    const h = createHash('sha256').update('branchlab:' + code).digest('hex').slice(0, 40);
    const idx = 'bl:' + h + ':idx';
    const name = String(b.map || '').replace(/[^\w-]/g, '').slice(0, 64) || '_default';
    const key = 'bl:' + h + ':m:' + name;

    if (b.action === 'list') {
      const [flat] = await run([['HGETALL', idx]]);
      const maps = [];
      for (let i = 0; i + 1 < (flat || []).length; i += 2) {
        let v = {}; try { v = JSON.parse(flat[i + 1]); } catch {}
        maps.push({ m: flat[i] === '_default' ? '' : flat[i], title: v.title || '', ts: v.ts || 0 });
      }
      return res.status(200).json({ maps });
    }
    if (b.action === 'get') {
      const [raw] = await run([['GET', key]]);
      if (!raw) return res.status(200).json({ found: false });
      const v = JSON.parse(raw);
      return res.status(200).json({ found: true, store: v.store, ts: v.ts || 0 });
    }
    if (b.action === 'put') {
      const ts = +b.ts || 0;
      if (!b.store || !Array.isArray(b.store.pages)) return res.status(400).json({ error: 'bad store' });
      const value = JSON.stringify({ store: b.store, ts });
      if (value.length > MAX) return res.status(413).json({ error: 'map too big' });
      const [raw] = await run([['GET', key]]);
      if (raw) { const cur = JSON.parse(raw); if ((cur.ts || 0) > ts) return res.status(200).json({ ok: false, stale: true, remote: { store: cur.store, ts: cur.ts } }); }
      await run([['SET', key, value], ['HSET', idx, name, JSON.stringify({ title: String(b.title || '').slice(0, 80), ts })]]);
      return res.status(200).json({ ok: true });
    }
    return res.status(400).json({ error: 'unknown action' });
  } catch (e) {
    return res.status(500).json({ error: String(e && e.message || e) });
  }
}
