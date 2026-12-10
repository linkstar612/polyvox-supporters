// R-OSL.3 (D1001), merged into the band ladder (supporters-wall plan, owner
// 2026-12-10 "Go with the wall plan"): the step that gates a card's perks IS
// the card's band. There is one ladder, Bronze to Diamond, and every payment
// on every rail counts toward it (cards.mjs `bandFor`, overrides.json ->
// `bands`, bands-earned.json so a band never drops). The old Friend /
// Supporter / Patron steps are gone, so "Supporter" means only the
// membership sold in the store.
//
// Pure and dependency-free: the doorman Worker bundles it to refuse an edit
// that asks for more than the card's band, and the aggregator uses it to drop
// such an edit again.
//
// What each band unlocks lives in card-edit.mjs (`PERK_TIERS`).

/// The bands lowest first. Must match cards.mjs `BANDS` (test/socials.test.mjs
/// holds them to one list); kept here as plain ids so the Worker bundle does
/// not pull in cards.mjs.
export const LADDER = ["bronze", "silver", "gold", "platinum", "diamond"];

const RANK = new Map(LADDER.map((id, i) => [id, i]));

/** Whether a card on band `ladder` reaches a perk that needs band `need`. An
 *  unknown band reaches nothing above Bronze, which is the safe way for a bad
 *  value to fail. */
export function ladderReaches(ladder, need) {
  const have = RANK.get(ladder) ?? 0;
  const want = RANK.get(need) ?? Infinity;
  return have >= want;
}
