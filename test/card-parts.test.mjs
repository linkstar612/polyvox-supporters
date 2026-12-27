// R-POZ.14: the card's new parts.
//
// What this pins: every part the app offers is taken; a part that comes with a
// Supporter Pass needs one that runs today, whatever the card's own band; what a
// season's goal opens is the player's machine's word; one shut sticker comes off
// by itself; the developers' own title opens for nobody else; the app hears
// which codes hold a Founder number without hearing whose they are; and a part
// that comes with a Store theme opens with that theme or with a pass (R-PQT.5).

import { strict as assert } from "node:assert";
import { test } from "node:test";

import { CARD_CATALOG, CARD_FORMS } from "../card-catalog.mjs";
import { CARD_ACCENTS, CARD_PRESETS, cardProgress, checkEdit, lookRefused, openedByPass, themesWorn } from "../card-edit.mjs";
import { isUnlocked } from "../card-titles.mjs";
import { applyCardEdits, founderCodes } from "../cards.mjs";

const TODAY = "2026-12-28";
const kindOf = (list, kind) => CARD_CATALOG[list].filter((x) => x.unlock.kind === kind).map((x) => x.id);
const passTitle = CARD_CATALOG.titles.find((t) => t.clauses.flatMap((c) => c.words).some((w) => kindOf("words", "pass").includes(w)));
// No list offers this one, so it is put together here.
const makerTitle = { clauses: [{ pattern: "p.role_who_act", words: ["w.night_owl", kindOf("words", "pack")[0]] }] };

test("every color, picture, frame, bubble, sticker, icon and title of the catalog is taken", () => {
  let n = 0;
  for (const [field, list] of [
    ["accent", "colors"],
    ["background", "pictures"],
    ["background", "backdrops"],
    ["frame", "frames"],
    ["plate", "plates"],
    ["emblem", "emblems"],
  ]) {
    for (const { id } of CARD_CATALOG[list]) {
      assert.deepEqual(checkEdit({ [field]: id }), { edit: { [field]: id } }, `${field} ${id}`);
      n += 1;
    }
  }
  for (const { id } of CARD_CATALOG.stamps) assert.deepEqual(checkEdit({ stamps: [id] }), { edit: { stamps: [id] } }, id);
  for (const { id, clauses, join } of CARD_CATALOG.titles) assert.equal(checkEdit({ title: join ? { clauses, join } : { clauses } }).error, undefined, id);
  assert.ok(n > 170, String(n));
  assert.deepEqual(checkEdit({ background: "red_fujisan" }), { error: "invalid_field", field: "background" });
  assert.deepEqual(checkEdit({ accent: "constructor" }), { error: "invalid_field", field: "accent" });
});

test("an app from before the colors still gets the nine it can draw, with the catalog's hex", () => {
  assert.equal(CARD_PRESETS.accents.length, 9);
  for (const { id, color } of CARD_ACCENTS) assert.equal(CARD_CATALOG.colors.find((c) => c.id === id)?.hex, color, id);
  assert.equal(CARD_PRESETS.backgrounds.length, CARD_CATALOG.backdrops.length);
});

test("a part of the pass needs a pass, and a band alone does not open it", () => {
  const [frame] = kindOf("frames", "pass");
  const [plate] = kindOf("plates", "pass");
  for (const look of [{ frame }, { plate }, { stamps: kindOf("stamps", "pass") }, { title: { clauses: passTitle.clauses } }]) {
    assert.match(lookRefused(look, cardProgress({ band: "diamond" })), /^locked:/, JSON.stringify(look));
    assert.equal(lookRefused(look, cardProgress({ band: "bronze" }, { pass: true })), null, JSON.stringify(look));
  }
});

test("a season's goal is the machine's word, and counted only for its own season", () => {
  const [picture] = CARD_CATALOG.pictures.filter((p) => p.unlock.kind === "season_total");
  assert.equal(lookRefused({ background: picture.id }, cardProgress({ band: "bronze" })), null);
  const { season, key, at } = picture.unlock;
  assert.equal(isUnlocked(picture.unlock, { seasonTotals: { [season]: { [key]: at } } }), true);
  assert.equal(isUnlocked(picture.unlock, { seasonTotals: { [season]: { [key]: at - 1 } } }), false);
  assert.equal(isUnlocked(picture.unlock, { totals: { [key]: 1e6 } }), false, "what was done before the season does not count");
});

/** One gift card and its saved edit, on the wall as the run of TODAY draws it. */
const onWall = (edit, card = {}, pass) =>
  applyCardEdits([{ name: "Mika", tier: "supporter", band: "silver", badges: [], ...card }], {
    edits: { h1: { ...edit, at: "2026-12-26T00:00:00Z", ...(pass ? { pass } : {}) } },
    owners: new Map([["h1", "mika"]]),
    today: TODAY,
  })[0];

