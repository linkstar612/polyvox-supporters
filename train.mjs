// R-OSL.4 (D1002): the goal train, Polyvox's take on VRChat's Hype Train.
//
// A seven-day public bar of support. Each milestone names what it pays for
// (`title`) and what everyone gets from it, free (`gets`). Gift trains light
// when three gifts land inside an hour.
//
// The rules D1002 sets, and where this file keeps them:
// - It counts money that really arrived: the same records the goal bars
//   count, placed by `at`, the time the money moved. A record with no `at`
//   cannot be placed in the window and is left out (and counted in the log).
// - Nothing is random: the bar, the milestones and the gift trains are plain
//   sums and counts of those records.
// - Nothing grants progress: no field here is XP, points, a draw or a tier,
//   and `test/train.test.mjs` fails if one appears.
// - Every milestone's reward is for everyone: a milestone without `gets` is
//   refused, and `gets` is published as written.
//
// Configured by the owner in overrides.json -> `train`:
//   { "id": "launch-2026-12", "starts_at": "2026-12-19T12:00:00Z", "days": 7,
//     "milestones": [ { "id": "festival", "usd": 150,
//                       "title": "Winter festival theme",
//                       "gets": "The festival theme for everyone" } ] }
// No `train` key means no train, and the manifest carries `train: null`.

/// How many gifts inside GIFT_WINDOW_MS light a gift train.
export const GIFTS_TO_LIGHT = 3;
export const GIFT_WINDOW_MS = 60 * 60 * 1000;
/// The train's default length and the most milestones one train may name.
export const TRAIN_DAYS = 7;
export const MAX_MILESTONES = 8;
const TEXT_MAX = 80;

const DAY_MS = 24 * 60 * 60 * 1000;
const cents = (usd) => Math.round((Number(usd) || 0) * 100);
const fold = (s) => String(s ?? "").trim().toLowerCase();

const text = (v) => (typeof v === "string" && v.trim() && [...v.trim()].length <= TEXT_MAX ? v.trim() : null);

/** The owner's train config, checked. Returns `{ train }` or `{ error }`. */
export function checkTrainConfig(config) {
  if (!config || typeof config !== "object") return { error: "no train" };
  const id = text(config.id);
  if (!id) return { error: "train.id is missing" };
  const start = Date.parse(config.starts_at ?? "");
  if (Number.isNaN(start)) return { error: "train.starts_at is not a time" };
  const days = config.days === undefined ? TRAIN_DAYS : Number(config.days);
  if (!Number.isInteger(days) || days < 1 || days > 14) return { error: "train.days must be 1 to 14" };
  const raw = Array.isArray(config.milestones) ? config.milestones : [];
  if (!raw.length || raw.length > MAX_MILESTONES) return { error: `train.milestones must hold 1 to ${MAX_MILESTONES}` };
  const milestones = [];
  let last = 0;
  for (const m of raw) {
    const mid = text(m?.id);
    const title = text(m?.title);
    const gets = text(m?.gets);
    const usd = Number(m?.usd);
    if (!mid || !title) return { error: "a milestone needs an id and a title" };
    if (!gets) return { error: `milestone ${mid} names nothing everyone gets` };
    if (!Number.isFinite(usd) || cents(usd) <= cents(last)) {
      return { error: `milestone ${mid} must cost more than the one before it` };
    }
    last = usd;
    milestones.push({ id: mid, usd: cents(usd) / 100, title, gets });
  }
  return { train: { id, start, end: start + days * DAY_MS, days, milestones } };
}

/** Every gift train lit inside the window: a train lights when the third
 *  gift lands within an hour of the first, and the next one needs three new
 *  gifts. `gifts` are record times in ms. */
export function giftTrains(gifts) {
  const sorted = [...gifts].sort((a, b) => a - b);
  const lit = [];
  let from = 0;
  for (let i = 0; i < sorted.length; i += 1) {
    while (sorted[i] - sorted[from] > GIFT_WINDOW_MS) from += 1;
    if (i - from + 1 >= GIFTS_TO_LIGHT) {
      lit.push({ lit_at: new Date(sorted[i]).toISOString(), gifts: GIFTS_TO_LIGHT });
      from = i + 1;
    }
  }
  return lit;
}

/** The train as the manifest publishes it, or null with no (valid) config.
 *  `records` are the aggregator's: `usd`, `at`, `name`, and `gift` for a
 *  gifted Plus month or pass. */
export function buildTrain(records, config, { nowMs = Date.now(), log = console } = {}) {
  if (config === null || config === undefined) return null;
  const checked = checkTrainConfig(config);
  if (checked.error) {
    log.error?.(`Train not published: ${checked.error}`);
    return null;
  }
  const { train } = checked;
  let unplaced = 0;
  const inside = [];
  for (const r of records ?? []) {
    const at = Date.parse(r?.at ?? "");
    if (Number.isNaN(at)) {
      unplaced += 1;
      continue;
    }
    if (at >= train.start && at < train.end) inside.push({ ...r, atMs: at });
  }
  if (unplaced) log.log?.(`Train: ${unplaced} record(s) with no time left out of the window`);
  inside.sort((a, b) => a.atMs - b.atMs);

  const total = inside.reduce((sum, r) => sum + cents(r.usd), 0);
  let floor = 0;
  const milestones = train.milestones.map((m) => {
    const need = cents(m.usd);
    const reached = total >= need;
    // Progress toward this milestone from the one before it, so the bar the
    // app draws for "Cantonese model, 62% funded" fills one stretch at a time.
    const span = need - floor;
    const percent = reached ? 100 : Math.max(0, Math.min(99, Math.floor(((total - floor) * 100) / span)));
    floor = need;
    return { id: m.id, usd: m.usd, title: m.title, gets: m.gets, reached, percent };
  });

  // Names only, in the order they arrived, each once; an anonymous record is
  // counted and never named, like on the wall. No amounts.
  const seen = new Set();
  const riders = [];
  for (const r of inside) {
    const key = fold(r.name);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    riders.push(String(r.name).trim());
  }

  const status = nowMs < train.start ? "upcoming" : nowMs < train.end ? "running" : "ended";
  return {
    id: train.id,
    starts_at: new Date(train.start).toISOString(),
    ends_at: new Date(train.end).toISOString(),
    days: train.days,
    status,
    total_usd: total / 100,
    milestones,
    riders,
    gift_trains: giftTrains(inside.filter((r) => r.gift === true).map((r) => r.atMs)),
  };
}
