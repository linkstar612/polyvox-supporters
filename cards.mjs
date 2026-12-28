// The supporter card: who is on the wall, and what they are wearing.
//
// Split out of aggregate.mjs so it can be unit-tested. aggregate.mjs runs its
// work at the top level (it polls Stripe and Afdian and writes files), so
// anything importable has to live beside it, the way wall.mjs already does.
//
// Five derived fields, all additive to `schema: 1`:
//
//   rails    every place one person's money arrived from, sorted and deduped.
//            `platform` stays the first of them so an older app still reads a
//            card it understands.
//   level    1 to 4, from how many distinct months they have supported in. A
//            duration; apps from before `band` color the card by it.
//   place    1 for whoever has given the most in total, then down the wall
//            (R-DON.14). The supporters array is published in this order.
//   band     bronze, silver, gold, platinum or diamond, from that same total
//            (`BANDS`, moved by overrides.json -> `bands`). A band once earned
//            is kept in bands-earned.json, so a raised step never lowers a
//            card (R-OJJ.10). The order and the band show a range; the total
//            itself never reaches this file.
//   badges   trophy ids from manifest.achievements. The first donation earns
//            one by itself, which is the point: a wall you can join.
//
// The catalog itself ships in the manifest rather than in the app, so a new
// trophy needs no app release.

import { createHash } from "node:crypto";

import { CARD_CATALOG } from "./card-catalog.mjs";
import { DOORMAN_PROGRESS, cardProgress, checkEdit, lookRefused, lookShape, perksBeyond, socialUrl } from "./card-edit.mjs";
import { installs } from "./installs.mjs";
import { LADDER } from "./ladder.mjs";
import { cardThemes, livePass } from "./pass.mjs";

/// Every trophy the wall can show. `color` is the trophy's own, not the card's.
/// Ids are permanent: unlock rows and installed apps key on them, so a trophy
/// is renamed through its label (first_light reads "Backer" and two_rails
/// "Multi-platform" since 2026-10-09) and never through its id.
export const ACHIEVEMENTS = [
  {
    id: "prealpha",
    label: "Pre-alpha tester",
    description: "Ran Polyvox before the first alpha build.",
    color: "#a78bfa",
  },
  {
    id: "alpha",
    label: "Alpha tester",
    description: "Ran Polyvox during the alpha.",
    color: "#38bdf8",
  },
  {
    id: "first_light",
    label: "Backer",
    description: "Backed Polyvox with a donation.",
    color: "#fb923c",
  },
  {
    id: "two_rails",
    label: "Multi-platform",
    description: "Gave through more than one platform.",
    color: "#34d399",
  },
  {
    id: "three_months",
    label: "Three months",
    description: "Gave in three different months.",
    color: "#f472b6",
  },
  {
    id: "first_of_month",
    label: "First of the month",
    description: "Gave on the 1st, or before anyone else that month.",
    color: "#a3e635",
  },
];

/// Catalog order, so a card's trophy row is stable between runs.
const BADGE_RANK = new Map(ACHIEVEMENTS.map((a, i) => [a.id, i]));

/// The card styles a supporter may pick through the wall opt-in. The mint
/// Worker and this file validate against the same list, so an unknown id
/// falls back to the plain card rather than reaching the app.
export const CARD_STYLES = ["plain", "friend_gold", "visitor_cyan", "pulse", "aurora"];

export const fold = (s) => String(s ?? "").trim().toLowerCase();

/** One person, one card, even when a live rail spelled them differently.
 *  `aliases` maps a display name as a rail delivered it to the name the card
 *  wears (`overrides.json` -> `aliases`); both sides are case-folded. A ledger
 *  entry can be renamed in place, but Stripe and Afdian records are pulled
 *  fresh on every run, so for them this is the only place a rename can happen.
 *  Returns new records; the input is never mutated. */
export function applyAliases(records, aliases = {}) {
  const map = new Map(
    Object.entries(aliases ?? {}).map(([from, to]) => [fold(from), String(to ?? "").trim()]),
  );
  if (!map.size) return records ?? [];
  return (records ?? []).map((r) => {
    const to = map.get(fold(r?.name));
    return to ? { ...r, name: to } : r;
  });
}

/// Months supported, mapped to the four card colors.
///
/// One month is a real level, not a zero: somebody who gave once is on the
/// wall and should look like it. The steps widen as they go because the gap
/// between a first month and a second is the one worth showing.
export function levelFor(monthCount) {
  const n = Number(monthCount) || 0;
  if (n >= 7) return 4;
  if (n >= 4) return 3;
  if (n >= 2) return 2;
  return 1;
}

