// R-PIY.8: a live Supporter Pass on a card (polyvox-vrc D1434 left it open).
//
// A pass is a purchase and no gift (D1373), so it adds nothing to a card's
// band. While it runs it opens the looks its level promises (D1102): Silver
// the social links, Gold the moving frames and the custom accent as well.
//
// The app sends the license the payment server signed for it
// (polyvox-vrc `worker/usage-gateway/src/pack-license.js` `membershipBody`),
// and the doorman checks it here: the license key, the last day, and that it
// was issued to the same machine as the app license beside it, so a pass
// copied from somebody else opens nothing. The license itself is dropped with
// the request. What the card keeps is the level and the last day, which is how
// the look ends with the pass.
//
// No Node-only imports: the Worker bundles this file as it is.

import { LADDER, ladderReaches } from "./ladder.mjs";

/// The payment server's license keys, public halves only
/// (polyvox-vrc `themes/store.rs` STORE_LICENSE_KEYS_HEX).
export const PASS_KEYS_HEX = ["75b80cd638ac87d2ef1a902f4aee686ca6e2b450b0540360d43e9fe18887e2be"];

const PREFIX = "PVP1.";
const DOMAIN = "polyvox-pack-license-v1\0";
const MAX_PASS_BYTES = 4096;
/// The store's subscription ids (`theme_catalog.rs` SUBSCRIPTION_TIERS).
const SUBSCRIPTIONS = new Set(["supporter", "plus"]);
/// Each level and the band whose looks it opens. A license with no level is a
/// Supporter Pass from before the levels, or a gift, and opens none.
const LEVEL_BANDS = new Map([
  [1, "silver"],
  [2, "gold"],
  [3, "platinum"],
]);

const DAY = /^\d{4}-\d{2}-\d{2}$/;
/// A UTC day, the app's own clock for a license's last day.
export const dayOf = (now) => new Date(now).toISOString().slice(0, 10);

function b64Bytes(b64) {
  try {
    return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

/** The Machine Code of an app license's `hwid_hash`, or null: its first 12
 *  hex digits, upper case, in fours (`pack-license.js` `machineCodeOf`). */
export function machineCodeOf(hwidHash) {
  const head = String(hwidHash ?? "").replace(/[\s-]/g, "").slice(0, 12).toUpperCase();
  return /^[0-9A-F]{12}$/.test(head) ? head.match(/.{4}/g).join("-") : null;
}

/** The pass in a license text, `{ level, until }`, when one of `keys` signed
 *  it, it is this machine's and it has not ended; null for anything else. */
export async function readPass(text, { hwidHash, now = Date.now(), keys }) {
  if (typeof text !== "string" || text.length > MAX_PASS_BYTES || !text.startsWith(PREFIX)) return null;
  const parts = text.trim().slice(PREFIX.length).split(".").map(b64Bytes);
  if (parts.length !== 2 || !parts[0] || parts[1]?.length !== 64) return null;
  const [payload, sig] = parts;
  const domain = new TextEncoder().encode(DOMAIN);
  const msg = new Uint8Array(domain.length + payload.length);
  msg.set(domain);
  msg.set(payload, domain.length);
  let signed = false;
  for (const raw of keys) {
    const key = await crypto.subtle.importKey("raw", raw, { name: "Ed25519" }, false, ["verify"]);
    signed ||= await crypto.subtle.verify({ name: "Ed25519" }, key, sig, msg);
  }
  if (!signed) return null;
  let body;
  try {
    body = JSON.parse(new TextDecoder().decode(payload));
  } catch {
    return null;
  }
  const machine = machineCodeOf(hwidHash);
  if (body?.v !== 1 || !machine || body.machine !== machine || !SUBSCRIPTIONS.has(body.subscription)) return null;
  const pass = { level: LEVEL_BANDS.get(body.level), until: body.until };
  return livePass(pass, dayOf(now)) ? pass : null;
}

/** The band whose looks a stored pass opens on `today`, or null: none, ended,
 *  or not a pass. */
export function livePass(pass, today) {
  const level = pass?.level;
  if (!LADDER.includes(level) || !DAY.test(pass.until ?? "") || pass.until < today) return null;
  return level;
}

/** Whether `next` should replace the stored `prev`: `prev` has ended, or
 *  `next` opens more, or as much for longer. */
export function betterPass(prev, next, today) {
  const had = livePass(prev, today);
  if (!had) return true;
  return next.level === had ? next.until > prev.until : ladderReaches(next.level, had);
}
