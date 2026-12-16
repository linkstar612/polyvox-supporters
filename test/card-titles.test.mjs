// R-OXB.4, R-OXB.6, R-OXB.7: the guild card look as the doorman and the
// aggregator check it.
//
// What this pins: the copied catalog renders every title exactly as the app
// does (the app's golden hashes); the doorman refuses a wrong shape as
// `invalid_field` and an unknown or impossible title as `title_refused` with
// the app's own codes, before any license work; play-progress unlocks are
// left to the editor; and the aggregator drops a look field the card has not
// earned by tier or founder, keeping the rest of the edit.

import { strict as assert } from "node:assert";
import { test } from "node:test";

import { CARD_CATALOG, CARD_FORMS, CARD_GOLDEN } from "../card-catalog.mjs";
import { cardProgress, checkEdit, lookShape, titleShape } from "../card-edit.mjs";
import { allRenders, checkLook, checkTitle, fnv64, renderTitle } from "../card-titles.mjs";
import { bindCardOwners } from "../card-owners.mjs";
import { applyCardEdits, buildWall, cardCodes, hashCode } from "../cards.mjs";
import { handleCard } from "../worker/card-route.js";

const title = (...clauses) => ({ clauses: clauses.map(([pattern, ...words]) => ({ pattern, words })) });

test("the copied catalog renders every title the way the app does", () => {
  assert.equal(CARD_CATALOG.locales.length, 28);
  for (const loc of CARD_CATALOG.locales) {
    assert.equal(fnv64(allRenders(CARD_CATALOG, CARD_FORMS, loc)), CARD_GOLDEN[loc], loc);
  }
  const t = title(["p.quality_role", "w.curious", "w.listener"]);
  assert.equal(renderTitle(CARD_CATALOG, CARD_FORMS, t, "en").text, "Curious Listener");
});

test("a good look is accepted and stored in its saved shape", () => {
  const r = checkEdit({
    tagline: "hi",
    plate: "slate",
    stamps: [],
    title: title(["p.quality_role", "w.curious", "w.listener"]),
  });
  assert.deepEqual(r, {
    edit: { tagline: "hi", plate: "slate", title: title(["p.quality_role", "w.curious", "w.listener"]) },
  });
  // The first release's two-word title reads as the default pattern.
  assert.deepEqual(titleShape(["w.curious", "w.listener"]), title(["p.quality_role", "w.curious", "w.listener"]));
});

test("a wrong shape is invalid_field, naming the field", () => {
  const cases = [
    [{ plate: "Slate" }, "plate"],
    [{ emblem: 7 }, "emblem"],
    [{ stamps: "founder" }, "stamps"],
    [{ stamps: ["a", "b", "c", "d"] }, "stamps"],
    [{ title: "Curious Listener" }, "title"],
    [{ title: { clauses: [] } }, "title"],
    [{ title: { clauses: [{ pattern: "p.quality_role", words: ["w.a", "w.b", "w.c", "w.d", "w.e", "w.f", "w.g"] }] } }, "title"],
    [{ title: { clauses: [{ pattern: "p.quality_role", words: ["x".repeat(600)] }] } }, "title"],
    [{ title: { ...title(["p.quality_role", "w.curious", "w.listener"]), join: 3 } }, "title"],
  ];
  for (const [body, field] of cases) {
    assert.deepEqual(checkEdit(body), { error: "invalid_field", field }, JSON.stringify(body).slice(0, 80));
  }
});

test("an impossible title is title_refused with the app's codes", () => {
  const cases = [
    [{ title: title(["p.quality_role", "w.nope", "w.listener"]) }, "unknown:w.nope"],
    [{ title: title(["p.nope", "w.curious", "w.listener"]) }, "unknown:p.nope"],
    [{ title: title(["p.quality_role", "w.listener", "w.curious"]) }, "slot:0"],
    [{ title: title(["p.quality_role", "w.curious"]) }, "slot:1"],
    [{ title: title(["p.quality_role", "w.curious", "w.listener"], ["p.quality_role", "w.quiet", "w.mentor"]) }, "bad_title"],
    [{ plate: "gold" }, "unknown:gold"],
    [{ stamps: ["founder", "founder"] }, "dup:founder"],
  ];
  for (const [body, code] of cases) {
    assert.deepEqual(checkEdit(body), { error: "title_refused", field: code }, code);
  }
});