/// The bands a card can wear, lowest first, with the total in USD that reaches
/// each (R-DON.14). Named after Google Play's five so the order reads without a
/// legend; the app draws each one as a material. The steps sit on the
/// quick-donate amounts: one $10 is silver, one $25 gold, one $50 platinum.
export const BANDS = [
  { id: "bronze", min_usd: 0 },
  { id: "silver", min_usd: 10 },
  { id: "gold", min_usd: 25 },
  { id: "platinum", min_usd: 50 },
  { id: "diamond", min_usd: 100 },
];

/// Whole cents, so a total that converted through CNY lands on the step it was
/// paid to reach rather than a float's width under it.
const cents = (usd) => Math.round((Number(usd) || 0) * 100);

/// The thresholds in force, from `overrides.json` -> `bands` (R-OJJ.10).
///
/// That map is the one value the owner edits to move a step, for example
/// `{ "diamond": 150 }`. A band it leaves out keeps its default from `BANDS`;
/// an unknown id, a negative number or a step that would sit below the one
/// before it is ignored, so a typo can never reorder the bands. Bronze is the
/// floor and always starts at 0.
export function resolveBands(config = {}) {
  let floor = 0;
  return BANDS.map((b, i) => {
    const asked = Number(config?.[b.id]);
    const min = i === 0 ? 0 : Number.isFinite(asked) && asked >= floor ? asked : Math.max(b.min_usd, floor);
    floor = min;
    return { id: b.id, min_usd: min };
  });
}

/// The highest band a total reaches under `bands` (today's, by default).
/// Everybody on the wall gave something, so the floor is bronze.
export function bandFor(usd, bands = BANDS) {
  const c = cents(usd);
  let band = bands[0].id;
  for (const b of bands) if (c >= Math.round(b.min_usd * 100)) band = b.id;
  return band;
}

const BAND_RANK = new Map(BANDS.map((b, i) => [b.id, i]));

/// The higher of two band ids. An id that is not a band ranks below bronze, so
/// a hand edit that misspells one cannot lift or sink anybody.
export function higherBand(a, b) {
  const ra = BAND_RANK.get(a) ?? -1;
  const rb = BAND_RANK.get(b) ?? -1;
  if (ra < 0 && rb < 0) return BANDS[0].id;
  return ra >= rb ? a : b;
}

/// The earned-band record after this run (R-OJJ.10): a supporter keeps the
/// highest band they ever reached, at the thresholds that were in force when
/// they reached it, so raising a step later never takes a band away.
///
/// `previous` is `bands-earned.json` -> `earned`, keyed by the case-folded card
/// name. `cards` is the wall as `buildWall` built it, whose `band` already is
/// the higher of the stored one and today's. An entry whose card is missing
/// this run is kept as it was: a run that could not reach Stripe drops every
/// Stripe donor for that run, and pruning here would delete their band.
/// Returns a new object; neither input is mutated.
export function updateEarned(previous = {}, cards = [], month = "") {
  const out = { ...(previous ?? {}) };
  for (const c of cards ?? []) {
    const key = fold(c?.name);
    if (!key || !BAND_RANK.has(c?.band)) continue;
    const prior = out[key];
    if (prior && higherBand(prior.band, c.band) === prior.band) continue;
    out[key] = { band: c.band, since: month };
  }
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => a.localeCompare(b)));
}

/// Which trophies a card wears.
///
/// `prealpha` is the only one that is not derived: it is the hand-kept list in
/// overrides.json, or an era the license mint already proved. Everything else
/// falls out of the ledger, which is what makes a first donation unlock one on
/// its own.
export function badgesFor({
  name = "",
  rails = [],
  monthCount = 0,
  entries = 0,
  firstOfMonth = false,
  prealpha = new Set(),
  eras = new Map(),
} = {}) {
  const key = fold(name);
  const out = new Set();
  if (prealpha.has(key) || eras.get(key) === "prealpha") out.add("prealpha");
  if (eras.get(key) === "alpha") out.add("alpha");
  if (entries > 0) out.add("first_light");
  if (rails.length >= 2) out.add("two_rails");
  if (monthCount >= 3) out.add("three_months");
  if (firstOfMonth) out.add("first_of_month");
  return [...out].sort((a, b) => (BADGE_RANK.get(a) ?? 99) - (BADGE_RANK.get(b) ?? 99));
}

