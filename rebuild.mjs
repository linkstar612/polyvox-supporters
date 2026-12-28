// Rebuild manifest.json's goal totals and supporter wall from every rail.
//
// Runs in two places. The doorman runs it the moment somebody pays or saves a
// card (worker/rebuild-now.js), and GitHub Actions runs it through aggregate.mjs
// on a cron, on manual dispatch and again after each payment
// (.github/workflows/aggregate.yml). Needs one secret: STRIPE_RESTRICTED_KEY, a
// READ-ONLY restricted key (Checkout Sessions: read, Invoices: read). Never
// commit it. Charges: read and Disputes: read are optional and let a run leave
// out refunded or disputed payments (stripe.mjs stripeReversals).
//
// Four sources, two outputs:
//
//   Stripe API      · polled through stripe.mjs, attributed to a goal by
//                     payment-link id. A subscription renewal is an
//                     invoice, attributed through its signup session.
//   Afdian API      · the CN rail, polled through afdian.mjs. Orders move the
//                     goal, sponsors name the wall (AFDIAN_USER_ID +
//                     AFDIAN_TOKEN). WeChat and Alipay personal codes are NOT
//                     this rail and cannot be polled by anything: that money
//                     reaches a goal only as a hand ledger.json entry.
//   ledger.json     · the push-only rails (Ko-fi via the Worker; Patreon,
//                     pixiv, BOOTH, WeChat and Alipay by hand). One record per
//                     payment.
//   overrides.json  · a manual per-goal USD nudge, the CNY rate, the wall
//                     strike list, the pre-alpha roster and name aliases.
//
// The second output is `manifest.testers` (R-DON.6): the opt-in pre-alpha
// tester roster, read from the license mint with MINT_ADMIN_TOKEN. Nobody is on
// it who did not ask to be AND was not then approved by the owner; everyone
// else waits in `wall-pending.json`.
//
// Node 20+ (global fetch, no npm install). Nothing secret and nothing
// identifying is ever written to manifest.json: aggregate USD per goal, and
// display names their owners opted into showing.

import { afdianOrders, afdianSponsors, orderRecords, sponsorRecords } from "./afdian.mjs";
import { donateHealthy, publishCustomAmount } from "./custom-amount.mjs";
import {
  ACHIEVEMENTS,
  applyAliases,
  buildUnlocks,
  buildWall,
  codeFrom,
  fold,
  hashCode,
  linkByCode,
  markFirstOfMonth,
  mergeTesters,
  resolveBands,
  updateEarned,
  applyCardEdits,
  cardCodes,
  developerCards,
  founderCodes,
  ladderByCode,
  passCards,
  readDevelopers,
} from "./cards.mjs";
import { CARD_PRESETS } from "./card-edit.mjs";
import { bindCardOwners } from "./card-owners.mjs";
import { askMint, editsByInstall, readNow, withInstall } from "./installs.mjs";
import { withoutReported } from "./reports.mjs";
import { nameLater, unnamedInstalls } from "./unnamed.mjs";
import { applyFounderNumbers, assignFounders, founderBlock, founderKey, founderPlusKeys, heldNumbers } from "./founders.mjs";

const FOUNDERS_ASSIGNED_COMMENT =
  "Every Founder number ever given (R-OXB.3), append-only. aggregate.mjs reads it, adds the next numbers for new Founders and writes it back; a run never renumbers or removes anybody. `key` is the case-folded wall name, or anon:<digest> for a Founder pack bought with no name, until its buyer types one on their card. `kind` is gift (gave before launch), founder or founder_plus. Editing an entry by hand is how the owner corrects one (a refund, a merge).";

const CARD_OWNERS_COMMENT =
  "Which donation code owns each supporter card (security audit 2026-12-15). `owners` maps the case-folded card name to the SHA-256 of the first donation code ever paid under that name; aggregate.mjs adds new names in payment order and never changes one already here. Only an owning code edits the card (manifest.card_codes) and unlocks its trophies; another code paying under the name still adds to the card's total. `approved` is edited by hand only: add a name with a list of code hashes to let a supporter's second install own the card too (card-link.mjs does it). `now` is written by every run (installs.mjs): for each known code, the code that install has since its license was renewed, and the hash of its own key.";

