// Founder numbers (R-OXB.3): the numbered Founder pack and the people who gave
// before launch.
//
// The app draws a Founder plate ("No. 037 of 500"), puts Founders first on the
// wall and shows how many numbers are taken. It reads two things from the
// manifest: `founders`, the sale settings plus `sold`, and `founder_no` on a
// supporter card.
//
// Numbers are permanent. A run never renumbers anybody: every assignment is
// kept in founders-assigned.json, and a run only appends the next numbers for
// people it has not seen before. That is why a gift recorded late, even one
// dated before somebody already numbered, takes the next number instead of
// sliding everyone after it down one.
//
// Pure: no network, no file I/O. aggregate.mjs reads and writes the files.

import { createHash } from "node:crypto";

import { codeFrom, codeOwns, fold, hashCode } from "./cards.mjs";

export const FOUNDER_DEFAULTS = {
  cap: 500,
  price_usd: 10,
  plus_price_usd: 25,
  until: "",
  checkout: "",
  plus_checkout: "",
  pass_months: 0,
  launch: "2026-12-15",
  stripe_payment_links: [],
  stripe_plus_payment_links: [],
};

const str = (v) => (typeof v === "string" ? v.trim() : "");
const num = (v, fallback) => (Number.isFinite(Number(v)) && v !== "" && v !== null ? Number(v) : fallback);
const ids = (v) => (Array.isArray(v) ? v.map(str).filter(Boolean) : []);

/** founders.json with every field present and typed. A missing or mistyped
 *  field falls back to the default rather than failing the run: the same
 *  script publishes the donation totals. */
export function founderSettings(raw = {}) {
  const r = raw ?? {};
  const launch = str(r.launch);
  return {
    cap: Math.max(0, Math.floor(num(r.cap, FOUNDER_DEFAULTS.cap))),
    price_usd: num(r.price_usd, FOUNDER_DEFAULTS.price_usd),
    plus_price_usd: num(r.plus_price_usd, FOUNDER_DEFAULTS.plus_price_usd),
    until: /^\d{4}-\d{2}-\d{2}$/.test(str(r.until)) ? str(r.until) : "",
    checkout: str(r.checkout),
    plus_checkout: str(r.plus_checkout),
    pass_months: Math.min(12, Math.max(0, Math.floor(num(r.pass_months, FOUNDER_DEFAULTS.pass_months)))),
    launch: /^\d{4}-\d{2}-\d{2}$/.test(launch) ? launch : FOUNDER_DEFAULTS.launch,
    stripe_payment_links: ids(r.stripe_payment_links),
    stripe_plus_payment_links: ids(r.stripe_plus_payment_links),
  };
}

/** The month a record falls in: its `month`, or the date its `at` names. */
function monthOf(r) {
  const m = str(r?.month);
  if (/^\d{4}-\d{2}$/.test(m)) return m;
  const at = str(r?.at);
  return /^\d{4}-\d{2}-\d{2}/.test(at) ? at.slice(0, 7) : "";
}

/** The calendar date an `at` names, as written (its own zone), or "". */
function dayOf(r) {
  const at = str(r?.at);
  return /^\d{4}-\d{2}-\d{2}/.test(at) && at.slice(0, 7) === monthOf(r) ? at.slice(0, 10) : "";
}

/** A hand-recorded WeChat or Alipay bill line keeps its own minute in the
 *  ledger id (`wechat:2026-09-05-1651-1.00`), while `month` has no day. Those
 *  bills read in China Standard Time (UTC+8), so the minute can sort against
 *  Stripe's clock instead of falling back to file order, which is the order
 *  the bills were typed in, not the order people gave. */
function billInstant(r) {
  const m = /^(?:wechat|alipay):(\d{4}-\d{2}-\d{2})-(\d{2})(\d{2})-/.exec(str(r?.id));
  if (!m || m[1].slice(0, 7) !== monthOf(r)) return NaN;
  return Date.parse(`${m[1]}T${m[2]}:${m[3]}:00+08:00`);
}

/** Epoch milliseconds of an exact `at` or bill-line id, or NaN for none. */
function instantOf(r) {
  const at = str(r?.at);
  return dayOf(r) && /T\d{2}:\d{2}/.test(at) ? Date.parse(at) : billInstant(r);
}

/** "founder_plus", "founder" or "" for a record: a ledger entry marked with
 *  the goal, or a Stripe payment made through a listed Payment Link. */