// --- First of the month -------------------------------------------------------
//
// A monthly goal starts over at 00:00 UTC on the 1st (goals.mjs), and this is
// the trophy for opening it. Everyone who gave on the 1st earns it. A month
// nobody opened on the 1st goes to its earliest payment instead, and when that
// payment was anonymous the month stays unclaimed rather than passing to the
// second donor. Earned once per person, like every other trophy.
//
// `at` is when the money moved. The day is read on the record's own clock, the
// same one its `month` came from: UTC for Stripe, Afdian and Ko-fi, the bill's
// for a hand entry, so a WeChat payment at 07:00 Beijing time on the 1st counts
// as the 1st. The earliest payment is compared as an instant instead, because a
// day on one clock cannot be ordered against a day on another.
//
// A payment with no time cannot be placed. It never costs anybody a 1st they
// can show, but while one sits in a month nobody is named that month's first:
// it might have come first, and a trophy on the wrong person is worse than
// none. That is why July to September 2026, whose Ko-fi entries predate `at`,
// can only be won on the 1st.

/** "YYYY-MM-DD" a record was paid on, or "" when its `at` is missing or falls
 *  outside its own `month`. */
export function dayOf(record) {
  const at = String(record?.at ?? "");
  return /^\d{4}-\d{2}-\d{2}/.test(at) && at.slice(0, 7) === record?.month ? at.slice(0, 10) : "";
}

/** Epoch milliseconds of a timed `at`, or NaN for a bare date or none. */
function instantOf(record) {
  const at = String(record?.at ?? "");
  return dayOf(record) && /T\d{2}:\d{2}/.test(at) ? Date.parse(at) : NaN;
}

/** Every payment that earned the trophy, plus the months that could only be
 *  scored on the 1st because a payment in them carries no time. Wall-only rows
 *  carry no money and never open a month. */
export function firstOfMonth(records) {
  const byMonth = new Map();
  for (const r of records ?? []) {
    if (!(Number(r?.usd) > 0) || !/^\d{4}-\d{2}$/.test(String(r?.month ?? ""))) continue;
    byMonth.set(r.month, [...(byMonth.get(r.month) ?? []), r]);
  }
  const won = new Set();
  const untimed = [];
  for (const [month, list] of [...byMonth].sort(([a], [b]) => a.localeCompare(b))) {
    const onFirst = list.filter((r) => dayOf(r) === `${month}-01`);
    if (onFirst.length) {
      for (const r of onFirst) won.add(r);
      continue;
    }
    const times = list.map(instantOf);
    if (times.some(Number.isNaN)) {
      untimed.push(month);
      continue;
    }
    const first = Math.min(...times);
    list.forEach((r, i) => {
      if (times[i] === first) won.add(r);
    });
  }
  return { won, untimed };
}

/** `records` with `first_of_month: true` on every payment that earned it. New
 *  objects; the input is never mutated. */
export function markFirstOfMonth(records) {
  const { won, untimed } = firstOfMonth(records);
  return {
    records: (records ?? []).map((r) => (won.has(r) ? { ...r, first_of_month: true } : r)),
    untimed,
  };
}

