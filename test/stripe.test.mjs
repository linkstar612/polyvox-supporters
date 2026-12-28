// Stripe subscription renewals reach the goal their signup funded.
//
// A "Fund monthly" subscription makes one Checkout Session, at signup, and an
// invoice every month after. Before renewals were read, a subscriber counted
// in their first month only. These pin that each renewal counts once, on the
// signup's goal and card, that the signup invoice is never booked a second
// time, and that a renewal nobody can attribute is skipped rather than guessed.

import { strict as assert } from "node:assert";
import { test } from "node:test";

import { buildWall, codeFrom } from "../cards.mjs";
import { assignFounders, founderSettings, purchaseKind } from "../founders.mjs";
import { goalTotal } from "../goals.mjs";
import {
  displayName,
  invoiceSubscription,
  stripeRenewals,
  stripeReversals,
  stripeSessions,
} from "../stripe.mjs";

const sec = (iso) => Math.floor(Date.parse(iso) / 1000);

/// A fetch that answers each Stripe list endpoint from pages, following
/// `starting_after`, and records every URL it saw.
function fakeStripe({ sessions = [], invoices = [], pageSize = 100 } = {}) {
  const lists = { "checkout/sessions": sessions, invoices };
  const calls = [];
  const impl = async (url) => {
    const u = new URL(url);
    calls.push(u);
    const path = u.pathname.replace("/v1/", "");
    const all = lists[path];
    if (!all) return { ok: false, status: 403, text: async () => "forbidden" };
    const after = u.searchParams.get("starting_after");
    const start = after ? all.findIndex((o) => o.id === after) + 1 : 0;
    const data = all.slice(start, start + pageSize);
    return {
      ok: true,
      json: async () => ({ data, has_more: start + pageSize < all.length }),
    };
  };
  impl.calls = calls;
  return impl;
}

const signup = {
  id: "cs_signup",
  mode: "subscription",
  subscription: "sub_known",
  payment_status: "paid",
  payment_link: "plink_living_monthly",
  created: sec("2026-08-14T10:00:00Z"),
  amount_total: 500,
  currency: "usd",
  payment_intent: null,
  client_reference_id: "PV-ABCDEF",
  custom_fields: [{ key: "displayname", text: { value: "Monthly Mia" } }],
};

const oneOff = {
  id: "cs_oneoff",
  mode: "payment",
  payment_status: "paid",
  payment_link: "plink_dev",
  created: sec("2026-09-02T10:00:00Z"),
  amount_total: 2000,
  currency: "usd",
  payment_intent: "pi_oneoff",
  custom_fields: [],
};

const invoice = (id, reason, paidIso, over = {}) => ({
  id,
  billing_reason: reason,
  status: "paid",
  subscription: "sub_known",
  amount_paid: 500,
  currency: "usd",
  created: sec(paidIso) - 3600,
  status_transitions: { paid_at: sec(paidIso) },
  ...over,
});

const INVOICES = [
  // The signup's own invoice: already counted through its session.
  invoice("in_create", "subscription_create", "2026-08-14T10:01:00Z"),
  invoice("in_sep", "subscription_cycle", "2026-09-14T11:00:00Z"),
  invoice("in_oct", "subscription_cycle", "2026-10-14T11:00:00Z"),
  // A manual invoice is not a renewal.
  invoice("in_manual", "manual", "2026-10-02T11:00:00Z", { subscription: null }),
  // A subscription nothing on this account's Checkout Sessions started.
  invoice("in_stranger", "subscription_cycle", "2026-10-03T11:00:00Z", { subscription: "sub_unknown" }),
];

const OPTS = {
  linkToGoal: { plink_living_monthly: "living", plink_dev: "dev_costs" },
  defaultGoal: "living",
};

async function run({ sessions = [signup, oneOff], invoices = INVOICES, pageSize, skipPi } = {}) {
  const fetchImpl = fakeStripe({ sessions, invoices, pageSize });
  const s = await stripeSessions("rk_test", { ...OPTS, skipPi, fetchImpl });
  const r = await stripeRenewals("rk_test", s.bySubscription, { skipPi, fetchImpl });
  return { ...s, renewals: r, fetchImpl };
}

