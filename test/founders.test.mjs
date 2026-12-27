// R-OXB.3: Founder numbers.
//
// What this file pins: people who gave before launch are numbered first, once
// each, in the order they gave; Founder pack sales follow in purchase order;
// a number, once given, never moves; nothing past the cap; and the manifest
// block has exactly the shape the app reads.

import { strict as assert } from "node:assert";
import { test } from "node:test";

import {
  applyFounderNumbers,
  assignFounders,
  founderBlock,
  founderKey,
  founderPlusKeys,
  giftOrder,
  heldNumbers,
} from "../founders.mjs";
import { bindCardOwners } from "../card-owners.mjs";

const SETTINGS = {
  cap: 500,
  price_usd: 10,
  plus_price_usd: 25,
  until: "",
  checkout: "",
  plus_checkout: "",
  launch: "2026-12-15",
  stripe_payment_links: ["plink_founder"],
  stripe_plus_payment_links: ["plink_plus"],
};

const gift = (id, name, month, extra = {}) => ({
  id,
  platform: "kofi",
  month,
  amount: 5,
  usd: 5,
  currency: "USD",
  goal: "living",
  name,
  ...extra,
});

/// A store sale through a Payment Link.
const sale = (id, name, link, at) => ({
  id,
  platform: "stripe",
  month: at.slice(0, 7),
  at,
  amount: 10,
  usd: 10,
  currency: "USD",
  goal: "living",
  name,
  payment_link: link,
});

const numbers = (assigned) => Object.fromEntries(assigned.map((a) => [a.key, a.no]));

test("pre-launch gifts are numbered by month, then clock, then ledger order", () => {
  const records = [
    // Stripe first, as aggregate.mjs builds the list.
    gift("stripe:cs_b", "Bea", "2026-09", { platform: "stripe", at: "2026-09-20T10:00:00.000Z" }),
    gift("stripe:cs_a", "Ann", "2026-09", { platform: "stripe", at: "2026-09-03T10:00:00.000Z" }),
    // Ledger, in file order.
    gift("kofi:1", "Cy", "2026-08"),
    gift("kofi:2", "Dee", "2026-09"),
    gift("wechat:1", "Eve", "2026-09", { platform: "wechat", at: "2026-09-01T08:00:00+08:00" }),
    gift("kofi:3", "Cy", "2026-09"),
    gift("alipay:1", "cy", "2026-10", { platform: "alipay" }),
    gift("kofi:4", "Fay", "2026-07"),
  ];
  const { assigned } = assignFounders(records, { settings: SETTINGS });
  // Fay (July) and Cy (August) open. September: the timed records (Eve, Ann,
  // Bea) are sorted by clock among the places they hold, and Dee keeps her
  // ledger place between them. Cy's later gifts do not take a second number.
  assert.deepEqual(numbers(assigned), { fay: 1, cy: 2, eve: 3, ann: 4, dee: 5, bea: 6 });
  const cy = assigned.find((a) => a.key === "cy");
  assert.deepEqual(cy, { no: 2, key: "cy", month: "2026-08", rail: "kofi", kind: "gift" });
});

test("a same-month tie with no clock goes by ledger order", () => {
  const order = giftOrder([
    gift("kofi:1", "Zed", "2026-08"),
    gift("kofi:2", "Amy", "2026-08"),
  ]);
  assert.deepEqual(order.map((r) => r.name), ["Zed", "Amy"]);
  const { assigned } = assignFounders(order, { settings: SETTINGS });
  assert.deepEqual(numbers(assigned), { zed: 1, amy: 2 });
});

test("anonymous gifts before launch take no number; after launch, plain gifts do not either", () => {
  const { assigned, undated } = assignFounders(
    [
      gift("kofi:anon", "", "2026-08"),
      gift("kofi:1", "Ann", "2026-08"),
      gift("kofi:late", "Lou", "2026-12", { at: "2026-12-20T00:00:00Z" }),
      gift("kofi:dayless", "Max", "2026-12"),
      gift("kofi:early", "Ned", "2026-12", { at: "2026-12-14T23:00:00Z" }),
    ],
    { settings: SETTINGS },
  );
  assert.deepEqual(numbers(assigned), { ann: 1, ned: 2 });
  assert.deepEqual(undated, ["kofi:dayless"]);
});