/// Fold every record for one person into the card the wall renders. Identity
/// is the display name, case-folded: a one-off Ko-fi donation carries no
/// stable donor id, and merging two people who chose the same public name is
/// the acceptable end of that trade. The same fold is what joins one person's
/// Ko-fi and WeChat rails onto a single card.
///
/// Every card comes from a payment. The hand-kept founders list is gone
/// (R-DON.14): nobody could fairly hold that trophy, so nothing grants it.
export function buildWall(records, options = {}) {
  const {
    patronUsd = 25,
    prealpha = new Set(),
    eras = new Map(),
    cardStyles = {},
    // R-OJJ.10: the thresholds in force, and the band each card already earned.
    bands = BANDS,
    earned = {},
  } = options;
  const earnedBand = (name) => earned?.[fold(name)]?.band;
  const styles = new Map(
    Object.entries(cardStyles).map(([n, s]) => [fold(n), String(s ?? "")]),
  );
  const styleFor = (name) => {
    const s = styles.get(fold(name));
    return s && CARD_STYLES.includes(s) ? s : "";
  };

  const byPerson = new Map();
  for (const r of records) {
    if (!r.name) continue; // anonymous: counted in the goal, never named
    const key = fold(r.name);
    const person = byPerson.get(key) ?? {
      name: r.name,
      platform: r.platform,
      rails: new Set(),
      months: new Set(),
      usd: 0,
      entries: 0,
      recurring: false,
      firstOfMonth: false,
      link: "",
      style: "",
    };
    if (r.platform) person.rails.add(String(r.platform));
    person.months.add(r.month);
    person.usd += r.usd;
    person.entries += 1;
    person.recurring ||= Boolean(r.recurring);
    person.firstOfMonth ||= r.first_of_month === true;
    person.link ||= r.link ?? "";
    // A style the supporter picked through the wall opt-in travels on the
    // record. First one wins; the hand-kept map below is the fallback.
    person.style ||= CARD_STYLES.includes(String(r.style ?? "")) ? String(r.style) : "";
    byPerson.set(key, person);
  }

  const cards = [...byPerson.values()].map((p) => {
    const tier = p.recurring || p.usd >= patronUsd ? "patron" : "supporter";
    const months = [...p.months].sort();
    const rails = [...p.rails].sort();
    const style = p.style || styleFor(p.name);
    return {
      name: p.name,
      tier,
      since: months[0],
      link: p.link,
      permanent: false,
      // The first rail, kept for readers that predate `rails`.
      platform: p.platform,
      rails,
      level: levelFor(months.length),
      // Set once the wall is sorted, below.
      place: 0,
      // Never lower than the band already earned, whatever today's steps say.
      band: earnedBand(p.name)
        ? higherBand(earnedBand(p.name), bandFor(p.usd, bands))
        : bandFor(p.usd, bands),
      badges: badgesFor({
        name: p.name,
        rails,
        monthCount: months.length,
        entries: p.entries,
        firstOfMonth: p.firstOfMonth,
        prealpha,
        eras,
      }),
      ...(style ? { style } : {}),
      // Every month is stamped with the tier the card wears today rather than
      // whatever was held back then: the strip exists to show duration, and
      // one that changed color part-way would read as a rank history.
      months: Object.fromEntries(months.map((m) => [m, tier])),
    };
  });

  // Most given first (R-DON.14). A tie goes to whoever supported in more
  // months, then to whoever came first, then to the name, so the order never
  // depends on which rail answered first. The totals stay in this function:
  // only the place they produce is published.
  const totals = new Map([...byPerson.entries()].map(([key, p]) => [key, cents(p.usd)]));
  cards.sort(
    (a, b) =>
      totals.get(fold(b.name)) - totals.get(fold(a.name)) ||
      Object.keys(b.months).length - Object.keys(a.months).length ||
      String(a.since).localeCompare(String(b.since)) ||
      fold(a.name).localeCompare(fold(b.name)),
  );
  cards.forEach((card, i) => {
    card.place = i + 1;
  });
  return cards;
}

// --- R-OCS.10: tying a donation back to the app that made it -----------------
//
// The app derives a short code from the license on disk and shows it. On
// Stripe it rides the link as `client_reference_id`; on every other rail the
// donor types it into the payment note. Here it becomes a SHA-256 key, and the
// app recognizes its own row by hashing its own code.
//
// Only the hash is published, so this file still names nobody: a reader who
// does not already hold the code learns nothing from the key, and a machine
// that never donated finds no row.

/// `PV-` plus six RFC 4648 base32 characters. Matched anywhere in the text
/// because a payment note is a sentence, not a field.
const CODE_RE = /PV-[A-Z2-7]{6}/;

export const hashCode = (code) => createHash("sha256").update(code).digest("hex");

/// The code a record carries, or "". Upper-cased first: base32 has no
/// lowercase, and somebody typing it into a phone keyboard will send one.
export function codeFrom(record) {
  const haystack = [record?.client_reference_id, record?.note, record?.message]
    .filter(Boolean)
    .join(" ")
    .toUpperCase();
  return haystack.match(CODE_RE)?.[0] ?? "";
}

