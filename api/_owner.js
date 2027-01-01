/* The owner's private pages (/feedback.html, /stats.html) send a key in the Authorization
   header: never in a URL the server logs. Only its SHA-256 is kept here. Lost the key? Make a
   new random one and replace the hash; nothing stored depends on it. */
import { createHash, timingSafeEqual } from "node:crypto";

const KEY_HASH = "5b15d141b3d06fd79e459850f6d04d8a1eb2a57367dcc893340ffc0130fdf738";

export function isOwner(req) {
  const key = String(req.headers.authorization || "").replace(/^Bearer /, "");
  return timingSafeEqual(createHash("sha256").update(key).digest(), Buffer.from(KEY_HASH, "hex"));
}
