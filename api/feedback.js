/* Feedback from the home screen.
   POST /api/feedback {like, rec, mode?, text?, contact?}   like/rec: 1 to 5  -> { ok:true } after saving it
   GET  /api/feedback                   -> { items:[...] } newest first, owner only
   DELETE /api/feedback {ats:[...]} or {before}  -> { removed:n }  owner only

   The owner reads it at /feedback.html#<key>. The key travels in the Authorization header,
   never in a URL the server logs, and only its SHA-256 is kept here. Lost the key? Make a
   new random one and replace the hash. */

import { createHash, timingSafeEqual } from "node:crypto";

const URL_ = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
const KEY_HASH = "5b15d141b3d06fd79e459850f6d04d8a1eb2a57367dcc893340ffc0130fdf738";
// test.lamthan.com shares the database, so it keeps its own list
const NS = process.env.VERCEL_ENV === "production" ? "" : "t:";
const LIST = NS + "feedback";
const KEEP = 2000;                       // newest entries kept
const MAX_TEXT = 1000;
const MAX_CONTACT = 120;
const LIMIT_PER_HOUR = 10;               // per address; a whole table may share one wifi

async function pipeline(...cmds) {
  const r = await fetch(`${URL_}/pipeline`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify(cmds),
  });
  if (!r.ok) throw new Error(`redis ${r.status}`);
  const out = await r.json();
  const bad = out.find(x => x.error);
  if (bad) throw new Error(bad.error);
  return out.map(x => x.result);
}

function isOwner(req) {
  const key = String(req.headers.authorization || "").replace(/^Bearer /, "");
  return timingSafeEqual(createHash("sha256").update(key).digest(), Buffer.from(KEY_HASH, "hex"));
}

const clean = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : "");

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  try {
    if (req.method === "GET") {
      if (!isOwner(req)) return res.status(401).json({ error: "unauthorized" });
      const [rows] = await pipeline(["LRANGE", LIST, "0", String(KEEP - 1)]);
      return res.status(200).json({ items: rows.map(r => JSON.parse(r)) });
    }
    if (req.method === "DELETE") {
      if (!isOwner(req)) return res.status(401).json({ error: "unauthorized" });
      let body = req.body || {};
      if (typeof body === "string") { try { body = JSON.parse(body) || {}; } catch { body = {}; } }
      const ats = new Set(Array.isArray(body.ats) ? body.ats.filter(Number.isFinite) : []);
      const before = Number.isFinite(body.before) ? body.before : 0;
      if (!ats.size && !before) return res.status(400).json({ error: "nothing to delete" });
      const [rows] = await pipeline(["LRANGE", LIST, "0", "-1"]);
      const gone = rows.filter(r => { const at = JSON.parse(r).at; return ats.has(at) || at < before; });
      const out = gone.length ? await pipeline(...gone.map(r => ["LREM", LIST, "1", r])) : [];
      return res.status(200).json({ removed: out.reduce((a, b) => a + Number(b), 0) });
    }
    if (req.method === "POST") {
      let body = req.body || {};
      if (typeof body === "string") { try { body = JSON.parse(body) || {}; } catch { body = {}; } }
      const text = clean(body.text, MAX_TEXT);
      const score = v => (Number.isInteger(v) && v >= 1 && v <= 5 ? v : 0);
      const like = score(body.like), rec = score(body.rec);
      if (!text && !like && !rec) return res.status(400).json({ error: "empty" });
      const ip = (req.headers["x-forwarded-for"] || "").split(",")[0].trim() || "unknown";
      const bucket = `${NS}fb-rl:${ip}:${Math.floor(Date.now() / 3600000)}`;
      const [used] = await pipeline(["INCR", bucket], ["EXPIRE", bucket, "3700"]);
      if (Number(used) > LIMIT_PER_HOUR) return res.status(429).json({ error: "slow down" });
      const item = { at: Date.now(), like, rec, mode: clean(body.mode, 40), from: body.from === "card" ? "card" : "", text, contact: clean(body.contact, MAX_CONTACT) };
      await pipeline(["LPUSH", LIST, JSON.stringify(item)], ["LTRIM", LIST, "0", String(KEEP - 1)]);
      return res.status(200).json({ ok: true });
    }
    return res.status(405).json({ error: "method not allowed" });
  } catch (e) {
    console.error("feedback", e);
    return res.status(500).json({ error: "failed" });   // the page must never say "sent" when it was not
  }
}