/// A blank-name payment joins the card its donation code already named.
///
/// The code comes from the donor's own license, so a returning donor who left
/// the name field empty is still the person who typed a name last time, and no
/// email is consulted to know it (owner decision, 2026-10-12: a tip from a
/// named supporter landed anonymous because the field was skipped). A code
/// that has carried two different names links nothing, since either guess
/// would put money on the wrong card. A record that carries a name keeps it.
///
/// Run after `applyAliases`, so the alias target is the name that carries, and
/// before `markFirstOfMonth`, so a linked payment that opened a month earns
/// that card the trophy. Returns new records; the input is never mutated.
export function linkByCode(records) {
  const named = new Map();
  for (const r of records ?? []) {
    const name = String(r?.name ?? "").trim();
    const code = name ? codeFrom(r) : "";
    if (!code) continue;
    const names = named.get(code) ?? new Map();
    if (!names.has(fold(name))) names.set(fold(name), name);
    named.set(code, names);
  }
  if (!named.size) return records ?? [];
  return (records ?? []).map((r) => {
    if (String(r?.name ?? "").trim()) return r;
    const names = named.get(codeFrom(r));
    return names?.size === 1 ? { ...r, name: [...names.values()][0] } : r;
  });
}

/// The card names each code hash owns: the card's first code
/// (`binding.owners`), the ones the owner approved by hand
/// (`binding.approved`), and every other code of an install that has one of
/// those (`binding.now`, installs.mjs), since a renewed license is a new code.
function ownedBy(binding) {
  const names = new Map();
  const add = (hash, name) => names.set(hash, (names.get(hash) ?? new Set()).add(name));
  for (const [name, hash] of Object.entries(binding?.owners ?? {})) add(hash, name);
  for (const [name, list] of Object.entries(binding?.approved ?? {})) {
    for (const hash of Array.isArray(list) ? list : []) add(hash, name);
  }
  for (const group of installs(binding?.now)) {
    const held = [...group].flatMap((hash) => [...(names.get(hash) ?? [])]);
    for (const hash of group) for (const name of held) add(hash, name);
  }
  return names;
}

/// Whether the code with this hash owns the card with this name (`ownedBy`).
/// `binding` is card-owners.mjs `bindCardOwners` with the mint's `now`.
///
/// The name on a payment is free text, so it proves nothing about who paid.
/// Somebody who pays under another supporter's name with their own code still
/// adds money to that card, and owns nothing on it.
export function codeOwns(binding, name, hash) {
  return Boolean(fold(name) && ownedBy(binding).get(hash)?.has(fold(name)));
}

/// Which card each donation code names, keyed by the code's hash (R-OJJ.11).
///
/// A code names the card it owns (`codeOwns`), and a code that owns two cards
/// names none, since an edit would not know which one it meant. The keys are
/// published as `manifest.card_codes`, which tells the doorman a code may edit
/// a card and says nothing about which: the names stay in this function.
export function cardCodes(binding) {
  const out = new Map();
  for (const [hash, set] of ownedBy(binding)) if (set.size === 1) out.set(hash, [...set][0]);
  return out;
}

/// The fields a card edit can carry, in the order card-edit.mjs checks them.
/// Socials are read apart, with the 18+ box they need (R-OSL.3). A developer's
/// `band` is not here on purpose: no edit can set a supporter's band.
const EDIT_FIELDS = ["name", "tagline", "accent", "background", "avatar_url", "accent_hex"];
/// The guild card look (R-OXB.4, R-OXB.6, R-OXB.7), checked per card, plus
/// the motif, frame and stats strip (R-OXB.5), and the back of the card with
/// its two movements (R-PPB.6).
const LOOK_FIELDS = ["motif", "frame", "plate", "emblem", "stamps", "title", "stats", "turn", "hover", "study"];

