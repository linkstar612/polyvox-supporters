// R-OJJ.11: `POST /card`, a supporter's own edit to their own card.
//
// **Why the proof is the license file and not the donation code.** The code is
// six base32 characters, 30 bits of the license digest (license.rs,
// `supporter_code_from`). That is not a secret: `manifest.unlocks` publishes
// SHA-256 of every code, which a laptop inverts in seconds by trying all 2^30,
// and a donor who typed the code into a payment memo has it in ledger.json in
// plain text. A keyed hash of the code under a Worker secret does not help
// either, since the app could not compute it and the code underneath is still
// recoverable. So the app sends the license file the code was derived from.
// This route checks its Ed25519 signature against the two keys every shipped
// build carries, refuses the transferable license (it is compiled into every
// binary, so anyone holds it), and derives the code itself. Forging that needs
// a signing key; borrowing it needs the supporter's disk.
//
// The license is read, verified and dropped inside this request. It is never
// stored, logged or forwarded. What reaches the repo is the SHA-256 of the
// derived code (already public in `manifest.unlocks`) and the fields chosen.
//
// The edit is written to card-edits.json through the GitHub contents API with
// the doorman's existing GH_TOKEN (Contents: write). That is a push touching a
// watched path, so the aggregator runs and merges it (cards.mjs,
// `applyCardEdits`). The owner reverts any card through overrides.json ->
// `card_edit_reverts`. The Worker never writes overrides.json, so it can never
// race a hand edit there.

import { CARD_EDIT_INTERVAL_S, checkEdit, openedByPass, perksBeyond, themesWorn, unlentLook } from "../card-edit.mjs";
import { ladderReaches } from "../ladder.mjs";
import { PASS_KEYS_HEX, readPass, readThemes } from "../pass.mjs";

/// The two Ed25519 public keys every shipped build verifies against
/// (crates/polyvox-license/src/lib.rs, PUBLIC_KEY_HEX then MINT_PUBLIC_KEY_HEX).
/// Public halves, compiled into every binary, so naming them discloses nothing.
export const LICENSE_KEYS_HEX = [
  "4430a8121a37b33b55928aa0be44d0702e87dc7e4ea6d2a93de73d699b413e67",
  "83c06a5e3ee80f8f1b58bbdfbf64a130c49b287ddd119aadd577a35c66c09e7c",
];

const TRANSFERABLE_HWID = "transferable";
const MAX_LICENSE_BYTES = 8192;
const MAX_BODY_BYTES = 16384;
const EDITS_PATH = "card-edits.json";
const MANIFEST_PATH = "manifest.json";

const EDITS_COMMENT =
  "Card edits supporters made from inside Polyvox (R-OJJ.11), written by the doorman Worker's POST /card and merged by aggregate.mjs. Keyed by SHA-256 of the app's donation code, the same key manifest.unlocks uses. Each value is the fields that supporter chose and when. To revert a card, add its name or key to overrides.json -> card_edit_reverts; deleting an entry here also works, but the supporter can send it again.";

export const json = (body, status = 200, extra = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...extra },
  });

// --- The license -----------------------------------------------------------

/// The signed body, field by field in `License`'s declaration order, with the
/// three optional tails omitted when unused. Ported from the license mint's
/// `canonical.js`; see there for why each rule is load-bearing.
export function canonicalBodyOfSigned(signed) {
  const body = {
    licensee: signed?.licensee,
    issued_at: signed?.issued_at,
    hwid_hash: signed?.hwid_hash,
    expires_at: signed?.expires_at ?? null,
    role: signed?.role ?? "",
  };
  if (signed?.bound_version) body.bound_version = signed.bound_version;
  if (signed?.min_version) body.min_version = signed.min_version;
  if (Array.isArray(signed?.entitlements) && signed.entitlements.length > 0) {
    body.entitlements = signed.entitlements;
  }
  // The bound device key, last and omitted when unset, as the mint's canonical.js and
  // `License::device_key` write it. Without it a device-bound license fails the signature here.
  if (signed?.device_key) body.device_key = signed.device_key;
  return body;
}