const BANDS_EARNED_COMMENT =
  "The highest band each supporter has reached, keyed by the case-folded card name, at the thresholds in force when they reached it (R-OJJ.10). aggregate.mjs reads it, shows the higher of this and today's band, and writes it back; an entry is never removed by a run, so a later rise in overrides.json -> bands never lowers anybody already on a band. Editing an entry by hand is how the owner corrects one (a refund, a merge).";
import { goalTotal, toUsd } from "./goals.mjs";
import { stripeRenewals, stripeReversals, stripeSessions } from "./stripe.mjs";
import { partitionTesters } from "./wall.mjs";

/// The license mint that holds the tester wall. Its hostname is compiled into
/// every shipped build (`TRUSTED_INGEST_HOSTS`), so naming it here is not a
/// disclosure; the admin token that reads it is the secret.
const MINT_BASE_URL = "https://polyvox-license-mint.terry61295.workers.dev";

// Map each Stripe Payment Link id to the goal it funds. The id is the `plink_…`
// on the object, NOT the `buy.stripe.com/…` slug in the browser bar, and not
// the `pl_…` this file used to claim. Find them at Dashboard → Payment Links
// (the id is on the link's own page) or `GET /v1/payment_links`. Any link NOT
// listed here (the quick-donate tiers, the custom-amount link) funds
// DEFAULT_GOAL.
const LINK_TO_GOAL = {
  // "plink_...dev200":        "dev_costs",
  // "plink_...dev200Monthly": "dev_costs",
  // "plink_...expedited400":  "expedited",
  // "plink_...living500":     "living",
  // "plink_...livingMonthly": "living",
};
const DEFAULT_GOAL = "living";
const FOUNDER_GOALS = new Set(["founder", "founder_plus"]);

// Cumulative USD at which a supporter is shown as a patron. Recurring support
// promotes regardless of total: a standing commitment is the thing being
// recognised, not its size. Tiers carry NO amount to the UI either way; this
// only picks which of the three chips a card wears (§1.3).
const PATRON_USD = 25;

/** One rebuild. `readText(path)` answers a file of this repo as text and throws
 *  when there is none, `writeText(path, text)` keeps one, `env` holds the
 *  secrets, and `donateOn(links)` says whether the custom-amount minter works.
 *  What it writes depends on nothing else, so both places agree. */