/// The wall with each supporter's own edit applied (R-OJJ.11).
///
/// `edits` is card-edits.json -> `edits`, keyed by code hash; `owners` is
/// `cardCodes`. Every field is checked again with the Worker's own rules
/// (card-edit.mjs), so a hand edit to the file cannot put anything on the wall
/// the editor could not. A supporter with two PCs has an edit from each, and the
/// newest is the card. `reverts` is overrides.json -> `card_edit_reverts`:
/// a card name (as the ledger has it, or as edited) or a code hash, case-folded,
/// and an edit it matches is ignored, which is how the owner undoes one.
///
/// Applied last, after the bands, the unlocks and the tester merge, so a new
/// display name changes what the card reads and nothing that is keyed on the
/// name. A display name another card already uses is ignored. Returns new
/// cards; the input is never mutated.
///
/// R-PIY.8: an edit saved with a Supporter Pass that is still live on `today`
/// (`YYYY-MM-DD`, UTC) wears what the pass's level opens. The card's own band
/// is untouched, so the look goes on the run after the pass ends. A part that
/// comes with a Store theme stays, once the doorman saw its license (R-PQT.5).
export function applyCardEdits(cards, { edits = {}, owners = new Map(), reverts = [], today = "" } = {}) {
  const struck = new Set((reverts ?? []).map((r) => fold(r)));
  const byOwner = new Map();
  const oldestFirst = Object.entries(edits ?? {}).sort(([, a], [, b]) => String(a?.at ?? "").localeCompare(String(b?.at ?? "")));
  for (const [hash, raw] of oldestFirst) {
    const owner = owners.get(hash);
    if (!owner || struck.has(fold(hash))) continue;
    byOwner.set(owner, { ...storedEdit(raw), pass: livePass(raw?.pass, today), themes: cardThemes(raw?.themes) });
  }
  if (!byOwner.size) return cards ?? [];
  const taken = new Set((cards ?? []).map((c) => fold(c?.name)));
  return (cards ?? []).map((c) => {
    const key = fold(c?.name);
    const { edit, look, pass, themes } = byOwner.get(key) ?? {};
    if (!edit || struck.has(key) || (edit.name && struck.has(fold(edit.name)))) return c;
    const out = { ...c };
    if (edit.name && (fold(edit.name) === key || !taken.has(fold(edit.name)))) {
      out.name = edit.name;
      taken.add(fold(edit.name));
    }
    const opens = pass ? { ...c, band: higherBand(c?.band, pass) } : c;
    wear(out, { edit, look }, { progress: cardProgress(opens, { pass, themes }), band: opens?.band });
    return out;
  });
}

/// R-PIY.8: the cards of people who hold or held a Supporter Pass and never
/// gave, `[{ hash, card }]`, for the end of the wall. Nobody is here without
/// having saved a card: the doorman writes `pass` only onto an edit its owner
/// sent. The card starts as the plainest one on the wall (a pass is no gift,
/// so it has no total, band or trophy of its own) under the name its owner
/// typed, and `applyCardEdits` puts the look on. It stays when the pass ends,
/// without the look. A name somebody else wears leaves it out, and so does one
/// of the owner's `reverts`: here the typed name is all there is to undo.
export function passCards(edits = {}, { owners = new Map(), skip = [], cards = [], names = [], reverts = [] } = {}) {
  const struck = new Set((reverts ?? []).map((r) => fold(r)));
  const taken = new Set([...(cards ?? []).map((c) => c?.name), ...names].map(fold));
  const out = [];
  const rows = Object.entries(edits ?? {}).filter(
    ([hash, e]) => e?.pass && !owners.has(hash) && !skip.includes(hash) && !struck.has(fold(hash)),
  );
  rows.sort(([a, x], [b, y]) => String(x.pass.since).localeCompare(String(y.pass.since)) || a.localeCompare(b));
  for (const [hash, raw] of rows) {
    const { name } = checkEdit({ name: raw.name }).edit ?? {};
    if (!name || taken.has(fold(name)) || struck.has(fold(name))) continue;
    taken.add(fold(name));
    out.push({
      hash,
      card: {
        name,
        tier: "supporter",
        since: /^\d{4}-\d{2}$/.test(raw.pass.since ?? "") ? raw.pass.since : "",
        link: "",
        permanent: false,
        platform: "",
        rails: [],
        level: 1,
        place: (cards ?? []).length + out.length + 1,
        band: BANDS[0].id,
        badges: [],
        months: {},
      },
    });
  }
  return out;
}

/// One stored edit, checked again field by field, so one bad value drops that
/// field and keeps the rest. Socials are checked together with the 18+ box
/// they need (D1001). The look (R-OXB.4) waits for the card: its band and
/// badges decide it.
function storedEdit(raw) {
  const edit = {};
  for (const f of EDIT_FIELDS) Object.assign(edit, checkEdit({ [f]: raw?.[f] }).edit ?? {});
  Object.assign(edit, checkEdit({ socials: raw?.socials, adult: raw?.adult }).edit ?? {});
  const look = {};
  for (const f of LOOK_FIELDS) Object.assign(look, lookShape({ [f]: raw?.[f] }).look ?? {});
  return { edit, look };
}