/// The texts a `polyvox.lic` holding these signed fields can have, byte for
/// byte. The app writes the file verbatim as an issuer sent it (polyvox-license
/// `write_verified_license`), and there are two issuers: the license mint
/// answers `JSON.stringify({ ...canonicalBody, signature })`, and the owner's
/// `issue_license` writes serde_json's `to_string_pretty` of `SignedLicense`
/// (two-space indent, `": "`, no trailing newline), which `JSON.stringify(_,
/// null, 2)` reproduces for strings, null and string arrays. Security audit
/// F-f707daa4f1: the signature covers the parsed fields, not the bytes, so a
/// text outside this list is refused rather than hashed into another code.
export function licenseFileTexts(signed) {
  const file = { ...canonicalBodyOfSigned(signed), signature: signed?.signature };
  return [JSON.stringify(file), JSON.stringify(file, null, 2)];
}

const hexBytes = (hex) => Uint8Array.from(hex.match(/../g), (h) => Number.parseInt(h, 16));

function b64Bytes(b64) {
  try {
    return Uint8Array.from(atob(String(b64 ?? "").trim()), (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

/** True when any of `keys` (raw 32-byte Uint8Arrays) signed this license. */
export async function licenseSigned(signed, keys) {
  const sig = b64Bytes(signed?.signature);
  if (!sig || sig.length !== 64) return false;
  const msg = new TextEncoder().encode(JSON.stringify(canonicalBodyOfSigned(signed)));
  for (const raw of keys) {
    try {
      const key = await crypto.subtle.importKey("raw", raw, { name: "Ed25519" }, false, ["verify"]);
      if (await crypto.subtle.verify({ name: "Ed25519" }, key, sig, msg)) return true;
    } catch {
      // A key that will not import is a deployment fault; try the next.
    }
  }
  return false;
}

async function sha256(bytes) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
}

const hex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/** The app's donation code for this exact license file text: `PV-` plus the
 *  first 30 bits of SHA-256 of the file's bytes, six base32 characters
 *  (license.rs, `supporter_code_from`). The text must be the file verbatim,
 *  as `read_to_string` returned it; a reformatted copy derives another code. */
export async function donationCode(licenseText) {
  const d = await sha256(new TextEncoder().encode(licenseText));
  const bits = ((d[0] << 24) | (d[1] << 16) | (d[2] << 8) | d[3]) >>> 0;
  let code = "PV-";
  for (let slot = 0; slot < 6; slot += 1) {
    code += ALPHABET[(bits >>> (32 - 5 * (slot + 1))) & 31];
  }
  return code;
}

export const codeHash = async (code) => hex(await sha256(new TextEncoder().encode(code)));

/** What stays the same when an install's license is renewed: the hash of its
 *  device key, as the license mint gives it (license-mint `installHashOf`).
 *  Null for a license that names no key. */
export const installHash = async (deviceKey) =>
  typeof deviceKey === "string" && deviceKey ? codeHash(`polyvox-card-install-v1\n${deviceKey}`) : null;

// --- Another device's card -----------------------------------------------------

/** R-PQB.4: which install says that this card may be filed under it, or null.
 *
 *  A person saves their card on any of their devices, and the wall knows only
 *  the install they paid from. That install signs, with its own device key,
 *  `v1.<public half>.<last second it holds>.<signature>` (license.rs,
 *  `card_word`), and the person's other devices get it through their sealed
 *  Sync. It names no license and no person, and it opens this route only. */
export async function installThatSaidSo(word, now) {
  const [, key, until, sig] = /^v1\.([A-Za-z0-9+/]{43}=)\.(\d{10})\.([A-Za-z0-9+/]{86}==)$/.exec(typeof word === "string" ? word : "") ?? [];
  if (!key || Number(until) * 1000 <= now) return null;
  try {
    const signer = await crypto.subtle.importKey("raw", b64Bytes(key), { name: "Ed25519" }, false, ["verify"]);
    const said = new TextEncoder().encode(`polyvox-card-word-v1\n${key}\n${until}`);
    return (await crypto.subtle.verify({ name: "Ed25519" }, signer, b64Bytes(sig), said)) ? installHash(key) : null;
  } catch {
    return null;
  }
}

// --- GitHub ------------------------------------------------------------------

export function gh(env, path, init = {}) {
  return fetch(`https://api.github.com/repos/${env.GH_REPO}/contents/${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${env.GH_TOKEN}`,
      Accept: "application/vnd.github+json",
      "User-Agent": "polyvox-kofi-doorman",
      ...init.headers,
    },
  });
}

const fromB64Utf8 = (b64) =>
  new TextDecoder().decode(Uint8Array.from(atob(b64.replace(/\s+/g, "")), (c) => c.charCodeAt(0)));

export function toB64Utf8(text) {
  let bin = "";
  for (const b of new TextEncoder().encode(text)) bin += String.fromCharCode(b);
  return btoa(bin);
}

/** A repo file's parsed JSON and blob sha, `{ data: null }` when it does not
 *  exist yet, or `{ failed: status }`. */
export async function readRepoJson(env, path) {
  const res = await gh(env, path);
  if (res.status === 404) return { data: null, sha: undefined };
  if (!res.ok) return { failed: res.status };
  const file = await res.json();
  try {
    return { data: JSON.parse(fromB64Utf8(file.content ?? "")), sha: file.sha };
  } catch {
    return { failed: 500 };
  }
}

// --- Lent hours ----------------------------------------------------------------

/// The lending server's own count (polyvox-vrc worker/lend/src/jobs.js,
/// `TOTAL_SQL`), read and never written here. Its account is the license's
/// `hwid_hash` in lower case.
const LENT_SQL = "SELECT COALESCE(SUM(counted_ms), 0) AS ms FROM runs WHERE account = ? AND state = 'good'";
const HOUR_MS = 3_600_000;

/** Hours the lending server counted for this machine; null when it does not answer. */
async function lentHours(db, hwidHash) {
  try {
    const ms = await db.prepare(LENT_SQL).bind(String(hwidHash).toLowerCase()).first("ms");
    return Number(ms ?? 0) / HOUR_MS;
  } catch {
    return null;
  }
}

// --- The route -----------------------------------------------------------------

const fold = (s) => String(s ?? "").trim().toLowerCase();

/// Every name the wall already wears.
const wallNames = (manifest) =>
  new Set(["supporters", "testers", "developers"].flatMap((k) => manifest?.[k] ?? []).map((c) => fold(c?.name)));

/// Whether a stored edit is a card at all: a cleared one keeps only its time.
const wears = (edit) => Object.keys(edit ?? {}).some((k) => k !== "at");

/** `POST /card`. `now` is injectable for the tests.
 *
 *  R-PIY.8: the body may carry `pass`, the license of a live Supporter Pass
 *  (pass.mjs). It opens its level's looks on this card, and a card for a
 *  holder who has given nothing. `renew: true` changes the stored pass and
 *  nothing else: the app sends it, with the best pass it still holds, when one
 *  renews or was refunded.
 *
 *  R-PQB.4: `for` is the word of another install of the same person
 *  (`installThatSaidSo`). The card is then filed under that one, and the license
 *  and the pass stay the sender's own. */
export async function handleCard(request, env, { now = Date.now(), keys, passKeys } = {}) {
  const text = await request.text();
  if (text.length > MAX_BODY_BYTES) return json({ error: "too_large" }, 413);
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    return json({ error: "bad_json" }, 400);
  }
  if (!body || typeof body !== "object") return json({ error: "bad_json" }, 400);

  // Fields first: free to check, and a refusal here costs no signature check.
  const clear = body.clear === true;
  const renew = !clear && body.renew === true;
  const checked = clear || renew ? { edit: {} } : checkEdit(body);
  if (checked.error) return json(checked, 400);

  // The proof. Every refusal here is 403, so a prober cannot tell a forged
  // license from a real one with no card.
  const licenseText = body.license;
  if (typeof licenseText !== "string" || !licenseText || licenseText.length > MAX_LICENSE_BYTES) {
    return json({ error: "bad_license" }, 403);
  }
  let signed;
  try {
    signed = JSON.parse(licenseText);
  } catch {
    return json({ error: "bad_license" }, 403);
  }
  // One text per signed license and layout, so the code below cannot be ground
  // by re-spacing, re-ordering or padding a signed license (F-f707daa4f1).
  const fileText = licenseFileTexts(signed).find((t) => t === licenseText);
  if (fileText === undefined) return json({ error: "bad_license" }, 403);
  if (!(await licenseSigned(signed, keys ?? LICENSE_KEYS_HEX.map(hexBytes)))) {
    return json({ error: "bad_license" }, 403);
  }
  if (String(signed.hwid_hash ?? "").trim().toLowerCase() === TRANSFERABLE_HWID) {
    return json({ error: "license_not_machine_bound" }, 403);
  }
  const code = await codeHash(await donationCode(fileText));
  const install = await installHash(signed.device_key);
  const other = body.for === undefined ? null : await installThatSaidSo(body.for, now);
  if (body.for !== undefined && !other) return json({ error: "no_card" }, 403);
  // A pass that is forged, ended or another machine's reads as no pass: the
  // edit then opens what the card's gifts open.
  const store = { hwidHash: signed.hwid_hash, keys: passKeys ?? PASS_KEYS_HEX.map(hexBytes) };
  const pass = await readPass(body.pass, { ...store, now });
  // R-PQT.5: the themes behind the parts this card wears. What else was bought
  // is nobody's business, so no other theme is kept.
  const worn = themesWorn(checked.edit);
  const themes = worn.length ? (await readThemes(body.themes, store)).filter((id) => worn.includes(id)) : [];

  // Nothing above touched GitHub, so a prober spends none of the token.
  if (!env.GH_TOKEN || !env.GH_REPO) return json({ error: "not_configured" }, 503);

  const manifest = await readRepoJson(env, MANIFEST_PATH);
  if (manifest.failed) return json({ error: "upstream" }, 502);
  // R-PQB.3: a renewed license is another code of the same install, whose card
  // is kept under one of them (installs.mjs `editsByInstall`).
  const alias = manifest.data?.card_alias ?? {};
  const key = other ? (alias[other] ?? other) : (alias[code] ?? alias[install] ?? code);
  // A card is owned through a gift, or kept from a pass (`manifest.pass_codes`).
  const given = (manifest.data?.card_codes ?? []).includes(key);
  const owns = given || (manifest.data?.pass_codes ?? []).includes(key);
  // Somebody who paid without a name: the first card they save gives them one.
  const unnamed = (manifest.data?.unnamed_codes ?? []).includes(key);
  // A pass gives its holder a card of their own, never one under another install.
  if (!owns && (other || (!pass && !clear && !renew))) return json({ error: "no_card" }, 403);

  // R-PKT.3: only a developer's install may pick the band its card wears. A
  // supporter's band is what they gave, so an edit that names one is refused.
  const developer = (manifest.data?.developer_codes ?? []).includes(key);
  if (checked.edit.band !== undefined && !developer) {
    return json({ error: "invalid_field", field: "band" }, 403);
  }

  // R-PMR.7: a look only lenders have. Everybody else's edit asks nobody, and a
  // developer's app opens all of it to look at.
  if (!developer && unlentLook(checked.edit, 0)) {
    const hours = await lentHours(env.LEND_DB, signed.hwid_hash);
    if (hours === null) return json({ error: "upstream" }, 502);
    const unlent = unlentLook(checked.edit, hours);
    if (unlent) return json({ error: "title_refused", field: unlent }, 403);
  }

  // R-OSL.3 (D1001): socials need Silver and a moving frame needs Gold. The
  // band is the aggregator's (`manifest.card_ladder`, absent
  // meaning Bronze), so it moves with payments and never with the app. A live
  // pass counts as its level's band where that is higher.
  const band = manifest.data?.card_ladder?.[key] ?? "bronze";
  const ladder = pass && ladderReaches(pass.level, band) ? pass.level : band;
  const beyond = perksBeyond(checked.edit, ladder)[0];
  if (beyond) return json({ error: "tier_required", field: beyond.field, need: beyond.need }, 403);
  // Some parts come with a pass of any level (R-POZ.14), so a pass counts here
  // even where the card's own band is the higher one.
  const opened = pass ? openedByPass(checked.edit, band, ladder, themes) : [];
  const byPass = ladder === band && !opened.length ? {} : { by_pass: opened };

  // Read, change, write with the blob sha; a 409 or 422 means somebody else
  // wrote first, so read again. The rate limit lives in the same file, which
  // needs no storage binding and survives a redeploy.
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const file = await readRepoJson(env, EDITS_PATH);
    if (file.failed) return json({ error: "upstream" }, 502);
    const edits = { ...(file.data?.edits ?? {}) };
    const stored = edits[key];
    if (!owns && !pass && !stored) return json({ error: "no_card" }, 403);
    // The renewal runs on its own clock (`pass.at`), so it never makes the
    // owner wait to edit their card.
    const same = pass?.level === stored?.pass?.level && pass?.until === stored?.pass?.until;
    if (renew && (!wears(stored) || same)) return json({ ok: true, key, edit: stored ?? {} });
    // A card with no gift behind it, or none with a name on it, has only the
    // name its owner types, and may not take one the wall already wears.
    if ((!given || unnamed) && !clear && !renew) {
      const name = fold(checked.edit.name);
      if (!name) return json({ error: "name_needed" }, 400);
      if (name !== fold(stored?.name) && wallNames(manifest.data).has(name)) return json({ error: "name_taken" }, 400);
    }
    const last = Date.parse((renew ? stored.pass?.at : stored?.at) ?? "");
    const wait = Number.isNaN(last) ? 0 : Math.ceil(CARD_EDIT_INTERVAL_S - (now - last) / 1000);
    if (wait > 0) {
      return json({ error: "rate_limited", retry_after: wait }, 429, { "retry-after": String(wait) });
    }
    const at = new Date(now).toISOString();
    // The month this card first had a pass, which is what the wall says it has
    // been there since when no gift came before it.
    const held = pass && { ...pass, since: stored?.pass?.since ?? at.slice(0, 7), at };
    if (clear) {
      // Kept as an empty edit with its time, so clearing is rate-limited too.
      edits[key] = { at };
    } else if (renew) {
      const { pass: _, ...rest } = stored;
      edits[key] = held ? { ...rest, pass: held } : rest;
    } else {
      // An ended pass stays, so a card that only a pass opened stays too.
      const kept = held ?? stored?.pass;
      edits[key] = { ...checked.edit, at, ...(themes.length ? { themes } : {}), ...(kept ? { pass: kept } : {}) };
    }
    const sorted = Object.fromEntries(Object.entries(edits).sort(([a], [b]) => a.localeCompare(b)));
    const content = `${JSON.stringify({ _comment: EDITS_COMMENT, edits: sorted }, null, 2)}\n`;
    const put = await gh(env, EDITS_PATH, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: clear
          ? "card: a supporter cleared their card edit"
          : renew
            ? "card: a supporter's pass changed"
            : "card: a supporter edited their card",
        content: toB64Utf8(content),
        ...(file.sha ? { sha: file.sha } : {}),
      }),
    });
    if (put.ok) return json({ ok: true, key, edit: edits[key], ...(renew ? {} : byPass) });
    if (put.status !== 409 && put.status !== 422) return json({ error: "upstream" }, 502);
  }
  return json({ error: "upstream" }, 502);
}