export async function rebuild({ readText, writeText, env, donateOn = () => donateHealthy() }) {
  const read = async (path, fallback) => {
    try {
      return JSON.parse(await readText(path));
    } catch {
      return fallback;
    }
  };

  const manifest = JSON.parse(await readText("manifest.json"));
  const overrides = await read("overrides.json", { manual_usd: {} });
  const ledger = await read("ledger.json", { entries: [] });

  // One FX table, not two. `overrides.fx.cny_per_usd` is patched over the
  // manifest's own snapshot rather than becoming a second conversion path: the CN
  // rail bills in yuan, the manifest snapshot is only refreshed when someone
  // remembers to, and two converters would eventually disagree about the same
  // donation.
  const fx = { ...(manifest.fx ?? {}), rates: { ...(manifest.fx?.rates ?? {}) } };
  const cnyPerUsd = Number(overrides.fx?.cny_per_usd);
  if (Number.isFinite(cnyPerUsd) && cnyPerUsd > 0) fx.rates.CNY = cnyPerUsd;

  // One read key per Stripe account, comma-separated in the one secret: the old
  // "Polyvox VRC" account first, then HGM LLC's (2026-12-16), so a sale on either
  // account is counted and numbered. A sale lives on exactly one account, so the
  // lists never overlap. Adding an account is an edit of the secret's value,
  // not of the workflow.
  const keys = (env.STRIPE_RESTRICTED_KEY ?? "")
    .split(",")
    .map((k) => k.trim())
    .filter(Boolean);
  const key = keys[0] ?? "";
  if (!key) {
    console.warn(
      "STRIPE_RESTRICTED_KEY not set. Stripe totals skipped; ledger + overrides still applied.",
    );
  }

  // --- Afdian (爱发电), the CN rail ---------------------------------------------

  const afdianUserId = env.AFDIAN_USER_ID;
  const afdianToken = env.AFDIAN_TOKEN;
  // Which goal CN money funds. The owner names it in overrides.json; the fallback
  // is the first goal rather than DEFAULT_GOAL so a renamed or reordered goal list
  // cannot silently drop the rail into a goal that no longer exists.
  const afdianGoal = overrides.afdian_goal ?? manifest.goals?.[0]?.id ?? DEFAULT_GOAL;
  let afdianEntries = [];
  let afdianWall = [];
  if (!afdianUserId || !afdianToken) {
    console.warn(
      "AFDIAN_USER_ID / AFDIAN_TOKEN not set. Afdian orders and sponsors skipped; every other rail still applied.",
    );
  } else {
    const creds = { userId: afdianUserId, token: afdianToken };
    // An Afdian order recorded by hand before this rail existed carries the same
    // `afdian:<out_trade_no>` id, which is what stops it being counted twice.
    const skipIds = new Set(ledger.entries.map((e) => e.id).filter(Boolean));
    afdianEntries = orderRecords(await afdianOrders(creds), { goal: afdianGoal, skipIds });
    // Sponsors carry a display name and no money. They are handed to the wall and
    // to nothing else: the same yuan is already in `afdianEntries`, and
    // `all_sum_amount` is a lifetime total that would be re-added on every run.
    afdianWall = sponsorRecords(await afdianSponsors(creds));
  }

  // Anything hand-recorded from Stripe carries the PaymentIntent it came from,
  // so the poller can recognize it. The two rails cannot dedupe on `id`, since the
  // ledger knows a `pi_…` and the poller sees a `cs_…`. That is what this is for.
  const skipPi = new Set(
    ledger.entries.map((e) => e.stripe_pi).filter(Boolean),
  );

  // Renewals of a "Fund monthly" subscription are invoices, attributed to the
  // goal and the donor of the Checkout Session that started the subscription.
  // A payment refunded in full or disputed is left out (stripe.mjs), and listed
  // so a Founder number it earned can be corrected by hand below.
  let stripeRecords = [];
  let stripeReversed = [];
  // The accounts side by side: somebody who just paid waits for this.
  const accounts = await Promise.all(keys.map(async (accountKey) => {
    const { reversed, warnings } = await stripeReversals(accountKey);
    const sessions = await stripeSessions(accountKey, {
      skipPi,
      reversed,
      linkToGoal: LINK_TO_GOAL,
      defaultGoal: DEFAULT_GOAL,
    });
    const renewals = await stripeRenewals(accountKey, sessions.bySubscription, { skipPi, reversed, sold: sessions.sold });
    return { warnings, sessions, renewals };
  }));
  for (const [n, { warnings, sessions, renewals }] of accounts.entries()) {
    for (const w of warnings) console.warn(`Stripe account ${n + 1}: ${w}.`);
    const { entries } = sessions;
    stripeReversed.push(...sessions.reversed);
    stripeRecords.push(...entries, ...renewals.entries);
    console.log(
      `Stripe account ${n + 1} of ${keys.length}: ${entries.length} session(s), ${renewals.entries.length} renewal(s)` +
        (renewals.skipped
          ? `; ${renewals.skipped} renewal(s) skipped, their subscription has no known Checkout Session`
          : "") +
        (sessions.reversed.length ? `; ${sessions.reversed.length} refunded or disputed session(s) left out` : "") +
        (sessions.sales ? `; ${sessions.sales} store sale(s) left out, a purchase is not a gift` : ""),
    );
  }

  // A currency the FX table lacks counts as 0 and is named below (goals.mjs).
  const unknownCurrencies = new Set();
  // Both rails now speak amount+currency; the USD conversion happens once, here.
  // The first-of-the-month trophy is marked on the records themselves, after the
  // aliases, so it rides into the wall and the unlocks with everything else.
  const { records: paid, untimed } = markFirstOfMonth(
    // A blank-name payment carrying a donation code that already names a card
    // joins that card (cards.mjs). After the aliases, so the merged name carries.
    linkByCode(
      applyAliases(
        [
          ...stripeRecords,
          ...ledger.entries,
          ...afdianEntries,
        ].map((e) => ({
          ...e,
          usd: toUsd(Number(e.amount ?? 0), e.currency, fx, unknownCurrencies),
          // A Founder pack recorded by hand, or a Founder+ sold by the payment
          // server (stripe.mjs), carries goal founder or founder_plus, which is
          // a marker, not a manifest goal: kept as
          // `founder_goal` for founders.mjs, while the money counts toward
          // DEFAULT_GOAL like a Stripe pack sale does, instead of vanishing.
          ...(FOUNDER_GOALS.has(e.goal)
            ? { goal: DEFAULT_GOAL, founder_goal: e.goal }
            : { goal: e.goal ?? DEFAULT_GOAL }),
        })),
        // overrides.json -> aliases: a name a live rail delivered, folded onto the
        // card it belongs to. Applied at the source so the wall and the unlocks
        // agree on who a coded donation was from.
        overrides.aliases ?? {},
      ),
    ),
  );
  // An Afdian order is anonymous by design (afdian.mjs) and its sponsor row
  // carries the name, so an order that opened a month hands the trophy to that
  // row. Anybody else anonymous leaves their month unclaimed.
  const afdianFirsts = new Set(
    paid
      .filter((r) => r.first_of_month && r.platform === "afdian" && r.afdian_user_id)
      .map((r) => `afdian-sponsor:${r.afdian_user_id}`),
  );
  afdianWall = afdianWall.map((s) => (afdianFirsts.has(s.id) ? { ...s, first_of_month: true } : s));
  if (unknownCurrencies.size) {
    console.warn(
      `No FX rate for ${[...unknownCurrencies].sort().join(", ")}: those payments count as $0 until manifest.json -> fx.rates lists them.`,
    );
  }

  // Who owns each card: the first donation code paid under its name, kept in
  // card-owners.json (card-owners.mjs). The name on a payment is free text, so
  // only the binding decides who edits a card, whose trophies a code unlocks and
  // whose Founder number a payment can take.
  const cardOwnersFile = await read("card-owners.json", { owners: {}, approved: {} });
  const cardEdits = await read("card-edits.json", { edits: {} });
  const listedDevelopers = readDevelopers(overrides.developers);
  // Before anything is keyed on a name: a payment without one gets the name of
  // the card its install has, or the one it typed there since (unnamed.mjs).
  const known = {
    binding: { ...cardOwnersFile, now: readNow(cardOwnersFile.now) },
    edits: cardEdits.edits,
    taken: [...(manifest.testers ?? []), ...listedDevelopers].map((c) => c?.name),
    reverts: overrides.card_edit_reverts,
  };
  const records = nameLater(paid, known);
  // A run without Stripe binds nobody new: it may not see who paid first.
  const cardOwners = bindCardOwners(records, cardOwnersFile, { append: Boolean(key) });

  // R-PQB.3: an app's license is renewed every week and its code with it, so the
  // mint is asked which code every install we know has now (installs.mjs). The
  // last good answers stay when it cannot be reached.
  const cardToken = env.MINT_CARD_TOKEN;
  const mintBase = (env.MINT_BASE_URL ?? MINT_BASE_URL).replace(/[/]+$/, "");
  cardOwners.now = readNow(cardOwnersFile.now);
  if (!cardToken) {
    console.warn("MINT_CARD_TOKEN not set. A supporter whose license was renewed since the last run is not followed.");
  } else {
    const codes = [
      ...Object.values(cardOwners.owners),
      ...Object.values(cardOwners.approved).flat(),
      ...listedDevelopers.flatMap((d) => d.codes),
      ...Object.keys(cardEdits.edits ?? {}),
      ...records.map(codeFrom).filter(Boolean).map(hashCode),
    ];
    try {
      cardOwners.now = await askMint(codes, { base: mintBase, token: cardToken, previous: cardOwners.now });
      console.log(`Installs: ${Object.keys(cardOwners.now).length} of ${new Set(codes).size} known codes placed`);
    } catch (e) {
      console.error(`Renewed codes not read (${e.message}); the last ones stay.`);
    }
  }
  await writeText(
    "card-owners.json",
    `${JSON.stringify(
      {
        _comment: CARD_OWNERS_COMMENT,
        owners: cardOwners.owners,
        approved: cardOwners.approved,
        now: cardOwners.now,
      },
      null,
      2,
    )}\n`,
  );
  console.log(`Card owners: ${Object.keys(cardOwners.owners).length} bound, ${cardOwners.added.length} new this run`);
  console.log(
    `First of the month: ${records.filter((r) => r.first_of_month).length} payment(s) earned it` +
      (untimed.length ? `; scored on the 1st only (a payment has no time): ${untimed.join(", ")}` : ""),
  );

  // A monthly goal counts this UTC month only (goals.mjs). `records` itself stays
  // whole: the wall's month history and levels read every month.
  for (const goal of manifest.goals) {
    goal.current_usd = goalTotal(goal, records, { manualUsd: overrides.manual_usd });
  }

  // --- R-DON.6: the opt-in pre-alpha tester roster ------------------------------
  //
  // Read from the mint rather than derived here, because the mint is the only
  // thing that can check an Ed25519 signature against the shipped keys, and an
  // opt-in anyone could forge is not a verification.
  //
  // Never fatal. A missing token or an unreachable Worker leaves `manifest.testers`
  // exactly as the last good run wrote it: this same script publishes the donation
  // totals, and failing the run over a badge would cost a donation its record.
  // Read before the wall is built, because the era the mint proved is what earns
  // the pre-alpha trophy on a supporter card.
  let mintTesters = Array.isArray(manifest.testers) ? manifest.testers : [];
  const mintToken = env.MINT_ADMIN_TOKEN;
  if (!mintToken) {
    console.warn("MINT_ADMIN_TOKEN not set. Tester wall skipped; manifest.testers left unchanged.");
  } else {
    try {
      const res = await fetch(`${mintBase}/wall`, {
        headers: { authorization: `Bearer ${mintToken}` },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const { testers } = await res.json();
      const { published, pending } = partitionTesters({
        testers: Array.isArray(testers) ? testers : [],
        approved: overrides.wall_approved ?? [],
        excluded: overrides.wall_exclude ?? [],
      });
      mintTesters = published;

      // Written whether or not anything is waiting, because an empty file is the
      // only way "nobody is pending" can be told apart from "the pull failed and
      // this file is stale".
      await writeText(
        "wall-pending.json",
        `${JSON.stringify(
          {
            _comment: "Opted-in testers waiting for the owner. Rebuilt by aggregate.mjs on every run; editing it does nothing. This file is PUBLIC, like everything here, so an opt-in is visible before it is approved. To publish someone, copy their `key` into overrides.json -> wall_approved. To turn someone down, add their key to overrides.json -> wall_exclude, which drops them from this file on the next run.",
            updated_at: new Date().toISOString(),
            pending,
          },
          null,
          2,
        )}\n`,
      );
      for (const p of pending) {
        console.log(`PENDING ${p.key}  ${p.badge.padEnd(8)} since ${p.since}  ${p.name}`);
      }
      console.log(
        `Tester wall: ${published.length} published, ${pending.length} awaiting approval` +
          (pending.length
            ? " (copy a key above into overrides.json -> wall_approved to publish it)"
            : ""),
      );
    } catch (e) {
      console.error(`Tester wall not refreshed (${e.message}); manifest.testers left unchanged.`);
    }
  }

  // --- R-OCS.10: the wall, its levels and its trophies --------------------------
  //
  // The trophy catalog ships in the manifest so the app renders a new one without
  // a release. Hand-kept `badges.prealpha` names the testers who were here before
  // the mint could prove it; `card_styles` is the fallback for a card style
  // picked before the mint carried one.
  const prealpha = new Set((overrides.badges?.prealpha ?? []).map((n) => fold(n)));
  const eras = new Map(mintTesters.map((t) => [fold(t?.name), String(t?.badge ?? "")]));

  // R-OJJ.10: the band steps are one owner-edited value (overrides.json ->
  // `bands`), and the band each supporter already reached lives in
  // bands-earned.json, so raising a step never lowers anybody already on it.
  const bands = resolveBands(overrides.bands ?? {});
  const earnedFile = await read("bands-earned.json", { earned: {} });

  manifest.achievements = ACHIEVEMENTS;
  manifest.bands = bands;
  // The wall's input, kept so the Founder numbers below group people exactly as
  // the cards do.
  const wallRecords = [...records, ...applyAliases(afdianWall, overrides.aliases ?? {})];
  manifest.supporters = buildWall(
    wallRecords,
    {
    patronUsd: PATRON_USD,
    prealpha,
    eras,
    cardStyles: overrides.card_styles ?? {},
    bands,
    earned: earnedFile.earned ?? {},
  });
  const earnedNext = updateEarned(
    earnedFile.earned ?? {},
    manifest.supporters,
    new Date().toISOString().slice(0, 7),
  );
  // The dry-run line for a threshold change: every card the earned record holds
  // above what today's steps alone would give it. Empty while the steps are the
  // ones every band was earned under.
  const held = manifest.supporters.filter(
    (s) => s.band !== (buildWall(records.filter((r) => fold(r.name) === fold(s.name)), { bands })[0]?.band ?? bands[0].id),
  );
  console.log(
    `Bands: ${bands.map((b) => `${b.id}>=${b.min_usd}`).join(" ")}; held by an earned band: ` +
      (held.map((s) => `${s.name}=${s.band}`).join(", ") || "none"),
  );
  await writeText(
    "bands-earned.json",
    `${JSON.stringify(
      {
        _comment: BANDS_EARNED_COMMENT,
        earned: earnedNext,
      },
      null,
      2,
    )}\n`,
  );

  // A donation that carried the app's code unlocks its trophies for that
  // install. Only the hash of the code is published: the file names nobody, and
  // the app recognizes its own row by hashing the code it already holds.
  manifest.unlocks = buildUnlocks(records, manifest.supporters, cardOwners);

  // A hand-listed tester with no donation has no supporter card to wear the
  // trophy on, so they get a tester row instead. Written only when there is
  // something to write, so a mint outage still leaves the last good roster alone.
  const testers = mergeTesters({
    testers: mintTesters,
    prealpha: overrides.badges?.prealpha ?? [],
    onWall: manifest.supporters.map((s) => s.name),
  });
  if (testers.length || Array.isArray(manifest.testers)) manifest.testers = testers;

  // R-OXB.3: Founder numbers. Gifts before launch are numbered first, then
  // Founder pack sales, and every number is kept in founders-assigned.json so a
  // later run never renumbers anybody (founders.mjs). Before the card edits,
  // because a number is keyed on the name the wall groups by, not on an edited
  // display name. The file holds the key (that same public display name, or a
  // digest for an unnamed sale), the month, the rail and the kind: nothing
  // ledger.json does not already show.
  const founderSettingsRaw = await read("founders.json", {});
  const assignedFile = await read("founders-assigned.json", { assigned: [] });
  // A run without Stripe sees only part of the people, and a number given in it
  // would be permanent. So it keeps every number already given and adds none.
  const founderRun = assignFounders(wallRecords, {
    assigned: assignedFile.assigned ?? [],
    settings: founderSettingsRaw,
    append: Boolean(key),
    owners: cardOwners,
  });
  if (!key) console.warn("STRIPE_RESTRICTED_KEY not set. No new Founder numbers this run; existing ones kept.");
  manifest.founders = founderBlock(founderSettingsRaw, founderRun.assigned);
  manifest.supporters = applyFounderNumbers(
    manifest.supporters,
    founderRun.assigned,
    founderPlusKeys(wallRecords, { settings: founderSettingsRaw, owners: cardOwners }),
  );
  await writeText(
    "founders-assigned.json",
    `${JSON.stringify(
      {
        _comment: FOUNDERS_ASSIGNED_COMMENT,
        assigned: founderRun.assigned,
      },
      null,
      2,
    )}\n`,
  );
  console.log(
    `Founders: ${founderRun.assigned.length} of ${manifest.founders.cap} numbered` +
      (founderRun.added.length
        ? `; new this run: ${founderRun.added.map((a) => `No. ${a.no} (${a.kind}, ${a.month})`).join(", ")}`
        : "") +
      (founderRun.undated.length
        ? `; launch-month gift(s) with no day, not numbered until one is recorded: ${founderRun.undated.join(", ")}`
        : ""),
  );
  for (const id of founderRun.collisions) {
    console.warn(`FOUNDER NAME COLLISION ${id}: a sale under a name that already holds a number or is owned by another code. Review founders-assigned.json.`);
  }
  for (const { id, no } of heldNumbers(nameLater(stripeReversed, known), founderRun.assigned, { owners: cardOwners })) {
    console.warn(`FOUNDER REVERSED ${id}: refunded or disputed, and its name holds No. ${no}. Correct founders-assigned.json by hand.`);
  }

  // R-OJJ.11: supporters' own card edits, last, so a new display name changes
  // what a card reads and nothing keyed on its name. `card_codes` lists the code
  // hashes that own exactly one card (card-owners.json), which is what the
  // doorman's POST /card checks before it accepts an edit; it says nothing about
  // which card.
  const owners = cardCodes(cardOwners);
  // R-PKT.3: a developer's install has every perk and a card of its own, apart
  // from the supporters (cards.mjs `developerCards`). Its code never edits a
  // supporter's card, even one it was once paid under.
  const developers = listedDevelopers.map((d) => ({ ...d, codes: withInstall(d.codes, cardOwners.now) }));
  const developerCodes = developers.flatMap((d) => d.codes);
  for (const code of developerCodes) owners.delete(code);
  // Who paid without a name has no card yet and may save one, under a name the
  // doorman asks for (`unnamed_codes`). It gets what they paid for.
  const numbers = new Map(founderRun.assigned.map((a) => [a.key, a.no]));
  const unnamed = unnamedInstalls(records, {
    now: cardOwners.now,
    bands,
    numberOf: (r) => numbers.get(founderKey(r, { purchase: true, owners: cardOwners })),
  }).filter(({ codes }) => !codes.some((c) => owners.has(c) || developerCodes.includes(c)));
  manifest.unnamed_codes = unnamed.flatMap((u) => u.codes).sort();
  manifest.card_codes = [...new Set([...owners.keys(), ...developerCodes, ...manifest.unnamed_codes])].sort();
  manifest.developer_codes = [...developerCodes].sort();
  manifest.card_presets = CARD_PRESETS;
  // R-OSL.3: the band of each code's card, for the doorman's perk check and the
  // app's editor.
  manifest.card_ladder = {
    ...ladderByCode(owners, manifest.supporters),
    ...Object.fromEntries(unnamed.filter((u) => u.band !== bands[0].id).flatMap((u) => u.codes.map((c) => [c, u.band]))),
    ...Object.fromEntries(developerCodes.map((c) => [c, "diamond"])),
  };
  // R-POZ.14: which codes hold a Founder number, before an edit renames a card.
  // `founder_numbers` says which number, so the app greets a Founder with their own.
  const noOf = new Map(manifest.supporters.map((c) => [fold(c.name), c.founder_no]));
  manifest.founder_numbers = Object.fromEntries(
    [...founderCodes(owners, manifest.supporters).map((c) => [c, noOf.get(owners.get(c))]), ...unnamed.filter((u) => u.no).flatMap((u) => u.codes.map((c) => [c, u.no]))]
      .sort(([a], [b]) => a.localeCompare(b)),
  );
  manifest.founder_codes = [...new Set([...Object.keys(manifest.founder_numbers), ...developerCodes])].sort();
  // R-PQB.3: one edit per install, and under which hash the doorman keeps it.
  const { edits, alias } = editsByInstall(cardEdits.edits ?? {}, cardOwners.now);
  manifest.card_alias = alias;
  const reverts = withInstall(overrides.card_edit_reverts ?? [], cardOwners.now);
  // R-PIY.8: a card saved with a Supporter Pass by somebody who never gave goes
  // after the givers. `pass_codes` lets the doorman take its next edit.
  const passWall = passCards(edits, {
    owners,
    skip: developerCodes,
    cards: manifest.supporters,
    names: [...(manifest.testers ?? []), ...developers].map((c) => c.name),
    reverts,
  });
  for (const { hash, card } of passWall) owners.set(hash, card.name.trim().toLowerCase());
  manifest.pass_codes = withInstall(passWall.map((p) => p.hash), cardOwners.now).sort();
  const paidWall = [...manifest.supporters, ...passWall.map((p) => p.card)];
  manifest.supporters = applyCardEdits(paidWall, {
    edits,
    owners,
    reverts,
    today: new Date().toISOString().slice(0, 10),
  });

  // R-OSL.3 (D1001): a reported card is off the wall until the owner reviews it
  // (reports.mjs). The count is published so the page can say some are hidden.
  const editAt = new Map();
  for (const [hash, edit] of Object.entries(edits)) {
    const owner = owners.get(hash);
    const at = Date.parse(edit?.at ?? "");
    if (owner && !Number.isNaN(at)) editAt.set(owner, Math.max(at, editAt.get(owner) ?? 0));
  }
  const reportsFile = await read("reports.json", { reports: {} });
  const reported = withoutReported(paidWall, manifest.supporters, {
    reports: reportsFile.reports ?? {},
    reviews: overrides.report_reviews ?? {},
    editAt,
  });
  manifest.supporters = reported.wall;
  manifest.hidden_cards = reported.hidden;
  if (reported.hidden) console.log(`Reported cards hidden until reviewed: ${reported.hidden}`);

  manifest.developers = developerCards(developers, {
    edits,
    reverts,
    taken: [...paidWall, ...manifest.supporters].map((c) => c.name),
  });
  console.log(`Developers: ${developers.length} listed, ${manifest.developers.length} with a saved card`);

  // The custom-amount minter (worker/donate) is published on the Stripe link
  // only while it answers /health: the app draws its amount field off
  // `custom_url`, so a Worker with no key, or a revoked one, withdraws the
  // field instead of sending a donor to an error page (custom-amount.mjs).
  const customAmountOn = await donateOn(manifest.links);
  if (!customAmountOn) {
    console.warn(
      "worker/donate reports no Stripe key; custom_url left out of the manifest.",
    );
  }
  publishCustomAmount(manifest.links, { healthy: customAmountOn });

  manifest.updated_at = new Date().toISOString();

  await writeText("manifest.json", `${JSON.stringify(manifest, null, 2)}\n`);

  const earned = manifest.supporters.filter((s) => !s.permanent).length;
  console.log(
    "Goals:",
    manifest.goals.map((g) => `${g.id}=$${g.current_usd}`).join("  "),
    `| wall: ${manifest.supporters.length} (${earned} earned)`,
    `| testers: ${(manifest.testers ?? []).length}`,
    `| records: ${records.length}`,
  );

  return manifest;
}