/// Puts a checked edit on `card`, everything but its name. Checked against
/// this card, field by field, so a plate the card has not earned drops the
/// plate and keeps the title. A background or a color with an unlock of its own
/// (R-OXB.5, R-POZ.14) is checked the same way, a sticker by itself, and a perk
/// above the card's band is dropped even when the doorman let it through
/// (R-OSL.3).
function wear(card, { edit, look }, { progress, band }) {
  const beyond = new Set(perksBeyond({ ...edit, ...look }, band).map((p) => p.field));
  for (const f of EDIT_FIELDS.slice(1)) {
    if (!edit[f] || beyond.has(f)) continue;
    if ((f === "accent" || f === "background") && lookRefused({ [f]: edit[f] }, progress)) continue;
    card[f] = edit[f];
  }
  // The link is built from the platform's own pattern here, so what the wall
  // publishes is never a URL anybody typed.
  if (edit.socials && !beyond.has("socials")) {
    card.socials = edit.socials.map(({ platform, handle }) => ({ platform, handle, url: socialUrl(platform, handle) }));
  }
  for (const f of LOOK_FIELDS) {
    if (look[f] === undefined || beyond.has(f)) continue;
    if (f === "stamps") {
      const open = look.stamps.filter((s) => !lookRefused({ stamps: [s] }, progress));
      if (open.length && !lookRefused({ stamps: open }, progress)) card.stamps = open;
    } else if (!lookRefused({ [f]: look[f] }, progress)) card[f] = look[f];
  }
}

/// `{ code hash: band }` for every card above Bronze (R-OSL.3), so the doorman
/// can refuse a perk the card has not reached before it writes anything, and
/// the app can open the ones it has. Bronze cards are left out: absent reads
/// as Bronze. Like `manifest.unlocks` it is keyed by the hash, so it names
/// nobody.
export function ladderByCode(owners = new Map(), cards = []) {
  const step = new Map((cards ?? []).map((c) => [fold(c?.name), c?.band]));
  const out = {};
  for (const [hash, owner] of owners) {
    const band = step.get(owner);
    if (LADDER.indexOf(band) > 0) out[hash] = band;
  }
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => a.localeCompare(b)));
}

/// The codes whose card has a Founder number (R-POZ.14), as `manifest.founder_codes`.
/// A band alone does not say it: somebody who gave after the numbers ran out has
/// one too. The app opens the Founder parts by it before the card is ever saved.
/// Keyed by the hash like `card_ladder`, so it names nobody.
export function founderCodes(owners = new Map(), cards = []) {
  const numbered = new Set((cards ?? []).filter((c) => c?.founder_no).map((c) => fold(c.name)));
  return [...owners].filter(([, owner]) => numbered.has(owner)).map(([hash]) => hash).sort();
}

// --- R-PKT.3: the people who make Polyvox -------------------------------------
//
// A developer has every perk a supporter can earn, and never counts as one: no
// payment, no place on the wall, no Founder number, nothing added to a goal.
// So a developer's card is published apart, as `manifest.developers`, which an
// app or a site that does not know the field simply does not draw.
//
// overrides.json -> `developers` is `[{ "name": "...", "codes": ["<sha256>"] }]`:
// a fallback name, and the hash of the donation code of each install that
// person uses, the same hash `card-owners.json` approves a second install by.
// The owner writes it by hand, so no payment and no request can add anybody.
// `"card": "maker"` beside them gives that person the card made for who makes
// Polyvox (R-POZ.10, `maker` in the catalog). It stands until one of their
// installs saves one.

const CODE_HASH = /^[0-9a-f]{64}$/;

/** overrides.json -> `developers`, checked. A code listed twice counts once,
 *  for whoever has it first; an entry with no name or no code is left out. */
export function readDevelopers(raw = []) {
  const seen = new Set();
  const out = [];
  for (const d of Array.isArray(raw) ? raw : []) {
    const name = String(d?.name ?? "").trim().slice(0, 48);
    const codes = (Array.isArray(d?.codes) ? d.codes : [])
      .map((c) => String(c).trim().toLowerCase())
      .filter((c) => CODE_HASH.test(c) && !seen.has(c));
    if (!name || !codes.length) continue;
    for (const c of codes) seen.add(c);
    out.push(d.card === "maker" ? { name, codes, card: "maker" } : { name, codes });
  }
  return out;
}

/** The cards developers saved from their own installs. A developer who has
 *  saved nothing has the card made for them, or none, and one who cleared the
 *  card has none, so nobody appears here without having asked to. Several
 *  installs share one card: the latest edit is the card. The band is the one the edit picked, the top one when it picked
 *  none. A name already on the wall (`taken`) is not worn twice. */
