// R-PPB.6: how a card turns over, what it does under the pointer, and the code
// of the Study progress card on its back.
//
// What this pins: only the catalog's ids are taken, a language only on a hover
// that says something in one; the back takes a progress card's code and
// nothing else, so no number about anybody's study can reach the wall; an
// effect a card has not reached is dropped by itself while the rest of the edit
// stays; and a pass opens the paid ones for as long as it runs.

import { strict as assert } from "node:assert";
import { test } from "node:test";

import { CARD_MOTION } from "../card-catalog.mjs";
import { cardProgress, checkEdit, hoverShape, lookRefused, lookShape, openedByPass } from "../card-edit.mjs";
import { bindCardOwners } from "../card-owners.mjs";
import { applyCardEdits, buildWall, cardCodes, developerCards, hashCode } from "../cards.mjs";

const CODE = "k3v9x2m7qa";

test("every id of the catalog is taken, and nothing else", () => {
  for (const { id } of CARD_MOTION.turns) assert.deepEqual(checkEdit({ turn: id }), { edit: { turn: id } });
  for (const { id } of CARD_MOTION.hovers) assert.deepEqual(checkEdit({ hover: id }), { edit: { hover: id } });
  assert.deepEqual(checkEdit({ turn: "", hover: null, study: "" }), { edit: {} });
  for (const [body, field] of [
    [{ turn: "explode" }, "turn"],
    [{ turn: "Shred" }, "turn"],
    [{ turn: 3 }, "turn"],
    [{ turn: "constructor" }, "turn"],
    [{ hover: "wobble" }, "hover"],
    [{ hover: ["lift"] }, "hover"],
  ]) {
    assert.deepEqual(checkEdit(body), { error: "invalid_field", field }, JSON.stringify(body));
  }
});

test("a language goes only with a hover that speaks one, and only a language it knows", () => {
  assert.equal(hoverShape("hello:ja"), "hello:ja");
  assert.equal(hoverShape("letters:ko"), "letters:ko");
  for (const raw of ["lift:ja", "hello:xx", "hello:", "hello:ja:ko", "hello:toString", ":ja", ""]) {
    assert.equal(hoverShape(raw), null, raw);
  }
});

test("the back takes the code of a progress card and nothing that says anything about study", () => {
  assert.deepEqual(checkEdit({ study: CODE }), { edit: { study: CODE } });
  for (const study of [
    CODE.toUpperCase(),
    CODE.slice(1),
    `${CODE}0`,
    "k3v9x2m7qu",
    "k3v9 x2m7q",
    "https://x.example/a",
    1234567890,
    { level: 12 },
    [CODE],
  ]) {
    assert.deepEqual(checkEdit({ study }), { error: "invalid_field", field: "study" }, JSON.stringify(study));
  }
  // Any other word for it is dropped before it is stored.
  assert.deepEqual(checkEdit({ level: 12, activity: [1, 2], study_level: 3 }), { edit: {} });
});

test("an effect opens with its own step, a Founder's with the number, and an earned one is the app's word", () => {
  const at = (card) => cardProgress(card);
  const [bronze, gold] = [at({ band: "bronze" }), at({ band: "gold" })];
  assert.equal(lookRefused({ turn: "shatter" }, bronze), null);
  assert.equal(lookRefused({ turn: "embers" }, bronze), "locked:embers");
  assert.equal(lookRefused({ turn: "embers" }, gold), null);
  assert.equal(lookRefused({ turn: "lighthouse" }, gold), "locked:lighthouse");
  assert.equal(lookRefused({ turn: "lighthouse" }, at({ band: "bronze", founder_kind: "founder_plus" })), null);
  assert.equal(lookRefused({ hover: "stamp" }, gold), "locked:stamp");
  assert.equal(lookRefused({ hover: "stamp" }, at({ band: "bronze", founder_no: 4 })), null);
  // Reviews, lines and days are counted on the owner's own PC and not sent.
  assert.equal(lookRefused({ turn: "shred", hover: "letters:ja" }, bronze), null);
});

