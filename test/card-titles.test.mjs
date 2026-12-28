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
import { CARD_BACKGROUNDS, cardProgress, checkEdit, lookShape, statsShape, titleShape } from "../card-edit.mjs";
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

// polyvox-vrc R-PRQ.1: the card makes room for whatever people put together, so nothing the catalog's words can say
// is too long. The limit stays for what they cannot.
test("people combine anything, and the length limit still refuses past itself", () => {
  const long = {
    ...title(["p.role_from_place", "w.lantern_bearer", "w.crossroads"], ["p.role_of_thing", "w.interpreter", "w.tide"]),
    join: "j.but",
  };
  assert.deepEqual(checkEdit({ title: long }).edit.title, long);
  const all = { trustPlay: true, trustCard: true, trustLend: true };
  const small = { ...CARD_CATALOG, limits: { ...CARD_CATALOG.limits, title_chars: 12 } };
  assert.match(checkTitle(small, CARD_FORMS, long, all), /^too_long:/);
});

test("a title with no words and one worn in another language keep their shape", () => {
  assert.deepEqual(titleShape({ clauses: [{ pattern: "p.any", words: [] }] }), { clauses: [{ pattern: "p.any", words: [] }] });
  const worn = { ...title(["p.quality_role", "w.curious", "w.listener"]), lang: "ja" };
  assert.deepEqual(titleShape(worn), worn);
  assert.equal(titleShape({ ...worn, lang: "tlh" }), null);
  const r = renderTitle(CARD_CATALOG, CARD_FORMS, worn, "en");
  assert.equal(r.locale, "ja");
  assert.deepEqual(r.notes, [{ text: "", reading: null, gloss: "Curious Listener" }]);
  assert.equal(renderTitle(CARD_CATALOG, CARD_FORMS, worn, "ja").notes.length, 0);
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

// R-OXB.5: backdrops, motifs, frames and the stats strip.

test("the sixteen catalog backdrops are the presets, the first seven unchanged", () => {
  assert.equal(CARD_BACKGROUNDS.length, 16);
  assert.deepEqual(
    CARD_BACKGROUNDS.map((b) => b.id),
    CARD_CATALOG.backdrops.map((b) => b.id),
  );
  assert.deepEqual(CARD_BACKGROUNDS.slice(0, 7), [
    { id: "midnight", from: "#0f172a", to: "#1e1b4b" },
    { id: "dusk", from: "#312e81", to: "#9d174d" },
    { id: "forest", from: "#052e16", to: "#166534" },
    { id: "ocean", from: "#082f49", to: "#0e7490" },
    { id: "ember", from: "#431407", to: "#9a3412" },
    { id: "plum", from: "#2e1065", to: "#6b21a8" },
    { id: "graphite", from: "#18181b", to: "#3f3f46" },
  ]);
  assert.deepEqual(checkEdit({ background: "harbor" }), { edit: { background: "harbor" } });
  // Play progress (level 15) is the editor's word.
  assert.deepEqual(checkEdit({ background: "ink" }), { edit: { background: "ink" } });
  assert.deepEqual(checkEdit({ background: "nebula" }), { error: "invalid_field", field: "background" });
  const supporter = cardProgress({ tier: "supporter", badges: [] });
  assert.deepEqual(checkEdit({ background: "lantern_glow" }, { progress: supporter }), {
    edit: { background: "lantern_glow" },
  });
  assert.deepEqual(checkEdit({ background: "founders_night" }, { progress: supporter }), {
    error: "title_refused",
    field: "locked:founders_night",
  });
  const founder = cardProgress({ tier: "supporter", founder_no: 3 });
  assert.equal(checkEdit({ background: "founders_night" }, { progress: founder }).error, undefined);
});

test("a motif and a frame are catalog ids; empty is none", () => {
  assert.deepEqual(checkEdit({ motif: "waves", frame: "hairline" }), {
    edit: { motif: "waves", frame: "hairline" },
  });
  assert.deepEqual(checkEdit({ motif: "", frame: null }), { edit: {} });
  for (const [body, field] of [
    [{ motif: "polka" }, "motif"],
    [{ motif: "Waves" }, "motif"],
    [{ motif: 3 }, "motif"],
    [{ frame: "neon" }, "frame"],
    [{ frame: ["gilt"] }, "frame"],
  ]) {
    assert.deepEqual(checkEdit(body), { error: "invalid_field", field }, JSON.stringify(body));
  }
  // Play-progress unlocks (level, totals, quests) are the editor's word.
  assert.equal(checkEdit({ motif: "scales", frame: "notched" }).error, undefined);
  assert.equal(checkEdit({ motif: "confetti" }).error, undefined);
});

test("a tier or Founder motif, frame or emblem the owner has not met is refused", () => {
  const supporter = cardProgress({ tier: "supporter", badges: [] });
  const patron = cardProgress({ tier: "patron", badges: [] });
  const founder = cardProgress({ tier: "supporter", founder_no: 1 });
  const refused = (body, p) => checkEdit(body, { progress: p });
  assert.deepEqual(refused({ frame: "gilt" }, supporter), { error: "title_refused", field: "locked:gilt" });
  assert.deepEqual(refused({ frame: "gilt" }, patron), { error: "title_refused", field: "locked:gilt" });
  assert.equal(refused({ frame: "gilt" }, founder).error, undefined);
  assert.deepEqual(refused({ motif: "lattice" }, supporter), { error: "title_refused", field: "locked:lattice" });
  assert.equal(refused({ motif: "lattice" }, patron).error, undefined);
  assert.equal(refused({ motif: "rivets" }, supporter).error, undefined);
  // The moving frames open at the Gold step; `patron` is its old id.
  for (const f of ["shimmer", "aurora", "lantern"]) {
    assert.deepEqual(refused({ frame: f }, supporter), { error: "title_refused", field: `locked:${f}` });
    assert.equal(refused({ frame: f }, patron).error, undefined);
  }
  assert.deepEqual(refused({ emblem: "lantern_wave" }, founder), {
    error: "title_refused",
    field: "locked:lantern_wave",
  });
  // The new emblems all unlock by play progress, the editor's word.
  for (const e of ["star", "moon", "book", "headphones", "mic", "compass", "quill"]) {
    assert.equal(refused({ emblem: e }, supporter).error, undefined, e);
  }
  // The doorman leaves the card's tier and Founder number to the aggregator.
  assert.equal(checkEdit({ frame: "gilt", motif: "lattice", background: "founders_night" }).error, undefined);
});

test("the Lighthouse look is worn by a Founder+ card and by no other (polyvox-vrc R-PIY.4)", () => {
  const look = {
    frame: "beacon",
    plate: "beacon",
    emblem: "lantern_wave",
    title: title(["p.quality_role", "w.curious", "w.lighthouse_keeper"]),
  };
  const worn = (card) => {
    const owners = new Map([[hashCode("PV-AAAAAA"), "mei"]]);
    const [c] = applyCardEdits([{ name: "Mei", ...card }], { edits: { [hashCode("PV-AAAAAA")]: look }, owners });
    return Object.keys(look).filter((f) => f in c);
  };
  assert.deepEqual(worn({ band: "gold", founder_no: 1, founder_kind: "founder_plus" }), Object.keys(look));
  for (const kind of ["gift", "founder", undefined]) {
    assert.deepEqual(worn({ band: "diamond", founder_no: 1, founder_kind: kind }), [], String(kind));
  }
  assert.deepEqual(worn({ band: "diamond" }), []);
  // The title no longer says Patron in any language's catalog.
  assert.ok(!/patron/i.test(CARD_FORMS.en.words["w.patron"].t ?? JSON.stringify(CARD_FORMS.en.words["w.patron"])));
});

test("the stats strip is shape-checked against the catalog's limits", () => {
  const good = {
    langs: [
      { code: "es", band: "B1" },
      { code: "zh-Hans", band: "A2.3" },
      { code: "pt-BR", band: "C2" },
    ],
    heard_h: 120,
    spoken_h: 0,
    streak: 10000,
  };
  assert.deepEqual(checkEdit({ stats: good }), { edit: { stats: good } });
  assert.deepEqual(statsShape({ streak: 3 }), { streak: 3 });
  assert.deepEqual(checkEdit({ stats: {} }), { edit: {} });
  assert.deepEqual(checkEdit({ stats: { langs: [] } }), { edit: {} });
  assert.deepEqual(checkEdit({ stats: null }), { edit: {} });
  const bad = [
    "es B1",
    [],
    { heard_h: -1 },
    { heard_h: 1.5 },
    { heard_h: "12" },
    { spoken_h: CARD_CATALOG.stats.hours_max + 1 },
    { streak: CARD_CATALOG.stats.streak_max + 1 },
    { streak: null },
    { level: 30 },
    { langs: "es" },
    { langs: [{ code: "es", band: "B1" }, { code: "fr", band: "A1" }, { code: "de", band: "A1" }, { code: "ja", band: "A1" }] },
    { langs: [{ code: "ES", band: "B1" }] },
    { langs: [{ code: "es", band: "B3" }] },
    { langs: [{ code: "es", band: "b1" }] },
    { langs: [{ code: "es", band: "B1.4" }] },
    { langs: [{ code: "es", band: "B1", name: "Spanish" }] },
    { langs: [{ code: "es" }] },
    { langs: ["es"] },
  ];
  for (const stats of bad) {
    assert.deepEqual(checkEdit({ stats }), { error: "invalid_field", field: "stats" }, JSON.stringify(stats));
  }
});

test("the aggregator carries motif, frame and stats and drops an unearned tier item", () => {
  const records = [
    { name: "Mei", platform: "kofi", month: "2026-08", usd: 5, note: "PV-AAAAAA" },
    { name: "Bo", platform: "kofi", month: "2026-08", usd: 50, note: "PV-BBBBBB" },
  ];
  const wall = buildWall(records);
  const stats = { langs: [{ code: "ja", band: "A2" }], heard_h: 12, streak: 4 };
  const look = { background: "founders_night", motif: "lattice", frame: "shimmer", stats };
  const edits = {
    [hashCode("PV-AAAAAA")]: { ...look, frame: "gilt" },
    [hashCode("PV-BBBBBB")]: look,
  };
  const out = applyCardEdits(wall, { edits, owners: cardCodes(bindCardOwners(records)) });
  const mei = out.find((c) => c.name === "Mei");
  const bo = out.find((c) => c.name === "Bo");
  // Bo is a patron: the patron motif and frame stay; the Founders backdrop drops.
  assert.equal(bo.motif, "lattice");
  assert.equal(bo.frame, "shimmer");
  assert.equal("background" in bo, false);
  assert.deepEqual(bo.stats, stats);
  // Mei is neither: only the stats strip and the earned fields stay.
  assert.equal("motif" in mei, false);
  assert.equal("frame" in mei, false);
  assert.equal("background" in mei, false);
  assert.deepEqual(mei.stats, stats);
  // A free motif and backdrop, and a hand-edited bad stats strip.
  const free = applyCardEdits(wall, {
    edits: { [hashCode("PV-AAAAAA")]: { background: "harbor", motif: "waves", stats: { streak: -3 } } },
    owners: cardCodes(bindCardOwners(records)),
  }).find((c) => c.name === "Mei");
  assert.equal(free.background, "harbor");
  assert.equal(free.motif, "waves");
  assert.equal("stats" in free, false);
});