test("a second run with an earlier gift renumbers nobody", () => {
  const first = assignFounders(
    [gift("kofi:1", "Ann", "2026-09"), gift("kofi:2", "Bob", "2026-10")],
    { settings: SETTINGS },
  );
  assert.deepEqual(numbers(first.assigned), { ann: 1, bob: 2 });

  // A gift recorded late, dated before both of them.
  const second = assignFounders(
    [
      gift("kofi:0", "Cat", "2026-07"),
      gift("kofi:1", "Ann", "2026-09"),
      gift("kofi:2", "Bob", "2026-10"),
    ],
    { settings: SETTINGS, assigned: first.assigned },
  );
  assert.deepEqual(numbers(second.assigned), { ann: 1, bob: 2, cat: 3 });
  assert.deepEqual(second.assigned.slice(0, 2), first.assigned);
  assert.deepEqual(second.added.map((a) => a.key), ["cat"]);

  // And a third run with nothing new adds nothing.
  const third = assignFounders(
    [gift("kofi:1", "Ann", "2026-09")],
    { settings: SETTINGS, assigned: second.assigned },
  );
  assert.deepEqual(third.assigned, second.assigned);
  assert.equal(third.added.length, 0);
});

test("a run that could not read every rail keeps numbers and adds none", () => {
  const first = assignFounders([gift("kofi:1", "Ann", "2026-09")], { settings: SETTINGS });
  const partial = assignFounders(
    [gift("kofi:0", "Cat", "2026-07"), gift("kofi:1", "Ann", "2026-09")],
    { settings: SETTINGS, assigned: first.assigned, append: false },
  );
  assert.deepEqual(partial.assigned, first.assigned);
  assert.equal(partial.added.length, 0);
});

test("a hand-recorded sale whose goal aggregate.mjs moved to founder_goal still counts", () => {
  const { assigned } = assignFounders(
    [gift("booth:1", "Xia", "2026-12", { goal: "living", founder_goal: "founder_plus", at: "2026-12-16T12:00:00+09:00" })],
    { settings: SETTINGS },
  );
  assert.deepEqual(assigned.map((a) => [a.key, a.kind]), [["xia", "founder_plus"]]);
});

test("assignment stops at the cap and sold never exceeds it", () => {
  const records = Array.from({ length: 8 }, (_, i) =>
    gift(`kofi:${i}`, `P${i}`, "2026-09"),
  );
  const settings = { ...SETTINGS, cap: 5 };
  const { assigned } = assignFounders(records, { settings });
  assert.equal(assigned.length, 5);
  assert.deepEqual(assigned.map((a) => a.no), [1, 2, 3, 4, 5]);
  assert.equal(founderBlock(settings, assigned).sold, 5);

  // A full sequence takes no more, and a cap lowered below what was already
  // given keeps every number but reports sold at the cap.
  const again = assignFounders(
    [...records, gift("kofi:x", "Late", "2026-12", { goal: "founder", at: "2026-12-20T00:00:00Z" })],
    { settings, assigned },
  );
  assert.equal(again.assigned.length, 5);
  const lowered = { ...SETTINGS, cap: 3 };
  assert.equal(assignFounders(records, { settings: lowered, assigned }).assigned.length, 5);
  assert.equal(founderBlock(lowered, assigned).sold, 3);
});

