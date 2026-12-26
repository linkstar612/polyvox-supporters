// Which code hashes are one install (polyvox-vrc R-PQB.3).
//
// A card belongs to a donation code, the app's code comes from its license
// file, and that file is renewed every week. So a supporter's code changed
// every week, and the card and its trophies stopped being theirs. The license
// mint knows which PC it sent each license to. aggregate.mjs asks it for the
// code every known PC has now and keeps the answers in card-owners.json ->
// `now`, `{ "<known hash>": { "code": "<hash now>", "install": "<hash>" } }`.
// `install` stands for the install's own key, which no renewal changes; null
// for an app from before it had one.
//
// The mint is asked with hashes and never with a name, and it answers with
// hashes and never with a Machine Code, since this file is public.

const HASH = /^[0-9a-f]{64}$/;
const isHash = (v) => typeof v === "string" && HASH.test(v);
/// The mint's own limit for one request (license-mint/src/card-codes.js).
const PER_REQUEST = 25;

/** card-owners.json -> `now`, with anything that is not a hash left out. */
export function readNow(raw) {
  const out = {};
  for (const [hash, v] of Object.entries(raw ?? {})) {
    if (isHash(hash) && isHash(v?.code)) out[hash] = { code: v.code, install: isHash(v.install) ? v.install : null };
  }
  return out;
}

/** What each of `hashes` is now, asked of the mint, with `previous` as the way
 *  back to a PC whose first code the mint has forgotten. A hash the mint cannot
 *  place, or whose PC was revoked, is left out. Throws when the mint does not
 *  answer, so the caller can keep the last good answers. */
export async function askMint(hashes, { base, token, previous = {}, fetch = globalThis.fetch }) {
  const known = [...new Set(hashes)].filter(isHash).sort();
  const asked = [...new Set(known.flatMap((h) => (previous[h] ? [h, previous[h].code] : [h])))];
  const answers = {};
  for (let i = 0; i < asked.length; i += PER_REQUEST) {
    const res = await fetch(`${base}/admin/card-codes`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ codes: asked.slice(i, i + PER_REQUEST) }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    Object.assign(answers, (await res.json()).now);
  }
  return readNow(Object.fromEntries(known.map((h) => [h, answers[h] ?? answers[previous[h]?.code]])));
}

/** The hashes of each install, `[Set, ...]`: every known one that leads to the
 *  same code now, that code, and the install's own hash. */
export function installs(now = {}) {
  const byCode = new Map();
  for (const [hash, { code, install }] of Object.entries(now)) {
    const group = byCode.get(code) ?? new Set();
    for (const h of [hash, code, install]) if (h) group.add(h);
    byCode.set(code, group);
  }
  return [...byCode.values()];
}

/** `codes` and every other hash of the installs they are on. */
export function withInstall(codes, now = {}) {
  const out = new Set(codes);
  for (const group of installs(now)) if (codes.some((c) => group.has(c))) for (const h of group) out.add(h);
  return [...out];
}

const newest = (edits) => (a, b) => String(edits[b]?.at ?? "").localeCompare(String(edits[a]?.at ?? "")) || a.localeCompare(b);

/** The edits with one per install, the newest, and `alias`: for every other
 *  hash of an install, the one its edit is kept under. The doorman stores the
 *  next edit there (`manifest.card_alias`), so a renewed license changes the
 *  card its owner already has. */
export function editsByInstall(edits = {}, now = {}) {
  const out = { ...edits };
  const alias = {};
  for (const group of installs(now)) {
    const saved = [...group].filter((h) => edits[h]).sort(newest(edits));
    const known = [...group].filter((h) => now[h]).sort();
    const key = saved[0] ?? known[0];
    // The month a pass first opened the card is older than the newest edit.
    const since = saved.map((h) => edits[h].pass?.since).filter(Boolean).sort()[0];
    if (saved.length > 1 && edits[key].pass && since) out[key] = { ...edits[key], pass: { ...edits[key].pass, since } };
    for (const h of group) {
      if (h === key) continue;
      alias[h] = key;
      delete out[h];
    }
  }
  return { edits: out, alias: Object.fromEntries(Object.entries(alias).sort(([a], [b]) => a.localeCompare(b))) };
}