test("play progress is the editor's to check; the card decides tier and founder", () => {
  // Level, totals and languages live on the player's machine.
  const played = title(["p.role_of_thing", "w.mentor", "w.tide"]);
  assert.equal(checkEdit({ title: played }).error, undefined);
  // The doorman cannot see the card's tier, so it leaves that to the aggregator.
  assert.equal(checkEdit({ plate: "founder", title: title(["p.quality_role", "w.founding", "w.patron"]) }).error, undefined);
  // The aggregator can.
  const supporter = cardProgress({ tier: "supporter", badges: [] });
  assert.equal(checkLook(CARD_CATALOG, CARD_FORMS, { plate: "brass" }, supporter), null);
  assert.equal(checkLook(CARD_CATALOG, CARD_FORMS, { plate: "founder" }, supporter), "locked:founder");
  assert.equal(
    checkTitle(CARD_CATALOG, CARD_FORMS, title(["p.quality_role", "w.curious", "w.patron"]), supporter),
    "locked:w.patron",
  );
  const patron = cardProgress({ tier: "patron", badges: [] });
  assert.equal(checkTitle(CARD_CATALOG, CARD_FORMS, title(["p.quality_role", "w.curious", "w.patron"]), patron), null);
  assert.equal(cardProgress({ tier: "patron", founder_no: 12 }).founder, true);
});

test("every title over the length limit in any language is refused", () => {
  // Find a two-part chain that runs long somewhere, from the catalog itself.
  const roles = CARD_CATALOG.words.filter((w) => w.class === "role").map((w) => w.id);
  const quals = CARD_CATALOG.words.filter((w) => w.class === "quality").map((w) => w.id);
  const all = { trustPlay: true, trustCard: true };
  let long = null;
  for (const q1 of quals) {
    for (const r1 of roles) {
      for (const q2 of quals) {
        for (const r2 of roles) {
          const t = { ...title(["p.quality_role", q1, r1], ["p.quality_role", q2, r2]), join: "j.and" };
          const code = checkTitle(CARD_CATALOG, CARD_FORMS, t, all);
          if (code?.startsWith("too_long:")) long = [t, code];
          if (long) break;
        }
        if (long) break;
      }
      if (long) break;
    }
    if (long) break;
  }
  assert.ok(long, "some chain should run past the limit in some language");
  assert.deepEqual(checkEdit({ title: long[0] }), { error: "title_refused", field: long[1] });
});

test("the aggregator keeps an earned look and drops what the card has not earned", () => {
  const records = [
    { name: "Mei", platform: "kofi", month: "2026-08", usd: 5, note: "PV-AAAAAA" },
    { name: "Bo", platform: "kofi", month: "2026-08", usd: 50, note: "PV-BBBBBB" },
  ];
  const wall = buildWall(records);
  const look = {
    tagline: "hello",
    plate: "founder",
    emblem: "wave",
    stamps: ["founder"],
    title: title(["p.quality_role", "w.curious", "w.patron"]),
  };
  const edits = { [hashCode("PV-AAAAAA")]: look, [hashCode("PV-BBBBBB")]: look };
  const out = applyCardEdits(wall, { edits, owners: cardCodes(bindCardOwners(records)) });
  const mei = out.find((c) => c.name === "Mei");
  const bo = out.find((c) => c.name === "Bo");
  assert.equal(mei.tier, "supporter");
  assert.equal(bo.tier, "patron");
  // Not a founder: plate and stamp drop, the emblem (play progress) stays.
  for (const c of [mei, bo]) {
    assert.equal(c.tagline, "hello");
    assert.equal(c.emblem, "wave");
    assert.equal("plate" in c, false);
    assert.equal("stamps" in c, false);
  }
  // A patron word needs a patron card.
  assert.equal("title" in mei, false);
  assert.deepEqual(bo.title, look.title);
  // A hand edit with a bad shape never reaches the wall.
  const bad = applyCardEdits(wall, {
    edits: { [hashCode("PV-AAAAAA")]: { title: "typed text", plate: "slate" } },
    owners: cardCodes(bindCardOwners(records)),
  });
  const m2 = bad.find((c) => c.name === "Mei");
  assert.equal("title" in m2, false);
  assert.equal(m2.plate, "slate");
  assert.deepEqual(lookShape({ title: "typed text" }), { error: "invalid_field", field: "title" });
});

test("POST /card refuses an impossible title before any license work", async () => {
  const real = globalThis.fetch;
  let called = false;
  globalThis.fetch = async () => {
    called = true;
    return new Response("{}", { status: 500 });
  };
  try {
    const res = await handleCard(
      new Request("https://doorman.example/card", {
        method: "POST",
        body: JSON.stringify({ title: title(["p.quality_role", "w.nope", "w.listener"]), license: "x" }),
      }),
      { GH_TOKEN: "gh", GH_REPO: "owner/repo" },
    );
    assert.equal(res.status, 400);
    assert.deepEqual(await res.json(), { error: "title_refused", field: "unknown:w.nope" });
    assert.equal(called, false);
  } finally {
    globalThis.fetch = real;
  }
});