test("the wall wears a pass's parts while it runs and drops them by themselves after", () => {
  const [frame] = kindOf("frames", "pass");
  const [bear] = kindOf("stamps", "pass");
  const edit = { accent: "coral", background: "red_fuji", frame, stamps: ["fire", bear], title: { clauses: passTitle.clauses } };
  const live = onWall(edit, {}, { level: "silver", until: "2027-01-20", since: "2026-12" });
  assert.deepEqual([live.accent, live.background, live.frame, live.stamps], ["coral", "red_fuji", frame, ["fire", bear]]);
  assert.ok(live.title);
  const ended = onWall(edit, {}, { level: "silver", until: "2026-12-20", since: "2026-11" });
  assert.deepEqual([ended.accent, ended.background, ended.frame, ended.stamps, ended.title], ["coral", "red_fuji", undefined, ["fire"], undefined]);
});

const MOTH = "pack-papillon-de-nuit";
const mothEdit = () => {
  const words = kindOf("words", "theme");
  const title = CARD_CATALOG.titles.find((t) => t.clauses.flatMap((c) => c.words).some((w) => words.includes(w)));
  return checkEdit({ background: kindOf("pictures", "theme")[0], frame: kindOf("frames", "theme")[0], stamps: ["fire", kindOf("stamps", "theme")[0]], title: { clauses: title.clauses } }).edit;
};

test("a part of a theme opens with the theme or a pass, and a band alone does not open it", () => {
  const edit = mothEdit();
  assert.deepEqual(themesWorn(edit), [MOTH]);
  assert.deepEqual([themesWorn({ background: "red_fuji", stamps: ["fire"] }), themesWorn()], [[], []]);
  for (const look of [{ background: edit.background }, { frame: edit.frame }, { stamps: [edit.stamps[1]] }, { title: edit.title }]) {
    assert.match(lookRefused(look, cardProgress({ band: "diamond" })), /^locked:/, JSON.stringify(look));
    assert.equal(lookRefused(look, cardProgress({ band: "bronze" }, { themes: [MOTH] })), null, JSON.stringify(look));
    assert.equal(lookRefused(look, cardProgress({ band: "bronze" }, { pass: true })), null, JSON.stringify(look));
  }
  // What the theme opened stays when a pass ends, so the answer does not name it.
  assert.deepEqual(openedByPass(edit, "bronze", "silver"), ["background", "frame", "stamps", "title"]);
  assert.deepEqual(openedByPass(edit, "bronze", "silver", [MOTH]), []);
});

test("the wall wears a theme's parts with no last day, and only for a theme the doorman saw", () => {
  const edit = mothEdit();
  const card = onWall({ ...edit, themes: [MOTH] });
  assert.deepEqual([card.background, card.frame, card.stamps, card.title], [edit.background, edit.frame, edit.stamps, edit.title]);
  assert.ok(!JSON.stringify(card).includes(MOTH), "the wall does not say what somebody bought");
  for (const themes of [undefined, [], ["pack-phosphor"], MOTH, [7]]) {
    const bare = onWall({ ...edit, themes });
    assert.deepEqual([bare.background, bare.frame, bare.stamps, bare.title], [undefined, undefined, ["fire"], undefined], String(themes));
  }
});

test("nobody else wears the developers' own title", () => {
  assert.equal(checkEdit({ title: { clauses: makerTitle.clauses } }).error, undefined, "the doorman does not know yet whose it is");
  const card = onWall({ title: { clauses: makerTitle.clauses }, background: "red_fuji" }, { band: "diamond", founder_no: 3 });
  assert.deepEqual([card.title, card.background], [undefined, "red_fuji"]);
});

test("the answer names what only the pass opened, on a card whose band is higher too", () => {
  const [frame] = kindOf("frames", "pass");
  const [bear] = kindOf("stamps", "pass");
  const edit = checkEdit({ frame, stamps: ["founder", bear], plate: "slate", accent: "sky" }).edit;
  assert.deepEqual(openedByPass(edit, "bronze", "silver"), ["frame", "stamps"]);
  assert.deepEqual(openedByPass(edit, "gold", "gold"), ["frame", "stamps"]);
  assert.deepEqual(openedByPass({ frame: "shimmer" }, "bronze", "gold"), ["frame"]);
  assert.deepEqual(openedByPass({ frame: "shimmer" }, "gold", "gold"), [], "the card's own band opens it");
});

test("the app hears which codes hold a number, and no name", () => {
  const owners = new Map([["h2", "mika"], ["h1", "sora"], ["h3", "nobody"]]);
  const wall = [{ name: "Mika", founder_no: 4 }, { name: "Sora" }, { name: "SORA", founder_no: 9 }];
  assert.deepEqual(founderCodes(owners, wall), ["h1", "h2"]);
  assert.deepEqual(founderCodes(), []);
});

test("the copy carries the words of a title and none of the app's other texts", () => {
  for (const [locale, forms] of Object.entries(CARD_FORMS)) {
    assert.deepEqual([forms.names, forms.goals, forms.goals_one], [undefined, undefined, undefined], locale);
    assert.ok(Object.keys(forms.words).length >= CARD_CATALOG.words.length, locale);
  }
});