test("Stripe sales through either listed link, and founder ledger entries, join in purchase order", () => {
  const records = [
    sale("stripe:cs_1", "Una", "plink_plus", "2026-12-17T09:00:00.000Z"),
    sale("stripe:cs_2", "Vic", "plink_founder", "2026-12-16T09:00:00.000Z"),
    sale("stripe:cs_3", "Wes", "plink_other_donation", "2026-12-16T08:00:00.000Z"),
    sale("stripe:cs_4", "", "plink_founder", "2026-12-18T09:00:00.000Z"),
    gift("booth:1", "Xia", "2026-12", { platform: "booth", goal: "founder", at: "2026-12-16T12:00:00+09:00" }),
    gift("afdian:1", "Yui", "2027-01", { platform: "afdian", goal: "founder_plus" }),
    // Gave before launch, then bought a pack: one number, the early one.
    gift("kofi:1", "Una", "2026-10"),
  ];
  const { assigned } = assignFounders(records, { settings: SETTINGS });
  const anon = founderKey(records[3], { purchase: true });
  assert.match(anon, /^anon:[0-9a-f]{16}$/);
  assert.deepEqual(numbers(assigned), { una: 1, xia: 2, vic: 3, [anon]: 4, yui: 5 });
  assert.deepEqual(
    assigned.map((a) => a.kind),
    ["gift", "founder", "founder", "founder", "founder_plus"],
  );
  // The digest stands in for the record id; the id itself is never written.
  assert.ok(!JSON.stringify(assigned).includes("cs_4"));

  // Founder+ through its own link.
  const plus = assignFounders([sale("stripe:cs_9", "Zia", "plink_plus", "2026-12-20T00:00:00Z")], {
    settings: SETTINGS,
  });
  assert.deepEqual(plus.assigned.map((a) => [a.key, a.kind]), [["zia", "founder_plus"]]);
  // Wes paid through an unlisted link: a donation, not a sale.
  assert.ok(!("wes" in numbers(assigned)));
});

test("the manifest block matches the app's contract, and an empty checkout keeps it", () => {
  const block = founderBlock(SETTINGS, [{ no: 1, key: "ann" }, { no: 2, key: "bob" }]);
  assert.deepEqual(Object.keys(block), [
    "cap",
    "sold",
    "price_usd",
    "checkout",
    "until",
    "plus_price_usd",
    "plus_checkout",
    "pass_months",
  ]);
  assert.deepEqual(block, {
    cap: 500,
    sold: 2,
    price_usd: 10,
    checkout: "",
    until: "",
    plus_price_usd: 25,
    plus_checkout: "",
    pass_months: 0,
  });
  // R-PRT.3: how much of the Supporter Pass comes with a pack, 0 unless the file says so.
  const months = (pass_months) => founderBlock({ pass_months }, []).pass_months;
  assert.deepEqual([months(1), months("2"), months(-1), months(99), months("soon")], [1, 2, 0, 12, 0]);
  for (const k of ["cap", "sold"]) assert.ok(Number.isInteger(block[k]) && block[k] >= 0);
  for (const k of ["price_usd", "plus_price_usd"]) assert.equal(typeof block[k], "number");
  for (const k of ["checkout", "until", "plus_checkout"]) assert.equal(typeof block[k], "string");

  // A founders.json that is missing or half filled still yields the full block.
  assert.deepEqual(Object.keys(founderBlock({}, [])), Object.keys(block));
  assert.equal(founderBlock({ until: "soon" }, []).until, "");
  assert.equal(founderBlock({ until: "2027-01-31", checkout: "https://buy.stripe.com/x" }, []).checkout, "https://buy.stripe.com/x");
});

test("founder_no lands on the matching card and the wall order is untouched", () => {
  const wall = [{ name: "Bea", place: 1 }, { name: "ann", place: 2 }, { name: "Cy", place: 3 }];
  const out = applyFounderNumbers(wall, [{ no: 1, key: "ann" }, { no: 2, key: "bea" }]);
  assert.deepEqual(out.map((c) => c.name), ["Bea", "ann", "Cy"]);
  assert.deepEqual(out.map((c) => c.founder_no), [2, 1, undefined]);
  assert.ok(!("founder_no" in out[2]));
  assert.ok(!("founder_no" in wall[0]), "input is not mutated");
});