test("a Founder+ sold by the payment server is numbered; other store sales are no gifts", async () => {
  const sale = (id, sku, over = {}) => ({
    ...oneOff,
    id,
    payment_link: null,
    payment_intent: `pi_${id}`,
    metadata: { sku, account: "ABCD-1234-EF56" },
    client_reference_id: "ABCD-1234-EF56",
    ...over,
  });
  const fetchImpl = fakeStripe({
    sessions: [
      sale("cs_plus", "founder_plus", {
        amount_total: 2500,
        client_reference_id: "ABCD-1234-EF56-PV-ABCDEF",
        custom_fields: [{ key: "displayname", text: { value: "Una" } }],
      }),
      sale("cs_pack", "theme_pack-pack-christmas-eve"),
      sale("cs_pass", "member_1_renew_1m", { mode: "subscription", subscription: "sub_pass", payment_intent: null }),
      signup,
    ],
    invoices: [
      invoice("in_mia", "subscription_cycle", "2026-09-14T10:05:00Z"),
      invoice("in_pass", "subscription_cycle", "2026-10-02T10:05:00Z", { subscription: "sub_pass" }),
      invoice("in_nobody", "subscription_cycle", "2026-10-02T10:05:00Z", { subscription: "sub_unknown" }),
    ],
  });
  const out = await stripeSessions("sk", { defaultGoal: "living", fetchImpl });
  assert.deepEqual(out.entries.map((e) => [e.id, e.goal]), [["stripe:cs_plus", "founder_plus"], ["stripe:cs_signup", "living"]]);
  assert.equal(out.sales, 2);
  const plus = out.entries[0];
  assert.equal(plus.name, "Una");
  assert.equal(codeFrom(plus), "PV-ABCDEF");
  assert.equal(purchaseKind(plus, founderSettings()), "founder_plus");
  const renewals = await stripeRenewals("sk", out.bySubscription, { sold: out.sold, fetchImpl });
  assert.deepEqual(renewals.entries.map((e) => e.id), ["stripe-inv:in_mia"]);
  assert.equal(renewals.skipped, 1, "only the renewal nobody can place is reported");
});

test("a Founder pack sold on a Payment Link that names its pack is numbered", async () => {
  // HGM LLC's two Founder pack links carry `sku`, as the payment server's
  // sales do. The first sale there was left out as a store sale (2026-12-27).
  const pack = {
    ...oneOff,
    id: "cs_founder",
    payment_link: "plink_hgm_founder",
    payment_intent: "pi_founder",
    amount_total: 1000,
    created: Date.parse("2026-12-27T20:15:17Z") / 1000,
    metadata: { founder: "founder", sku: "founder_pack" },
    client_reference_id: "PV-ABCDEF",
    custom_fields: [{ key: "displayname", text: { value: "Una" } }],
  };
  const out = await stripeSessions("sk", { ...OPTS, fetchImpl: fakeStripe({ sessions: [pack] }) });
  assert.equal(out.sales, 0);
  assert.equal(out.entries.length, 1);
  const [sale] = out.entries;
  assert.deepEqual([sale.name, sale.amount, sale.currency, codeFrom(sale)], ["Una", 10, "USD", "PV-ABCDEF"]);
  // Numbered by what was sold, also when nobody listed the link in founders.json.
  assert.equal(purchaseKind(sale, founderSettings()), "founder");
  const { added } = assignFounders([sale], { assigned: [{ no: 15, key: "northy-", kind: "gift" }] });
  assert.deepEqual(added.map((a) => [a.no, a.key, a.kind]), [[16, "una", "founder"]]);
});

test("a signup plus two renewals counts three payments, once each", async () => {
  const { entries, renewals } = await run();
  assert.deepEqual(entries.map((e) => e.id), ["stripe:cs_signup", "stripe:cs_oneoff"]);
  assert.deepEqual(renewals.entries.map((e) => e.id), ["stripe-inv:in_sep", "stripe-inv:in_oct"]);
  // The Payment Link a session came from is kept: founders.mjs tells a
  // Founder pack sale apart by it. A renewal is never one, so it has none.
  assert.deepEqual(entries.map((e) => e.payment_link), ["plink_living_monthly", "plink_dev"]);
  for (const r of renewals.entries) assert.ok(!("payment_link" in r));
  for (const r of renewals.entries) {
    assert.equal(r.goal, "living");
    assert.equal(r.name, "Monthly Mia");
    assert.equal(r.client_reference_id, "PV-ABCDEF");
    assert.equal(r.recurring, true);
    assert.equal(r.platform, "stripe");
    assert.equal(r.amount, 5);
    assert.equal(r.currency, "USD");
  }
});

