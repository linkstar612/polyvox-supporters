// Who owns a supporter card (security audit 2026-12-15, F-0bcd7c50c6 and
// X-95f4a83938).
//
// A card is the display name a payer typed, so the name proves nothing about
// who paid. These pin that the first donation code paid under a name owns the
// card for good, that a second code paying under that name adds money and
// nothing else (no edit, no trophies), and that the owner can approve a second
// code by hand.

import { strict as assert } from "node:assert";
import { test } from "node:test";

import { bindCardOwners } from "../card-owners.mjs";
import { applyCardEdits, buildUnlocks, buildWall, cardCodes, codeOwns, hashCode } from "../cards.mjs";

const pay = (over) => ({
  name: "",
  platform: "stripe",
  month: "2026-09",
  usd: 5,
  recurring: false,
  link: "",
  ...over,
});

const MEI = hashCode("PV-AAAAAA");
const MALLORY = hashCode("PV-MMMMMM");

// Mei gave twice on two rails with her own code; Mallory paid a dollar later
// under Mei's name with his.
const RECORDS = [
  pay({ name: "Mei", at: "2026-09-02T10:00:00Z", client_reference_id: "PV-AAAAAA" }),
  pay({ name: "Mei", platform: "wechat", month: "2026-10" }),
  pay({ name: "mei ", month: "2026-10", at: "2026-10-20T10:00:00Z", usd: 1, client_reference_id: "PV-MMMMMM" }),
];

test("the first code paid under a name owns the card, and a later code owns nothing", () => {
  const binding = bindCardOwners(RECORDS);
  assert.deepEqual(binding.owners, { mei: MEI });
  assert.deepEqual(binding.added, ["mei"]);
  assert.equal(codeOwns(binding, "MEI", MEI), true);
  assert.equal(codeOwns(binding, "Mei", MALLORY), false);
  assert.deepEqual([...cardCodes(binding).entries()], [[MEI, "mei"]]);
});

test("a later code's edit never reaches the card, and its money still counts", () => {
  const binding = bindCardOwners(RECORDS);
  const wall = buildWall(RECORDS, { bands: undefined });
  const out = applyCardEdits(wall, {
    edits: { [MALLORY]: { name: "Mallory was here", tagline: "pwned", accent: "rose" } },
    owners: cardCodes(binding),
  });
  assert.deepEqual(out, wall);
  assert.equal(wall.length, 1);
  assert.deepEqual(wall[0].rails, ["stripe", "wechat"]);

  // The owner's own edit still lands.
  const mine = applyCardEdits(wall, {
    edits: { [MEI]: { tagline: "hello" } },
    owners: cardCodes(binding),
  });
  assert.equal(mine[0].tagline, "hello");
});

test("a later code unlocks only its own first trophy, never the card's", () => {
  const binding = bindCardOwners(RECORDS);
  const wall = buildWall(RECORDS);
  assert.ok(wall[0].badges.includes("two_rails"));
  const unlocks = buildUnlocks(RECORDS, wall, binding);
  assert.ok(unlocks[MEI].includes("two_rails"));
  assert.deepEqual(unlocks[MALLORY], ["first_light"]);
  // No binding at all means no card is anybody's.
  assert.deepEqual(buildUnlocks(RECORDS, wall)[MEI], ["first_light"]);
});

test("an owner already written is kept, whatever order the records arrive in", () => {
  const previous = { owners: { Mei: MALLORY.toUpperCase() } };
  const binding = bindCardOwners(RECORDS, previous);
  assert.deepEqual(binding.owners, { mei: MALLORY });
  assert.deepEqual(binding.added, []);
  // Payment order, not input order: the earlier payment binds.
  const reversed = bindCardOwners([...RECORDS].reverse());
  assert.deepEqual(reversed.owners, { mei: MEI });
});

test("a run that could not read Stripe keeps every owner and binds nobody new", () => {
  const binding = bindCardOwners(RECORDS, { owners: { bo: MALLORY } }, { append: false });
  assert.deepEqual(binding.owners, { bo: MALLORY });
  assert.deepEqual(binding.added, []);
});

test("an approved second code owns the card too, and bad entries are dropped", () => {
  const SECOND = hashCode("PV-BBBBBB");
  const binding = bindCardOwners(RECORDS, {
    owners: { mei: MEI, broken: "not-a-hash" },
    approved: { MEI: [SECOND, "PV-BBBBBB", 7], nobody: ["zz"] },
  });
  assert.deepEqual(binding.owners, { mei: MEI });
  assert.deepEqual(binding.approved, { mei: [SECOND] });
  assert.deepEqual(
    [...cardCodes(binding).entries()].sort(),
    [[MEI, "mei"], [SECOND, "mei"]].sort(),
  );
  const wall = buildWall(RECORDS);
  const unlocks = buildUnlocks([...RECORDS, pay({ name: "Mei", note: "PV-BBBBBB" })], wall, binding);
  assert.ok(unlocks[SECOND].includes("two_rails"));
});

test("a code that owns two cards edits neither, and an owner paying elsewhere keeps its card", () => {
  const records = [
    ...RECORDS,
    pay({ name: "Bo", at: "2026-09-01T09:00:00Z", client_reference_id: "PV-BOBOBO" }),
    // Mei's code paying later under Bo's owned name does not cost Mei her card.
    pay({ name: "Bo", month: "2026-11", at: "2026-11-01T00:00:00Z", client_reference_id: "PV-AAAAAA" }),
    // One code, two cards nobody else held: it names neither.
    pay({ name: "Kit", client_reference_id: "PV-KKKKKK" }),
    pay({ name: "Kat", client_reference_id: "PV-KKKKKK" }),
  ];
  const codes = cardCodes(bindCardOwners(records));
  assert.equal(codes.get(MEI), "mei");
  assert.equal(codes.get(hashCode("PV-BOBOBO")), "bo");
  assert.equal(codes.has(hashCode("PV-KKKKKK")), false);
});

test("a donor named __proto__ is a name like any other", () => {
  const binding = bindCardOwners([pay({ name: "__proto__", client_reference_id: "PV-AAAAAA" })]);
  assert.equal(Object.hasOwn(binding.owners, "__proto__"), true);
  assert.equal(codeOwns(binding, "__proto__", MEI), true);
  assert.equal(codeOwns(binding, "constructor", MEI), false);
  assert.deepEqual(JSON.parse(JSON.stringify(binding)).owners, { ["__proto__"]: MEI });
});
