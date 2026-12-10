// R-OSL.3 (D1001): the supporter ladder that gates a card's perks.
//
// Pure and dependency-free: the doorman Worker bundles it to refuse an edit
// that asks for more than the card's step, and the aggregator uses it to work
// out each card's step and to drop such an edit again.
//
// The steps follow the app repo's launch plan § 2.2 (the owner's prices, these
// are defaults): Friend is any named card, Supporter is $5 a month or $25 in
// total, Patron is $10 a month or $100 in total. "A month" means one month's
// recurring payments, so a subscription counts from its first month; a total
// counts every rail, like the wall's `band`. The figures are overrides.json ->
// `ladder`, one value for the owner to move, like `bands`.
//
// What each step unlocks lives in card-edit.mjs (`PERK_TIERS`): socials from
// Supporter, the animated frame and the custom accent from Patron.

export const LADDER = [
  { id: "friend", monthly_usd: 0, total_usd: 0 },
  { id: "supporter", monthly_usd: 5, total_usd: 25 },
  { id: "patron", monthly_usd: 10, total_usd: 100 },
];

const RANK = new Map(LADDER.map((s, i) => [s.id, i]));

/** The steps in force: `config` is overrides.json -> `ladder`, e.g.
 *  `{ "supporter": { "monthly_usd": 6 } }`. A figure left out keeps its
 *  default; a non-number is ignored. Friend is always free. */
export function resolveLadder(config = {}) {
  return LADDER.map((step) => {
    if (step.id === "friend") return { ...step };
    const over = config?.[step.id] ?? {};
    const num = (k) => (Number.isFinite(Number(over[k])) && Number(over[k]) >= 0 ? Number(over[k]) : step[k]);
    return { id: step.id, monthly_usd: num("monthly_usd"), total_usd: num("total_usd") };
  });
}

const cents = (usd) => Math.round((Number(usd) || 0) * 100);

/** The highest step a card reaches. `totalUsd` is everything given, on every
 *  rail; `monthlyUsd` is the largest month of recurring payments. */
export function ladderFor({ totalUsd = 0, monthlyUsd = 0 } = {}, steps = LADDER) {
  let id = steps[0].id;
  for (const step of steps) {
    const byMonth = step.monthly_usd > 0 && cents(monthlyUsd) >= cents(step.monthly_usd);
    const byTotal = step.total_usd > 0 && cents(totalUsd) >= cents(step.total_usd);
    if (step.id === "friend" || byMonth || byTotal) id = step.id;
  }
  return id;
}

/** Whether `ladder` is at or above `need`. An unknown step reaches nothing
 *  above Friend, which is the safe way for a bad value to fail. */
export function ladderReaches(ladder, need) {
  const have = RANK.get(ladder) ?? 0;
  const want = RANK.get(need) ?? Infinity;
  return have >= want;
}