export function purchaseKind(r, settings) {
  // aggregate.mjs moves a hand-recorded sale's goal to `founder_goal`, so the
  // money still counts toward a real goal.
  const goal = str(r?.founder_goal) || str(r?.goal);
  const link = str(r?.payment_link);
  if (goal === "founder_plus" || (link && settings.stripe_plus_payment_links.includes(link))) {
    return "founder_plus";
  }
  if (goal === "founder" || (link && settings.stripe_payment_links.includes(link))) return "founder";
  return "";
}

/** Whether a record is a gift made before launch. A gift in the launch month
 *  with no day cannot be placed either side of the date, so it is not
 *  counted here and the caller reports it (`undated`). */
function prelaunch(r, launch) {
  const month = monthOf(r);
  if (!month) return false;
  if (month < launch.slice(0, 7)) return true;
  if (month > launch.slice(0, 7)) return false;
  const day = dayOf(r);
  return Boolean(day) && day < launch;
}

/** The identity a number is kept under: the case-folded display name, which
 *  is what the wall groups cards by (cards.mjs buildWall). A Founder pack
 *  bought with no name still bought a number, so it is keyed by a digest of
 *  its record id: the id itself is not published, only that it was a sale.
 *
 *  `owners` is card-owners.mjs `bindCardOwners`. A payment that carries a
 *  donation code which does not own the card its name names is somebody else
 *  using that name: it never takes or blocks that card's number. A gift of
 *  that kind takes none; a sale is keyed by its digest, as if unnamed. */
export function founderKey(r, { purchase = false, owners = null } = {}) {
  const name = fold(r?.name);
  const code = codeFrom(r);
  const stranger = Boolean(owners && name && code && !codeOwns(owners, name, hashCode(code)));
  if (name && !stranger) return name;
  return purchase ? saleKey(r) : "";
}

/** The key of a sale no name was put on. */
const saleKey = (r) => (str(r?.id) ? `anon:${createHash("sha256").update(str(r.id)).digest("hex").slice(0, 16)}` : "");

/** `list` in the order the gifts were made. Month first. Within a month the
 *  records keep their input order (stripe, then the ledger in file order,
 *  then Afdian, as aggregate.mjs builds them), except that the records with an
 *  exact time are sorted by it among the places they hold. That is ledger
 *  order where there is no clock to go on, and the clock where there is. */
export function giftOrder(list) {
  const byMonth = new Map();
  list.forEach((r, i) => {
    const m = monthOf(r);
    byMonth.set(m, [...(byMonth.get(m) ?? []), { r, i, t: instantOf(r) }]);
  });
  const out = [];
  for (const m of [...byMonth.keys()].sort()) {
    const slots = byMonth.get(m);
    const timed = slots.filter((s) => !Number.isNaN(s.t)).sort((a, b) => a.t - b.t || a.i - b.i);
    let k = 0;
    for (const s of slots) out.push(Number.isNaN(s.t) ? s.r : timed[k++].r);
  }
  return out;
}

/** Every assignment after this run: the ones already made, unchanged, plus
 *  the next numbers for new Founders, until `cap`.
 *
 *  Gifts before launch are numbered first, in the order they were made, one
 *  number per person at their first gift. Then Founder pack sales, in
 *  purchase order. Somebody who already holds a number never takes a second
 *  one, whatever else they buy.
 *
 *  `records` is the wall's own input (every rail, after aliases and code
 *  links). Returns `{ assigned, added, undated }`: `undated` lists the ids of
 *  launch-month gifts with no day, which this cannot place.
 *
 *  `append: false` keeps every number already given and adds none: for a run
 *  that could not read every rail, where a new number would be given out of
 *  order and then kept forever.
 *
 *  `owners` (card-owners.mjs) keeps a payment under another supporter's name
 *  off that name's number (`founderKey`). `collisions` lists, for the owner
 *  to review, the ids of the sales whose name an earlier gift or sale in
 *  these records already claimed, and of the sales keyed apart from the name
 *  they carried: a sale with no code cannot be told apart from the holder
 *  buying again. A sale that alone holds its name's number is not listed,
 *  however many runs have kept it. */
