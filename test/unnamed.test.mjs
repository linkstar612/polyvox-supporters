// unnamed.mjs (polyvox-vrc R-PRT.9): whose payment one without a name is.

import { strict as assert } from "node:assert";
import { test } from "node:test";

import { hashCode } from "../cards.mjs";
import { nameLater, unnamedInstalls } from "../unnamed.mjs";

const [A, B, C] = ["PV-AAAAAA", "PV-BBBBBB", "PV-CCCCCC"];
const paid = (id, code, name = "", usd = 10) => ({ id, name, client_reference_id: code, platform: "stripe", month: "2026-12", amount: usd, usd, currency: "USD", recurring: false });
const names = (records, options) => nameLater(records, options).map((r) => r.name);
const edit = (name, at = "2026-12-27T20:00:00Z") => ({ name, at });
/// A license renewed after the card was paid for: two codes, one install.
const now = { [hashCode(A)]: { code: hashCode(B), install: null } };

test("a payment joins the card of its install, also after the license and its code were renewed", () => {
  const binding = { owners: { mei: hashCode(A) }, now };
  assert.deepEqual(names([paid("1", A, "Mei"), paid("2", B), paid("3", C)], { binding }), ["Mei", "Mei", ""]);
  // The card's name even where the install typed another one since: that one is a look.
  assert.deepEqual(names([paid("1", A, "Mei"), paid("2", B)], { binding, edits: { [hashCode(A)]: edit("Meimei") } }), ["Mei", "Mei"]);
});

test("with no card yet it takes the name typed on the one saved since, the newest", () => {
  const edits = { [hashCode(A)]: edit("Old", "2026-12-01T00:00:00Z"), [hashCode(B)]: edit("Una") };
  assert.deepEqual(names([paid("1", A), paid("2", B)], { binding: { now }, edits }), ["Una", "Una"]);
  assert.deepEqual(names([paid("1", A)], { edits: { [hashCode(A)]: { at: "2026-12-27T20:00:00Z" } } }), [""], "a cleared card names nobody");
});

test("a name somebody else has, or that the owner struck, names nobody", () => {
  const edits = { [hashCode(A)]: edit("Mei"), [hashCode(B)]: edit("mei") };
  const other = paid("0", C, "MEI");
  assert.deepEqual(names([other, paid("1", A)], { edits }), ["MEI", ""]);
  assert.deepEqual(names([paid("1", A)], { edits, taken: ["mei"] }), [""]);
  assert.deepEqual(names([paid("1", A)], { edits, binding: { owners: { mei: hashCode(C) } } }), [""]);
  for (const reverts of [["Mei"], [hashCode(A)]]) assert.deepEqual(names([paid("1", A)], { edits, reverts }), [""]);
  assert.deepEqual(names([paid("1", A), paid("2", B)], { edits }), ["Mei", ""], "two installs, one name: the first keeps it");
});

test("a payment without the app's code stays without a name, and none is changed in place", () => {
  const records = [paid("1", undefined), paid("2", A)];
  const out = nameLater(records, { edits: { [hashCode(A)]: edit("Una") } });
  assert.deepEqual([out.map((r) => r.name), records.map((r) => r.name)], [["", "Una"], ["", ""]]);
});

test("an install that paid and has no card yet: all its codes, its band by the total, and its number", () => {
  const records = [paid("1", A, "", 10), paid("2", B, "", 15), paid("3", C, "", 3), paid("4", C, "Mei"), paid("5", undefined)];
  const bands = [{ id: "bronze", min_usd: 0 }, { id: "silver", min_usd: 10 }, { id: "gold", min_usd: 25 }];
  const out = unnamedInstalls(records, { now, bands, numberOf: (r) => (r.id === "1" ? 7 : undefined) });
  assert.deepEqual(out, [
    { codes: [hashCode(A), hashCode(B)].sort(), band: "gold", no: 7 },
    { codes: [hashCode(C)], band: "bronze", no: undefined },
  ]);
});
