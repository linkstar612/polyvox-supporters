// Which donation code owns each supporter card (security audit 2026-12-15).
//
// A card is a case-folded display name, and the payer types that name. When
// ownership was read off the payments alone, a license holder who paid a
// dollar under another supporter's name with their own code could edit that
// card and wear its trophies. Now the first donation code ever carried under a
// name owns that card for good. The binding is kept in card-owners.json, the
// way bands-earned.json is kept: a run never changes an owner already written
// and only adds the names it has not seen, in the order they were paid.
//
// A later payment under an owned name with another code still counts toward
// the card. That code edits nothing on it and unlocks nothing from it, until
// the owner adds its hash to the name's `approved` list by hand (a supporter's
// new PC, a second install).
//
// Pure: no network, no file I/O. aggregate.mjs reads and writes the file.

import { codeFrom, fold, hashCode } from "./cards.mjs";
import { giftOrder } from "./founders.mjs";

const HASH_RE = /^[0-9a-f]{64}$/;
const hashOf = (v) => String(v ?? "").trim().toLowerCase();

/** The binding after this run: `previous` (card-owners.json) unchanged, plus
 *  the first code of every named card it does not hold yet. `owners` maps a
 *  case-folded card name to a code hash; `approved` maps a name to the extra
 *  hashes the owner allowed, and is only ever edited by hand. `added` lists
 *  the names bound in this run, for the run log.
 *
 *  `records` are the aggregator's records after aliases and code links. They
 *  are read in payment order (founders.mjs `giftOrder`: month, then clock),
 *  so the code that paid first under a name is the one that owns it.
 *
 *  `append: false` keeps every owner already written and adds none: for a
 *  run that could not read Stripe, where the first code it sees under a name
 *  may not be the first that paid, and a binding is kept for good. */
export function bindCardOwners(records, previous = {}, { append = true } = {}) {
  const owners = new Map();
  for (const [name, hash] of Object.entries(previous?.owners ?? {})) {
    const key = fold(name);
    if (key && HASH_RE.test(hashOf(hash)) && !owners.has(key)) owners.set(key, hashOf(hash));
  }
  const approved = new Map();
  for (const [name, list] of Object.entries(previous?.approved ?? {})) {
    const key = fold(name);
    const hashes = (Array.isArray(list) ? list : []).map(hashOf).filter((h) => HASH_RE.test(h));
    if (key && hashes.length) approved.set(key, [...new Set([...(approved.get(key) ?? []), ...hashes])]);
  }
  const added = [];
  const coded = append ? (records ?? []).filter((r) => fold(r?.name) && codeFrom(r)) : [];
  for (const r of giftOrder(coded)) {
    const key = fold(r.name);
    if (owners.has(key)) continue;
    owners.set(key, hashCode(codeFrom(r)));
    added.push(key);
  }
  // fromEntries defines each name as an own property, so a donor who types
  // "__proto__" is a name like any other.
  return {
    owners: Object.fromEntries(owners),
    approved: Object.fromEntries(approved),
    added,
  };
}