// R-PSU.5: the foil went from the first level to Founder+. Versions that offer it to a supporter still save it,
// and a card that wears it keeps it when the wall is built again.
test("an effect that went up a level stays on the cards that had it by the old rule", () => {
  const foil = CARD_MOTION.hovers.find((h) => h.id === "foil");
  assert.deepEqual([foil.unlock.tier, foil.was.tier], ["founder_plus", "supporter"]);
  assert.equal(lookRefused({ hover: "foil" }, cardProgress({ band: "bronze" })), null);
  assert.equal(lookRefused({ hover: "foil" }, cardProgress({ band: "bronze", founder_kind: "founder_plus" })), null);
  assert.equal(lookRefused({ hover: "foil" }, cardProgress({})), "locked:foil");
});

test("the wall carries the two effects and the code, and drops only what is out of reach", () => {
  const records = [
    { name: "Mei", platform: "kofi", month: "2026-08", usd: 5, note: "PV-AAAAAA" },
    { name: "Bo", platform: "kofi", month: "2026-08", usd: 50, note: "PV-BBBBBB" },
  ];
  const wall = buildWall(records);
  const owners = cardCodes(bindCardOwners(records));
  const edit = { tagline: "hi", turn: "embers", hover: "hello:ja", study: CODE };
  const edits = { [hashCode("PV-AAAAAA")]: edit, [hashCode("PV-BBBBBB")]: edit };
  const named = (cards, name) => cards.find((c) => c.name === name);
  const out = applyCardEdits(wall, { edits, owners });
  assert.deepEqual([named(out, "Bo").turn, named(out, "Bo").hover, named(out, "Bo").study], ["embers", "hello:ja", CODE]);
  assert.equal("turn" in named(out, "Mei"), false);
  assert.deepEqual([named(out, "Mei").tagline, named(out, "Mei").hover, named(out, "Mei").study], ["hi", "hello:ja", CODE]);
  // A hand edit to the file cannot put anything there that the editor could not.
  const bad = { turn: "explode", hover: "lift:ja", study: "level 12", tagline: "ok" };
  const fixed = named(applyCardEdits(wall, { edits: { [hashCode("PV-BBBBBB")]: bad }, owners }), "Bo");
  assert.equal(fixed.tagline, "ok");
  for (const f of ["turn", "hover", "study"]) assert.equal(f in fixed, false, f);
  // Clearing the edit takes the code off with everything else.
  const cleared = applyCardEdits(wall, { edits: { [hashCode("PV-BBBBBB")]: { at: "2026-12-25T00:00:00Z" } }, owners });
  assert.equal("study" in named(cleared, "Bo"), false);
});

test("a Gold pass opens the Gold effects while it runs, and the answer names them", () => {
  const edit = checkEdit({ turn: "embers", hover: "nod", study: CODE }).edit;
  assert.deepEqual(openedByPass(edit, "bronze", "gold"), ["turn"]);
  assert.deepEqual(openedByPass(edit, "gold", "gold"), []);
  // No pass opens a Founder's.
  assert.deepEqual(openedByPass(checkEdit({ turn: "lighthouse", hover: "stamp" }).edit, "bronze", "platinum"), []);
});

test("a developer's card may wear any of them", () => {
  const dev = hashCode("PV-DEVDEV");
  const edits = { [dev]: { turn: "lighthouse", hover: "stamp", study: CODE, at: "2026-12-25T00:00:00Z" } };
  const [card] = developerCards([{ name: "Polyvox", codes: [dev] }], { edits });
  assert.deepEqual([card.turn, card.hover, card.study], ["lighthouse", "stamp", CODE]);
});

test("the catalog itself: nothing by chance, on a clock or for sale and earned at once", () => {
  const all = [...CARD_MOTION.turns, ...CARD_MOTION.hovers];
  assert.equal(new Set(all.map((e) => e.id)).size, all.length);
  for (const { id, unlock } of all) {
    assert.ok(["free", "total", "tier"].includes(unlock.kind), id);
    if (unlock.kind === "total") assert.ok(unlock.key && unlock.at > 0 && !("tier" in unlock), id);
    if (unlock.kind === "tier") assert.ok(["supporter", "gold", "founder", "founder_plus"].includes(unlock.tier), id);
  }
  assert.deepEqual(lookShape({ turn: CARD_MOTION.turns[0].id }), { look: { turn: "over" } });
});