export function developerCards(developers = [], { edits = {}, reverts = [], taken = [] } = {}) {
  const struck = new Set((reverts ?? []).map((r) => fold(r)));
  const names = new Set((taken ?? []).map((n) => fold(n)));
  const out = [];
  for (const { name, codes, card: gift } of developers ?? []) {
    if (struck.has(fold(name))) continue;
    // Links to other places need the 18+ box, which the owner answered for this one.
    const made = gift === "maker" && !codes.some((c) => edits?.[c]) ? { ...CARD_CATALOG.maker, adult: true } : null;
    const latest = made ?? codes
      .filter((c) => edits?.[c] && !struck.has(c))
      .map((c) => edits[c])
      .sort((a, b) => String(b?.at ?? "").localeCompare(String(a?.at ?? "")))[0];
    if (!latest || !Object.keys(latest).some((k) => k !== "at")) continue;
    const { edit, look } = storedEdit(latest);
    const wanted = edit.name && !names.has(fold(edit.name)) && !struck.has(fold(edit.name)) ? edit.name : name;
    const top = LADDER[LADDER.length - 1];
    const card = { name: wanted, developer: true, band: checkEdit({ band: latest.band }).edit?.band ?? top };
    names.add(fold(wanted));
    // Every item is open to a developer, whatever band the card wears.
    wear(card, { edit, look }, { progress: DOORMAN_PROGRESS, band: top });
    if (made?.link) card.link = made.link;
    out.push(card);
  }
  return out;
}

/// Which trophies each donation code has unlocked.
///
/// A donation always earns `first_light` by itself, which is the point. Beyond
/// that the code inherits whatever its own card wears, so somebody who gave on
/// two rails sees `two_rails` in the app without having to find their card. A
/// coded payment that opened a month unlocks `first_of_month` even when it was
/// anonymous and so has no card to wear it on.
///
/// "Its own card" is a card the code owns (`codeOwns` on `binding`), not any
/// card whose name the payment carried: a payment under somebody else's name
/// unlocks nothing of theirs. A code tied to a card by hand (card-link.mjs) was
/// in no payment and unlocks what that card wears. Every code of one install
/// unlocks the same (installs.mjs).
export function buildUnlocks(records, wall = [], binding = {}) {
  const byName = new Map((wall ?? []).map((s) => [fold(s?.name), s]));
  const out = {};
  const add = (key, more) => {
    const ids = new Set([...(out[key] ?? ["first_light"]), ...more]);
    out[key] = [...ids].sort((a, b) => (BADGE_RANK.get(a) ?? 99) - (BADGE_RANK.get(b) ?? 99));
  };
  for (const r of records ?? []) {
    const code = codeFrom(r);
    if (!code) continue;
    const key = hashCode(code);
    const own = codeOwns(binding, r.name, key) ? byName.get(fold(r.name)) : null;
    add(key, [...(r.first_of_month === true ? ["first_of_month"] : []), ...(own?.badges ?? [])]);
  }
  for (const [key, name] of cardCodes(binding)) {
    if (!out[key] && byName.has(name)) add(key, byName.get(name).badges ?? []);
  }
  for (const group of installs(binding?.now)) {
    const held = [...group].flatMap((key) => out[key] ?? []);
    if (held.length) for (const key of group) add(key, held);
  }
  return out;
}

/// A hand-listed pre-alpha tester who never donated still belongs on the wall.
///
/// The mint roster (R-DON.6) is the approved list and wins on every field it
/// carries; this only fills the gap for somebody the mint cannot see, and it
/// skips anybody who already has a supporter card, where the trophy shows
/// instead.
export function mergeTesters({ testers = [], prealpha = [], onWall = [] } = {}) {
  const out = [...testers];
  const seen = new Set(out.map((t) => fold(t?.name)));
  const walled = new Set(onWall.map((n) => fold(n)));
  for (const raw of prealpha) {
    const name = String(raw ?? "").trim().slice(0, 48);
    const key = fold(name);
    if (!name || seen.has(key) || walled.has(key)) continue;
    seen.add(key);
    // No mint row means no opt-in date to publish. Empty sorts first, which
    // reads as "was here before the record started", and it is.
    out.push({ name, badge: "prealpha", since: "" });
  }
  out.sort(
    (a, b) =>
      String(a.since).localeCompare(String(b.since)) ||
      String(a.name).localeCompare(String(b.name)),
  );
  return out;
}