test("a renewal is timed by when it was paid", async () => {
  const { renewals } = await run();
  const oct = renewals.entries.find((e) => e.id === "stripe-inv:in_oct");
  assert.equal(oct.at, "2026-10-14T11:00:00.000Z");
  assert.equal(oct.month, "2026-10");
});

test("the monthly goal counts only this month's renewal", async () => {
  const { entries, renewals } = await run();
  const records = [...entries, ...renewals.entries].map((e) => ({ ...e, usd: e.amount }));
  const living = { id: "living", kind: "monthly" };
  assert.equal(goalTotal(living, records, { nowMs: Date.parse("2026-10-20T00:00:00Z") }), 5);
  assert.equal(goalTotal(living, records, { nowMs: Date.parse("2026-08-20T00:00:00Z") }), 5);
  assert.equal(goalTotal(living, records, { nowMs: Date.parse("2026-11-20T00:00:00Z") }), 0);
  // The one-off on another goal never leaks into the monthly one.
  assert.equal(goalTotal({ id: "dev_costs" }, records), 20);
});

test("renewals add months to the subscriber's one card", async () => {
  const { entries, renewals } = await run();
  const records = [...entries, ...renewals.entries].map((e) => ({ ...e, usd: e.amount }));
  const wall = buildWall(records, []);
  assert.equal(wall.length, 1);
  assert.deepEqual(Object.keys(wall[0].months), ["2026-08", "2026-09", "2026-10"]);
});

test("a renewal with no known subscription is skipped and counted", async () => {
  const { renewals } = await run();
  assert.equal(renewals.skipped, 1);
  assert.ok(!renewals.entries.some((e) => e.id === "stripe-inv:in_stranger"));
});

test("both pages of sessions and invoices are read", async () => {
  const { entries, renewals, fetchImpl } = await run({ pageSize: 2 });
  assert.equal(entries.length, 2);
  assert.equal(renewals.entries.length, 2);
  assert.equal(renewals.skipped, 1);
  const invoiceCalls = fetchImpl.calls.filter((u) => u.pathname === "/v1/invoices");
  assert.equal(invoiceCalls.length, 3);
  assert.deepEqual(
    invoiceCalls.map((u) => u.searchParams.get("starting_after")),
    [null, "in_sep", "in_manual"],
  );
  for (const u of invoiceCalls) {
    assert.equal(u.searchParams.get("status"), "paid");
    assert.equal(u.searchParams.get("created[gte]"), String(signup.created));
  }
});

test("no subscription signup means no invoice read at all", async () => {
  const { renewals, fetchImpl } = await run({ sessions: [oneOff] });
  assert.equal(renewals.entries.length, 0);
  assert.ok(!fetchImpl.calls.some((u) => u.pathname === "/v1/invoices"));
});

test("a hand-recorded PaymentIntent is skipped on both paths", async () => {
  const invoices = [
    invoice("in_sep", "subscription_cycle", "2026-09-14T11:00:00Z", { payment_intent: "pi_hand" }),
    invoice("in_oct", "subscription_cycle", "2026-10-14T11:00:00Z"),
  ];
  const { entries, renewals } = await run({ invoices, skipPi: new Set(["pi_oneoff", "pi_hand"]) });
  assert.deepEqual(entries.map((e) => e.id), ["stripe:cs_signup"]);
  assert.deepEqual(renewals.entries.map((e) => e.id), ["stripe-inv:in_oct"]);
});

test("a hand-recorded signup still attributes its renewals", async () => {
  const hand = { ...signup, payment_intent: "pi_signup" };
  const { entries, renewals } = await run({ sessions: [hand], skipPi: new Set(["pi_signup"]) });
  assert.equal(entries.length, 0);
  assert.equal(renewals.entries.length, 2);
});

test("the subscription id is read on either side of the 2025-03-31 API change", () => {
  assert.equal(invoiceSubscription({ subscription: "sub_a" }), "sub_a");
  assert.equal(invoiceSubscription({ subscription: { id: "sub_b" } }), "sub_b");
  assert.equal(
    invoiceSubscription({ parent: { subscription_details: { subscription: "sub_c" } } }),
    "sub_c",
  );
  assert.equal(invoiceSubscription({}), "");
});