export function assignFounders(records, { assigned = [], settings: raw, append = true, owners = null } = {}) {
  const settings = founderSettings(raw);
  const kept = (assigned ?? []).filter((a) => a && str(a.key) && Number.isInteger(a.no) && a.no > 0);
  const taken = new Set(kept.map((a) => a.key));
  let next = kept.reduce((max, a) => Math.max(max, a.no), 0) + 1;

  const gifts = [];
  const sales = [];
  const undated = [];
  for (const r of records ?? []) {
    const kind = purchaseKind(r, settings);
    if (kind) {
      sales.push({ ...r, founder_kind: kind });
    } else if (prelaunch(r, settings.launch)) {
      gifts.push(r);
    } else if (monthOf(r) === settings.launch.slice(0, 7) && !dayOf(r) && fold(r?.name)) {
      undated.push(str(r?.id) || fold(r.name));
    }
  }

  const added = [];
  const collisions = [];
  const claimed = new Set();
  const take = (r, kind, purchase) => {
    const key = founderKey(r, { purchase, owners });
    // A pack bought without a name has its number under the sale. Once its
    // buyer typed a name on their card (unnamed.mjs), the number goes there.
    const sale = append && purchase && key ? kept.findIndex((a) => a.key === saleKey(r)) : -1;
    if (sale >= 0 && !taken.has(key)) {
      kept[sale] = { ...kept[sale], key };
      taken.add(key);
    }
    const again = Boolean(key) && claimed.has(key);
    if (key) claimed.add(key);
    if (purchase && key && (again || (fold(r?.name) && key !== fold(r.name)))) {
      collisions.push(str(r?.id) || key);
    }
    if (!append || !key || taken.has(key) || kept.length + added.length >= settings.cap) return;
    taken.add(key);
    added.push({ no: next++, key, month: monthOf(r), rail: str(r?.platform), kind });
  };
  for (const r of giftOrder(gifts)) take(r, "gift", false);
  for (const r of giftOrder(sales)) take(r, r.founder_kind, true);

  return { assigned: [...kept, ...added], added, undated, collisions };
}

/** The manifest's `founders` block, field for field what the app reads
 *  (native/app/src/supporters_data.rs). An empty `checkout` keeps the block:
 *  the pack is listed, just not buyable yet. `pass_months` is what the app and
 *  the site say comes with a pack. The payment server gives it, by its own
 *  dashboard value FOUNDER_PASS_MONTHS, so change both together. */
export function founderBlock(raw, assigned = []) {
  const s = founderSettings(raw);
  return {
    cap: s.cap,
    sold: Math.min((assigned ?? []).length, s.cap),
    price_usd: s.price_usd,
    checkout: s.checkout,
    until: s.until,
    plus_price_usd: s.plus_price_usd,
    plus_checkout: s.plus_checkout,
    pass_months: s.pass_months,
  };
}

/** The wall keys of everybody who bought Founder+ (R-PIY.4), however they got
 *  their number: somebody who gave before launch, or bought the Founder pack
 *  first, keeps that number and buys Founder+ later. `records` holds no
 *  refunded sale, so a refund takes the key out again. */
export function founderPlusKeys(records, { settings: raw, owners = null } = {}) {
  const settings = founderSettings(raw);
  const keys = new Set();
  for (const r of records ?? []) {
    if (purchaseKind(r, settings) !== "founder_plus") continue;
    const key = founderKey(r, { purchase: true, owners });
    if (key) keys.add(key);
  }
  return keys;
}

/** The wall with `founder_no` on every card that holds a number. Matched on
 *  the card's name before any card edit renames it, so call this before
 *  `applyCardEdits`. Order is left alone: the app sorts Founders first.
 *  `plus` is `founderPlusKeys`. */
export function applyFounderNumbers(cards, assigned = [], plus = new Set()) {
  const byKey = new Map((assigned ?? []).map((a) => [a.key, a]));
  return (cards ?? []).map((c) => {
    const key = fold(c?.name);
    const a = byKey.get(key);
    if (!a?.no) return c;
    // R-PIY.5 (D1315): the founders wall in the Polyvox world shows Founder+
    // buyers only, and the Lighthouse look opens for them alone
    // (card-edit.mjs `cardProgress`), so each numbered card also says which
    // kind of Founder it is: founder_plus for whoever bought that, else what
    // earned the number, a gift before launch or the Founder pack.
    const kind = plus.has(key) ? "founder_plus" : a.kind;
    return kind ? { ...c, founder_no: a.no, founder_kind: kind } : { ...c, founder_no: a.no };
  });
}

/** The Founder numbers held under the keys of `records`, as `{ id, no }`.
 *  For the run log: a number is permanent, so one whose Stripe payment was
 *  refunded or disputed (stripe.mjs `stripeReversals`) stays until the owner
 *  edits founders-assigned.json by hand, and this names it. A name-keyed
 *  number may come from another payment by the same card. */
export function heldNumbers(records, assigned = [], { owners = null } = {}) {
  const byKey = new Map((assigned ?? []).map((a) => [a?.key, a?.no]));
  const out = [];
  for (const r of records ?? []) {
    const no = byKey.get(founderKey(r, { purchase: true, owners }));
    if (no) out.push({ id: str(r?.id), no });
  }
  return out;
}
