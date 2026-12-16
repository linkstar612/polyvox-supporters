// The dollar figure on each Supporters-tab goal bar.
//
// Split out of aggregate.mjs so it can be unit-tested, the way cards.mjs and
// wall.mjs are.
//
// A goal whose `kind` is "monthly" counts only the records stamped with the
// current month, so its bar starts over at 00:00 UTC on the 1st. Any other kind
// counts every record. Stripe, Afdian and Ko-fi stamp `month` in UTC (`monthOf`
// below, afdian.mjs, the doorman). A hand-written ledger entry carries the month
// on its bill, which for cn-record.mjs is China time.

/** "YYYY-MM" in UTC, the month a record carries. */
export const monthOf = (ms) => new Date(ms).toISOString().slice(0, 7);

/** One goal's total in USD, rounded to cents. `records` are already converted
 *  (`usd`) and attributed (`goal`). `manualUsd` is overrides.json's per-goal
 *  nudge and is added on every run, so on a monthly goal it lands in every
 *  month. */
export function goalTotal(goal, records, { manualUsd = {}, nowMs = Date.now() } = {}) {
  const month = goal?.kind === "monthly" ? monthOf(nowMs) : null;
  const earned = (records ?? [])
    .filter((r) => r.goal === goal.id && (month === null || r.month === month))
    .reduce((sum, r) => sum + r.usd, 0);
  const manual = Number(manualUsd?.[goal.id]) || 0;
  return Math.round((earned + manual) * 100) / 100;
}

/** A ledger or Stripe amount in USD. Amounts are recorded in the currency
 *  actually charged, and `fx.rates[CUR]` (the manifest's USD-base snapshot)
 *  is USD to CUR, so the inverse converts back.
 *
 *  A currency the table does not list counts as 0 and is added to `unknown`
 *  for the run log, until its rate is added to manifest.json -> fx.rates.
 *  It used to count at par, which reads 26,000 VND as $26,000 on the goal bar
 *  and the payer's band. */
export function toUsd(amount, currency, fx, unknown = null) {
  const code = String(currency || "USD").toUpperCase();
  if (code === "USD") return amount;
  const rate = fx?.rates?.[code];
  if (typeof rate === "number" && rate > 0) return amount / rate;
  unknown?.add(code);
  return 0;
}