test("a zero-decimal renewal is not divided by 100", async () => {
  const yen = { ...signup, currency: "jpy", amount_total: 800 };
  const invoices = [invoice("in_jpy", "subscription_cycle", "2026-09-14T11:00:00Z", { currency: "jpy", amount_paid: 800 })];
  const { renewals } = await run({ sessions: [yen], invoices });
  assert.equal(renewals.entries[0].amount, 800);
  assert.equal(renewals.entries[0].currency, "JPY");
});

// Security audit 2026-12-15, F-d600cedbbb: the Stripe name follows the
// ledger's rule.
test("a Stripe display name loses control and bidi characters and stops at 48", async () => {
  const BIDI = String.fromCharCode(0x202e, 0x2067, 0x200f, 0x061c);
  const long = `  Mia${BIDI}\u0007\n${"x".repeat(60)}  `;
  const named = { ...oneOff, custom_fields: [{ key: "displayname", text: { value: long } }] };
  const { entries } = await run({ sessions: [named] });
  assert.equal(entries[0].name, `Mia${"x".repeat(45)}`);
  assert.equal(displayName(`${"\u{1F600}".repeat(50)}`), "\u{1F600}".repeat(48));
  assert.equal(displayName("   "), "");
  assert.equal(displayName(undefined), "");
});

// Security audit 2026-12-15, F-fb8a982476: Stripe keeps a session "paid" after
// a refund or a chargeback, so the charges and disputes decide.
test("a session or renewal refunded in full or disputed is left out and reported", async () => {
  const charges = [
    { id: "ch_1", payment_intent: "pi_oneoff", refunded: true },
    { id: "ch_2", payment_intent: "pi_partial", refunded: false, amount_refunded: 100 },
    { id: "ch_3", payment_intent: "pi_inv", invoice: "in_oct", refunded: true },
    // A refunded subscription signup: the charge names the signup invoice.
    { id: "ch_4", invoice: "in_signup_first", refunded: true },
  ];
  const disputes = [
    { id: "dp_1", payment_intent: "pi_lost", status: "lost" },
    { id: "dp_2", payment_intent: "pi_won", status: "won" },
    { id: "dp_3", payment_intent: "pi_open", status: "needs_response" },
  ];
  const fetchImpl = fakeStripe({ sessions: [signup, oneOff], invoices: INVOICES });
  const lists = { charges, disputes };
  const impl = async (url) => {
    const path = new URL(url).pathname.replace("/v1/", "");
    if (lists[path]) return { ok: true, json: async () => ({ data: lists[path], has_more: false }) };
    return fetchImpl(url);
  };
  const { reversed, warnings } = await stripeReversals("rk_test", { fetchImpl: impl });
  assert.deepEqual(warnings, []);
  assert.deepEqual(
    [...reversed].sort(),
    ["in_oct", "in_signup_first", "pi_inv", "pi_lost", "pi_oneoff", "pi_open"],
  );

  const s = await stripeSessions("rk_test", { ...OPTS, reversed, fetchImpl: impl });
  assert.deepEqual(s.entries.map((e) => e.id), ["stripe:cs_signup"]);
  assert.deepEqual(s.reversed.map((e) => e.id), ["stripe:cs_oneoff"]);

  const refundedSignup = { ...signup, invoice: "in_signup_first" };
  const t = await stripeSessions("rk_test", { ...OPTS, reversed, fetchImpl: fakeStripe({ sessions: [refundedSignup] }) });
  assert.deepEqual(t.entries, []);
  assert.deepEqual(t.reversed.map((e) => e.id), ["stripe:cs_signup"]);
  // Its renewals are money of their own and still attribute.
  assert.equal(t.bySubscription.has("sub_known"), true);
  const r = await stripeRenewals("rk_test", s.bySubscription, { reversed, fetchImpl: impl });
  assert.deepEqual(r.entries.map((e) => e.id), ["stripe-inv:in_sep"]);
});

test("a key that cannot read charges or disputes still runs, with a warning", async () => {
  const { reversed, warnings } = await stripeReversals("rk_test", { fetchImpl: fakeStripe() });
  assert.equal(reversed.size, 0);
  assert.equal(warnings.length, 2);
  assert.match(warnings[0], /Charges: read/);
  assert.match(warnings[1], /Disputes: read/);
});