test("each numbered card says which kind earned it, so the world wall can show Founder+ only (R-PIY.5)", () => {
  const wall = [{ name: "Bea" }, { name: "ann" }, { name: "Cy" }, { name: "Dee" }];
  const out = applyFounderNumbers(wall, [
    { no: 1, key: "ann", kind: "gift" },
    { no: 2, key: "bea", kind: "founder_plus" },
    { no: 3, key: "cy", kind: "founder" },
    { no: 4, key: "dee" },
  ]);
  assert.deepEqual(out.map((c) => c.founder_kind), ["founder_plus", "gift", "founder", undefined]);
  assert.deepEqual(out.map((c) => c.founder_no), [2, 1, 3, 4]);
  assert.ok(!("founder_kind" in out[3]), "an entry with no kind adds no field");
});

test("whoever bought Founder+ shows as Founder+, even with a number from before (R-PIY.4)", () => {
  const records = [
    gift("kofi:1", "Una", "2026-10"),
    gift("kofi:2", "Ben", "2026-11"),
    sale("stripe:cs_1", "Una", "plink_plus", "2026-12-23T09:00:00.000Z"),
    sale("stripe:cs_2", "Vic", "plink_founder", "2026-12-23T10:00:00.000Z"),
    sale("stripe:cs_3", "Vic", "plink_plus", "2026-12-24T10:00:00.000Z"),
    sale("stripe:cs_4", "Wes", "plink_founder", "2026-12-25T10:00:00.000Z"),
  ];
  const { assigned } = assignFounders(records, { settings: SETTINGS });
  const wall = ["Una", "Ben", "Vic", "Wes", "Cy"].map((name) => ({ name }));
  const kinds = (recs) => {
    const plus = founderPlusKeys(recs, { settings: SETTINGS });
    return applyFounderNumbers(wall, assigned, plus).map((c) => [c.name, c.founder_no, c.founder_kind]);
  };
  assert.deepEqual(kinds(records), [
    ["Una", 1, "founder_plus"],
    ["Ben", 2, "gift"],
    ["Vic", 3, "founder_plus"],
    ["Wes", 4, "founder"],
    ["Cy", undefined, undefined],
  ]);
  // A refunded sale is not in the records, so the mark goes and the number stays.
  const refunded = records.filter((r) => r.id !== "stripe:cs_1");
  assert.deepEqual(kinds(refunded)[0], ["Una", 1, "gift"]);
  // The kept file still says how the number was earned.
  assert.equal(assigned.find((a) => a.key === "una").kind, "gift");
  // Somebody else's sale under a card's name never marks that card.
  const owners = bindCardOwners([gift("kofi:1", "Una", "2026-10", { note: "PV-AAAAAA" })]);
  const stranger = { ...records[2], note: "PV-BBBBBB" };
  assert.ok(!founderPlusKeys([stranger], { settings: SETTINGS, owners }).has("una"));
});

test("a WeChat or Alipay bill line sorts by the minute in its id, against Stripe's clock", () => {
  // Stripe donors arrive first in the input and carry exact UTC times; the
  // bill lines carry only their id's minute (China time, UTC+8). Without that
  // minute the bills would fall in file order, behind every Stripe gift.
  const records = [
    gift("stripe:pi_late", "Late Stripe", "2026-09", { platform: "stripe", at: "2026-09-20T10:00:00Z" }),
    gift("stripe:pi_mid", "Mid Stripe", "2026-09", { platform: "stripe", at: "2026-09-05T09:00:00Z" }),
    gift("kofi:untimed", "Untimed Kofi", "2026-09"),
    gift("wechat:2026-09-05-1651-1.00", "Early Bill", "2026-09", { platform: "wechat" }),
    gift("alipay:2026-09-27-2008-80.00", "Last Bill", "2026-09", { platform: "alipay" }),
  ];
  // 16:51 UTC+8 is 08:51 UTC, before the 09:00 UTC Stripe gift that day. The
  // untimed Ko-fi gift keeps its input slot; the timed ones sort around it.
  assert.deepEqual(
    giftOrder(records).map((r) => r.name),
    ["Early Bill", "Mid Stripe", "Untimed Kofi", "Late Stripe", "Last Bill"],
  );
  const { assigned } = assignFounders(records, { settings: SETTINGS });
  assert.deepEqual(
    assigned.map((a) => [a.no, a.key]),
    [[1, "early bill"], [2, "mid stripe"], [3, "untimed kofi"], [4, "late stripe"], [5, "last bill"]],
  );
});

