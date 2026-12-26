// card-link.mjs (polyvox-vrc R-PQB.1): a code somebody sent us, tied to the
// card their payment put on the wall without one.

import { strict as assert } from "node:assert";
import { test } from "node:test";

import { linkCode, unlinked } from "../card-link.mjs";
import { bindCardOwners } from "../card-owners.mjs";
import { applyCardEdits, buildUnlocks, buildWall, cardCodes, hashCode } from "../cards.mjs";

const RECORDS = [
  { name: "Mei", platform: "stripe", month: "2026-09", usd: 5, client_reference_id: "PV-AAAAAA" },
  { name: "Lin-", platform: "alipay", month: "2026-11", usd: 7 },
];
const FILE = { _comment: "kept", ...bindCardOwners(RECORDS) };
const CARDS = ["mei", "lin-"];
const LIN = hashCode("PV-LLLLLL");

test("a card paid without a code can be edited, and shows its trophies, once a code is tied to it", () => {
  assert.deepEqual(unlinked(FILE, CARDS), ["lin-"]);
  const wall = buildWall(RECORDS);
  const edits = { [LIN]: { tagline: "hello" } };
  const worn = (file) => applyCardEdits(wall, { edits, owners: cardCodes(file) }).find((c) => c.name === "Lin-").tagline;
  assert.equal(worn(FILE), undefined);
  assert.equal(buildUnlocks(RECORDS, wall, FILE)[LIN], undefined);

  // Typed off a phone screen, in the wrong case.
  const { file, hash } = linkCode(FILE, { name: "lin-", code: " pv-llllll ", cards: CARDS });
  assert.equal(hash, LIN);
  assert.equal(file._comment, "kept");
  assert.equal(worn(file), "hello");
  assert.deepEqual(unlinked(file, CARDS), []);
  assert.deepEqual(buildUnlocks(RECORDS, wall, file)[LIN], wall.find((c) => c.name === "Lin-").badges);

  // The aggregator writes the file again on every run.
  assert.deepEqual(bindCardOwners(RECORDS, file).approved, { "lin-": [LIN] });
  assert.equal(linkCode(file, { name: "Lin-", code: "PV-LLLLLL", cards: CARDS }).already, true);
});

test("a second PC gets the card too, and the first one keeps it", () => {
  const { file } = linkCode(FILE, { name: "Mei", code: "PV-BBBBBB", cards: CARDS });
  assert.deepEqual([...cardCodes(file)].sort(), [[hashCode("PV-AAAAAA"), "mei"], [hashCode("PV-BBBBBB"), "mei"]].sort());
});

test("an unknown name, a text that is no code and a code with another card are refused", () => {
  const no = (name, code) => linkCode(FILE, { name, code, cards: CARDS }).error;
  assert.match(no("Nobody", "PV-LLLLLL"), /nobody on the wall/);
  for (const code of [undefined, "", "PV-LLLLL", "PV-LLLLL1", "LLLLLL", "PV-LLLLLL PV-BBBBBB"]) {
    assert.match(no("Lin-", code), /is not a code/, String(code));
  }
  assert.match(no("Lin-", "PV-AAAAAA"), /already edits the card "mei"/);
});
