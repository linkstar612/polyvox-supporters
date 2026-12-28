// Payments nobody put a name on (polyvox-vrc R-PRT.9).
//
// The name at the checkout is optional. A payment without one was counted, and
// a Founder pack got its number, but its buyer had no card and the app nothing
// to show them. The app's own code is on such a payment all the same, so:
//
//  - it joins the card its install already has, also when the license, and the
//    code with it, was renewed since that card was paid for;
//  - an install with no card yet may save one (`manifest.unnamed_codes`, which
//    the doorman reads), and the name typed there becomes the payment's name.
//
// Pure: no network, no file I/O. rebuild.mjs reads and writes the files.

import { checkEdit } from "./card-edit.mjs";
import { buildWall, cardCodes, codeFrom, fold, hashCode } from "./cards.mjs";
import { withInstall } from "./installs.mjs";

const newestFirst = (a, b) => String(b?.at ?? "").localeCompare(String(a?.at ?? ""));

/** `records` with a name on every payment whose install tells one: the name of
 *  the card it owns, or the one it typed on a card saved since. `binding` is
 *  card-owners.json, `edits` card-edits.json. A name somebody else has (`taken`,
 *  another card, another install that typed it first) or that the owner struck
 *  (`reverts`) names nobody. Returns new records; the input is never mutated. */
export function nameLater(records, { binding = {}, edits = {}, taken = [], reverts = [] } = {}) {
  const cards = cardCodes(binding);
  const struck = new Set((reverts ?? []).map(fold));
  const shown = new Map();
  for (const r of records ?? []) if (fold(r?.name) && !shown.has(fold(r.name))) shown.set(fold(r.name), r.name);
  const used = new Set([...shown.keys(), ...Object.keys(binding?.owners ?? {}), ...(taken ?? [])].map(fold));
  const typedBy = new Map();
  return (records ?? []).map((r) => {
    const code = fold(r?.name) ? "" : codeFrom(r);
    if (!code) return r;
    const install = withInstall([hashCode(code)], binding?.now);
    const own = install.map((h) => cards.get(h)).find(Boolean);
    const saved = install.map((h) => edits?.[h]).filter(Boolean).sort(newestFirst)[0];
    const { name } = checkEdit({ name: saved?.name }).edit ?? {};
    if (own) return { ...r, name: shown.get(own) ?? (fold(name) === own ? name : own) };
    if (install.some((h) => struck.has(h))) return r;
    if (!name || used.has(fold(name)) || struck.has(fold(name))) return r;
    const by = [...install].sort()[0];
    if ((typedBy.get(fold(name)) ?? by) !== by) return r;
    typedBy.set(fold(name), by);
    return { ...r, name };
  });
}

/** The installs that paid and have no card yet, `[{ codes, band, no }]`: every
 *  hash of the install, the band its card will have, and its Founder number.
 *  `records` after `nameLater`, `numberOf(record)` the number a sale holds. */
export function unnamedInstalls(records, { now = {}, bands, numberOf = () => undefined } = {}) {
  const byInstall = new Map();
  for (const r of records ?? []) {
    const code = fold(r?.name) ? "" : codeFrom(r);
    if (!code) continue;
    const codes = withInstall([hashCode(code)], now).sort();
    const held = byInstall.get(codes[0]) ?? { codes, paid: [] };
    held.paid.push(r);
    byInstall.set(codes[0], held);
  }
  return [...byInstall.values()].map(({ codes, paid }) => ({
    codes,
    band: buildWall(paid.map((r) => ({ ...r, name: "unnamed" })), { bands })[0]?.band,
    no: paid.map(numberOf).find(Boolean),
  }));
}