// Security audit 2026-12-15, F-8b917e68b9: a payer chooses the name, so a
// name alone must not decide whose number a sale takes.
test("a sale under another supporter's name with another code never takes or blocks that name's number", () => {
  const sale = (id, name, at, code) => ({
    id,
    platform: "stripe",
    month: at.slice(0, 7),
    at,
    amount: 10,
    usd: 10,
    currency: "USD",
    goal: "living",
    name,
    payment_link: "plink_founder",
    client_reference_id: code,
  });
  const records = [
    // Ava gave after launch with her code, so her card is hers.
    gift("kofi:ava", "Ava", "2026-12", { at: "2026-12-16T08:00:00Z", note: "PV-AVAAVA" }),
    // Mal buys a pack first, typing Ava's name, with his own code.
    sale("stripe:cs_mal", "ava", "2026-12-17T08:00:00Z", "PV-MALMAL"),
    // Ava buys hers the next day.
    sale("stripe:cs_ava", "Ava", "2026-12-18T08:00:00Z", "PV-AVAAVA"),
  ];
  const owners = bindCardOwners(records);
  const run = assignFounders(records, { settings: SETTINGS, owners });
  const malKey = founderKey(records[1], { purchase: true, owners });
  assert.match(malKey, /^anon:[0-9a-f]{16}$/);
  assert.deepEqual(numbers(run.assigned), { [malKey]: 1, ava: 2 });
  assert.deepEqual(run.collisions, ["stripe:cs_mal"]);
  // Ava's card wears her own number, not Mal's.
  const wall = applyFounderNumbers([{ name: "Ava" }], run.assigned);
  assert.equal(wall[0].founder_no, 2);

  // Without the binding the name alone decided, which is the bug.
  const before = assignFounders(records, { settings: SETTINGS });
  assert.deepEqual(numbers(before.assigned), { ava: 1 });
});

test("a sale under a name that already holds a number is reported, not dropped silently", () => {
  const records = [
    gift("kofi:1", "Una", "2026-10"),
    gift("booth:1", "Una", "2026-12", { platform: "booth", goal: "founder", at: "2026-12-16T12:00:00Z" }),
  ];
  const run = assignFounders(records, { settings: SETTINGS, owners: bindCardOwners(records) });
  assert.deepEqual(numbers(run.assigned), { una: 1 });
  assert.deepEqual(run.collisions, ["booth:1"]);

  // A sale that holds its own number is not reported again on the next run.
  const lone = [gift("booth:2", "Vee", "2026-12", { platform: "booth", goal: "founder", at: "2026-12-16T12:00:00Z" })];
  const first = assignFounders(lone, { settings: SETTINGS });
  assert.deepEqual(first.collisions, []);
  const second = assignFounders(lone, { settings: SETTINGS, assigned: first.assigned });
  assert.deepEqual(second.assigned, first.assigned);
  assert.deepEqual(second.collisions, []);
  const again = assignFounders(records, { settings: SETTINGS, assigned: run.assigned });
  assert.deepEqual(again.collisions, ["booth:1"]);
});

test("a refunded payment names the Founder number its key holds", () => {
  const assigned = [
    { no: 1, key: "una", month: "2026-10", rail: "kofi", kind: "gift" },
    { no: 2, key: founderKey({ id: "stripe:cs_x" }, { purchase: true }), month: "2026-12", rail: "stripe", kind: "founder" },
  ];
  const held = heldNumbers(
    [{ id: "stripe:cs_u", name: "UNA" }, { id: "stripe:cs_x", name: "" }, { id: "stripe:cs_z", name: "Zed" }],
    assigned,
  );
  assert.deepEqual(held, [{ id: "stripe:cs_u", no: 1 }, { id: "stripe:cs_x", no: 2 }]);
});
