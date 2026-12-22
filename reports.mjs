// R-OSL.3 (D1001): a reported card hides until the owner looks.
//
// Shared by the doorman (worker/report-route.js, which records a report) and
// the aggregator (which hides the card). Pure: no I/O, no Node-only imports.
//
// What a report stores: the card it names (case-folded, the same fold the
// wall uses), the reasons and their counts, and when. Nothing about who sent
// it: no address, no license, no code.
//
// The rule, in `hiddenCards`:
// - a card reported after the owner last reviewed it is hidden;
// - once the owner reviews it (overrides.json -> `report_reviews`, the card's
//   name and the time), it shows again, and a LATER report hides it again only
//   if the supporter changed the card after that review. So a card the owner
//   has looked at cannot be knocked off the wall by reporting it over and over,
//   and a card that changes after review is held to a fresh look.

/// Why someone reports a card. Ids are permanent; the app words them.
export const REPORT_REASONS = ["adult", "scam", "hate", "impersonation", "other"];

/// The doorman writes one card's entry at most this often; reports inside
/// the window are acknowledged and not written, so a flood costs one commit.
export const REPORT_WRITE_INTERVAL_S = 600;

export const fold = (s) => String(s ?? "").trim().toLowerCase();

/** `{ reason }` or `{ error }` for a report body. The card is named by `name`,
 *  exactly as the wall shows it. */
export function checkReport(body = {}) {
  const name = body?.name;
  if (typeof name !== "string" || !name.trim() || [...name].length > 64) return { error: "invalid_field", field: "name" };
  const reason = body?.reason;
  if (typeof reason !== "string" || !REPORT_REASONS.includes(reason)) return { error: "invalid_field", field: "reason" };
  return { name: name.trim(), reason };
}

/** reports.json -> `reports` with one more report folded in. Returns
 *  `{ reports, write }`: `write` is false when this card's entry was written
 *  less than REPORT_WRITE_INTERVAL_S ago, and then nothing should be saved. */
export function addReport(reports = {}, { name, reason, now }) {
  const key = fold(name);
  const prior = reports?.[key];
  const last = Date.parse(prior?.last_at ?? "");
  if (!Number.isNaN(last) && now - last < REPORT_WRITE_INTERVAL_S * 1000) {
    return { reports, write: false };
  }
  const at = new Date(now).toISOString();
  const reasons = { ...(prior?.reasons ?? {}) };
  reasons[reason] = (reasons[reason] ?? 0) + 1;
  return {
    reports: { ...reports, [key]: { last_at: at, count: (prior?.count ?? 0) + 1, reasons } },
    write: true,
  };
}

/** The folded names of the cards to hide. `reports` is reports.json ->
 *  `reports`; `reviews` is overrides.json -> `report_reviews` ({ name: ISO
 *  time }, folded on read); `editedAt` maps a folded card name to when its own
 *  edit last changed (card-edits.json `at`). */
export function hiddenCards({ reports = {}, reviews = {}, editedAt = new Map() } = {}) {
  const reviewed = new Map(Object.entries(reviews ?? {}).map(([n, at]) => [fold(n), Date.parse(at)]));
  const hidden = new Set();
  for (const [key, entry] of Object.entries(reports ?? {})) {
    const reportAt = Date.parse(entry?.last_at ?? "");
    if (Number.isNaN(reportAt)) continue;
    const review = reviewed.get(key);
    if (review === undefined || Number.isNaN(review)) {
      hidden.add(key);
      continue;
    }
    if (reportAt <= review) continue;
    const edit = editedAt.get(key);
    if (edit !== undefined && edit > review) hidden.add(key);
  }
  return hidden;
}

/** The wall with reported cards taken off. `before` is the wall as the
 *  payments built it and `after` the same cards with their own edits applied
 *  (`applyCardEdits` keeps the order), so a report or a review may name a card
 *  by either name. `editAt` maps the card's ledger name, folded, to its edit's
 *  time in ms. Returns `{ wall, hidden }`, `hidden` being how many were taken
 *  off; the input is not mutated. */
export function withoutReported(before = [], after = [], { reports = {}, reviews = {}, editAt = new Map() } = {}) {
  const alias = new Map();
  after.forEach((card, i) => {
    const own = fold(before[i]?.name ?? card?.name);
    alias.set(fold(card?.name), own);
    alias.set(own, own);
  });
  const toOwn = (obj) => {
    const out = {};
    for (const [n, v] of Object.entries(obj ?? {})) {
      const own = alias.get(fold(n));
      if (!own) continue;
      // Two entries for one card (one per name): keep the later time.
      const t = (x) => Date.parse(typeof x === "string" ? x : x?.last_at ?? "");
      if (!(own in out) || t(v) > t(out[own])) out[own] = v;
    }
    return out;
  };
  const hidden = hiddenCards({ reports: toOwn(reports), reviews: toOwn(reviews), editedAt: editAt });
  const wall = after.filter((_, i) => !hidden.has(fold(before[i]?.name ?? after[i]?.name)));
  return { wall, hidden: after.length - wall.length };
}
