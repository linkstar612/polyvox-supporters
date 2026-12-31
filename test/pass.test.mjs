// R-PIY.8: a live Supporter Pass opens the looks its level promises, on the
// doorman (worker/card-route.js) and on the wall (cards.mjs), and stops when
// it ends. The fake GitHub holds manifest.json and card-edits.json.

import { strict as assert } from "node:assert";
import { test } from "node:test";

import { CARD_EDIT_INTERVAL_S } from "../card-edit.mjs";
import { applyCardEdits, passCards } from "../cards.mjs";
import { livePass, machineCodeOf, readPass, readThemes } from "../pass.mjs";
import { canonicalBodyOfSigned, codeHash, donationCode, handleCard } from "../worker/card-route.js";

const NOW = Date.parse("2026-12-23T12:00:00Z");
const LATER = NOW + CARD_EDIT_INTERVAL_S * 1000;
const HWID = "0123456789abcdef0123456789abcdef";

const makeKey = async () => {
  const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  return { sign: pair.privateKey, raw: new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)) };
};
const [appKey, passKey, strangerKey] = [await makeKey(), await makeKey(), await makeKey()];
const b64 = (bytes) => Buffer.from(bytes).toString("base64");
const signWith = async (key, bytes) => b64(new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, key.sign, bytes)));

/** The app license on this machine's disk, and its card's key. */
async function appLicense() {
  const signed = { licensee: "auto-2026-12-01", issued_at: "2026-12-01", hwid_hash: HWID, expires_at: null, role: "" };
  const signature = await signWith(appKey, new TextEncoder().encode(JSON.stringify(canonicalBodyOfSigned(signed))));
  const text = JSON.stringify({ ...signed, signature });
  return { text, key: await codeHash(await donationCode(text)) };
}

/** A pass license as `worker/usage-gateway/src/pack-license.js` signs one. */
async function passText(over = {}, key = passKey) {
  const body = {
    v: 1,
    source: "stripe",
    order: "membership:sub_test:2027-01-20",
    issued_at: "2026-12-20",
    machine: "0123-4567-89AB",
    items: [],
    subscription: "supporter",
    until: "2027-01-20",
    level: 2,
    ...over,
  };
  const payload = Buffer.from(JSON.stringify(body), "utf8");
  return `PVP1.${b64(payload)}.${await signWith(key, Buffer.concat([Buffer.from("polyvox-pack-license-v1\0"), payload]))}`;
}

const APP = await appLicense();
const LOOK = { name: "Mina", frame: "aurora", accent_hex: "#3a7bd5" };

function wallRepo({ manifest = {}, edits = {} } = {}) {
  const files = new Map([
    ["manifest.json", JSON.stringify(manifest)],
    ["card-edits.json", JSON.stringify({ edits })],
  ]);
  return {
    stored: () => JSON.parse(files.get("card-edits.json")).edits[APP.key],
    puts: 0,
    async fetch(url, init = {}) {
      const path = new URL(url).pathname.split("/contents/")[1];
      if (init.method === "PUT") {
        this.puts += 1;
        files.set(path, Buffer.from(JSON.parse(init.body).content, "base64").toString("utf8"));
        return Response.json({});
      }
      return Response.json({ content: Buffer.from(files.get(path), "utf8").toString("base64"), sha: "s" });
    },
  };
}

async function post(repo, body, now = NOW) {
  const real = globalThis.fetch;
  globalThis.fetch = (...a) => repo.fetch(...a);
  try {
    const request = new Request("https://doorman.example/card", { method: "POST", body: JSON.stringify({ license: APP.text, ...body }) });
    const res = await handleCard(request, { GH_TOKEN: "t", GH_REPO: "o/r" }, { now, keys: [appKey.raw], passKeys: [passKey.raw] });
    return { status: res.status, body: await res.json() };
  } finally {
    globalThis.fetch = real;
  }
}

test("a live Gold pass opens the moving frame and the custom accent, and nothing opens without it", async () => {
  // Somebody who gave a dollar: a Bronze card.
  const bronze = { manifest: { card_codes: [APP.key] } };
  const pass = await passText();
  const repo = wallRepo(bronze);
  assert.equal((await post(repo, { ...LOOK, pass })).status, 200);
  assert.equal(repo.stored().frame, "aurora");
  assert.deepEqual(repo.stored().pass, { level: "gold", until: "2027-01-20", since: "2026-12", at: new Date(NOW).toISOString() });
  assert.ok(!JSON.stringify(repo.stored()).includes("PVP1."), "the license is dropped with the request");

  const refused = await post(wallRepo(bronze), LOOK);
  assert.deepEqual([refused.status, refused.body], [403, { error: "tier_required", field: "frame", need: "gold" }]);
  // The same person having given nothing at all.
  assert.equal((await post(wallRepo(), { ...LOOK, pass })).status, 200);
  assert.deepEqual((await post(wallRepo(), LOOK)).body, { error: "no_card" });
});

test("the answer names the looks only the pass opened, and no other", async () => {
  const pass = await passText();
  const links = { socials: [{ platform: "x", handle: "mina" }], adult: true };
  // `w.patron` is the Gold Supporter title's word; the others need no pass.
  const title = { clauses: [{ pattern: "p.quality_role", words: ["w.curious", "w.patron"] }] };
  const body = { ...LOOK, ...links, title, background: "harbor", motif: "waves", pass };
  const bronze = await post(wallRepo({ manifest: { card_codes: [APP.key] } }), body);
  assert.deepEqual(bronze.body.by_pass, ["frame", "socials", "title"]);
  const silver = await post(wallRepo({ manifest: { card_codes: [APP.key], card_ladder: { [APP.key]: "silver" } } }), body);
  assert.deepEqual(silver.body.by_pass, ["frame", "title"]);
  const gold = await post(wallRepo({ manifest: { card_codes: [APP.key], card_ladder: { [APP.key]: "gold" } } }), body);
  assert.deepEqual([gold.status, gold.body.by_pass], [200, undefined], "gifts opened all of it");
});

test("a Silver pass opens the links and not the frame", async () => {
  const pass = await passText({ level: 1 });
  const links = { name: "Mina", socials: [{ platform: "x", handle: "mina" }], adult: true };
  assert.equal((await post(wallRepo(), { ...links, pass })).status, 200);
  assert.equal((await post(wallRepo(), { ...LOOK, pass })).body.error, "tier_required");
});

test("a pass opens nothing when it ended, is another machine's, is forged or has no level", async () => {
  for (const [why, pass] of [
    ["ended yesterday", await passText({ until: "2026-12-22" })],
    ["another machine", await passText({ machine: "FFFF-4567-89AB" })],
    ["another key", await passText({}, strangerKey)],
    ["no level", await passText({ level: 0 })],
    ["a pack, not a pass", await passText({ subscription: "", items: ["pack-phosphor"] })],
    ["not a license", "PVP1.e30.e30"],
    ["not text", 7],
  ]) {
    assert.deepEqual((await post(wallRepo(), { ...LOOK, pass })).body, { error: "no_card" }, why);
  }
  const lastDay = await passText({ until: "2026-12-23" });
  assert.equal((await post(wallRepo(), { ...LOOK, pass: lastDay })).status, 200, "its last day still counts");
});

const MOTH = "pack-papillon-de-nuit";
/** A theme's license, as the payment server signs one (pack-license.js `packLicenseBody`). */
const themeText = (over = {}, key) => passText({ order: "pi_test", items: [MOTH], subscription: undefined, until: undefined, level: undefined, ...over }, key);

test("a theme's license opens its card parts, and the card keeps the theme's id and nothing else", async () => {
  const look = { name: "Mina", background: "papillon_de_nuit", frame: "moth_wing", plate: "eclipse" };
  const mine = { manifest: { card_codes: [APP.key] } };
  const repo = wallRepo(mine);
  const saved = await post(repo, { ...look, themes: [await themeText()] });
  assert.deepEqual([saved.status, saved.body.by_pass], [200, undefined]);
  assert.deepEqual(repo.stored().themes, [MOTH]);
  assert.ok(!JSON.stringify(repo.stored()).includes("PVP1."), "the license is dropped with the request");
  // A pass beside it opens nothing the theme had not opened, and its end leaves the theme's id.
  const pass = await passText({ level: 1 });
  const both = await post(wallRepo(mine), { ...look, pass, themes: [await themeText()] });
  assert.deepEqual([both.status, both.body.by_pass, both.body.edit.themes], [200, [], [MOTH]]);
  assert.deepEqual((await post(repo, { renew: true }, LATER)).body.edit.themes, [MOTH]);
  // Nothing of it is kept for a card that wears none of its parts, and a theme alone is no place on the wall.
  const plain = await post(wallRepo(mine), { name: "Mina", background: "red_fuji", themes: [await themeText()] });
  assert.deepEqual([plain.status, plain.body.edit.themes], [200, undefined]);
  assert.deepEqual((await post(wallRepo(), { ...look, themes: [await themeText()] })).body, { error: "no_card" });
});

test("a theme's license counts for the machine it was bought on, and a bundle for what is in it", async () => {
  const read = (...texts) => readThemes(texts, { hwidHash: HWID, keys: [passKey.raw] });
  assert.deepEqual(await read(await themeText()), [MOTH]);
  assert.deepEqual(await read(await themeText({ items: ["pack-phosphor", "bundle-everything"] }), await themeText()), [MOTH]);
  for (const [why, text] of [
    ["another machine", await themeText({ machine: "FFFF-4567-89AB" })],
    ["another key", await themeText({}, strangerKey)],
    ["a device that only borrows it", await themeText({ v: 2, lease: "2027-01-20" })],
    ["another theme", await themeText({ items: ["pack-phosphor"] })],
    ["another bundle", await themeText({ items: ["bundle-retro-desktop", "constructor"] })],
    ["not a list of items", await themeText({ items: MOTH })],
    ["a pass", await passText()],
    ["not a license", "PVP1.e30.e30"],
    ["not text", 7],
  ]) {
    assert.deepEqual(await read(text), [], why);
  }
  for (const texts of [undefined, null, "PVP1.", {}, [], Array(9).fill("x")]) assert.deepEqual(await readThemes(texts, { hwidHash: HWID, keys: [passKey.raw] }), []);
  assert.deepEqual(await read(...Array(8).fill("x"), await themeText()), [], "eight at most, so a request cannot ask for endless checks");
});

test("a card with no gift behind it needs a name nobody on the wall wears", async () => {
  const pass = await passText();
  const manifest = { supporters: [{ name: "Aki" }], testers: [{ name: "Bo" }] };
  for (const [name, error] of [["", "name_needed"], ["aki", "name_taken"], [" BO ", "name_taken"]]) {
    assert.deepEqual((await post(wallRepo({ manifest }), { ...LOOK, name, pass })).body, { error });
  }
  // Its own name, on its own card, is not somebody else's.
  const own = { manifest: { supporters: [{ name: "Mina" }], pass_codes: [APP.key] }, edits: { [APP.key]: { name: "Mina", at: "2026-12-01T00:00:00Z" } } };
  assert.equal((await post(wallRepo(own), { ...LOOK, pass })).status, 200);
});

test("a refunded Gold pass beside a live Silver one leaves the Silver one", async () => {
  const repo = wallRepo();
  await post(repo, { ...LOOK, pass: await passText() });
  await post(repo, { renew: true, pass: await passText({ level: 1, until: "2027-01-10" }) }, LATER);
  assert.deepEqual([repo.stored().pass.level, repo.stored().pass.until], ["silver", "2027-01-10"]);
});

test("a renewal moves the last day, a refund takes the pass off, and neither touches the card", async () => {
  const repo = wallRepo();
  await post(repo, { ...LOOK, pass: await passText() });
  const before = repo.stored();
  const same = await post(repo, { renew: true, pass: await passText() }, LATER);
  assert.deepEqual([same.status, repo.puts], [200, 1], "nothing new to write");

  const next = await passText({ until: "2027-02-20" });
  assert.equal((await post(repo, { renew: true, pass: next })).body.error, "rate_limited");
  await post(repo, { renew: true, pass: next }, LATER);
  assert.deepEqual({ ...repo.stored(), pass: 0 }, { ...before, pass: 0 }, "the card and its edit time stay");
  assert.deepEqual([repo.stored().pass.until, repo.stored().pass.since], ["2027-02-20", "2026-12"]);

  await post(repo, { renew: true }, LATER + CARD_EDIT_INTERVAL_S * 1000);
  assert.equal(repo.stored().pass, undefined);
  assert.equal(repo.stored().frame, "aurora", "the wall drops it, not the doorman");
  const puts = repo.puts;
  await post(repo, { renew: true }, LATER * 2);
  assert.equal(repo.puts, puts);
});

test("the look goes when the pass ends, and the card it opened stays", () => {
  const h = "a".repeat(64);
  const edits = { [h]: { ...LOOK, at: "2026-12-23T12:00:00Z", pass: { level: "gold", until: "2027-01-20", since: "2026-12" } } };
  const wall = (today) => {
    const [{ hash, card }] = passCards(edits, { cards: [{ name: "Aki" }] });
    return applyCardEdits([card], { edits, owners: new Map([[hash, "mina"]]), today })[0];
  };
  const live = wall("2027-01-20");
  assert.deepEqual([live.frame, live.accent_hex, live.band, live.place], ["aurora", "#3a7bd5", "bronze", 2]);
  const ended = wall("2027-01-21");
  assert.deepEqual([ended.name, ended.frame, ended.accent_hex, ended.since], ["Mina", undefined, "#3a7bd5", "2026-12"]);
});

test("a giver's own band still counts beside a pass, and after it", () => {
  const h = "b".repeat(64);
  const owners = new Map([[h, "aki"]]);
  const edits = { [h]: { frame: "aurora", pass: { level: "silver", until: "2027-01-20" } } };
  const card = (band, today) => applyCardEdits([{ name: "Aki", band }], { edits, owners, today })[0].frame;
  assert.equal(card("gold", "2026-12-23"), "aurora");
  assert.equal(card("gold", "2028-01-01"), "aurora");
  assert.equal(card("bronze", "2026-12-23"), undefined);
});

test("only a saved card from a pass is added: no giver, developer, taken name, reverted or cleared card", () => {
  const pass = { level: "gold", until: "2027-01-20", since: "2026-12" };
  const edits = {
    giver: { name: "G", pass },
    dev: { name: "D", pass },
    taken: { name: "aki", pass },
    struck: { name: "S", pass },
    badname: { name: "Rude", pass },
    cleared: { at: "2026-12-23T12:00:00Z" },
    gifted: { name: "No pass" },
    unnamed: { accent: "sky", pass },
    first: { name: "Mina", pass },
    twin: { name: "MINA", pass: { ...pass, since: "2027-01" } },
  };
  const out = passCards(edits, { owners: new Map([["giver", "g"]]), skip: ["dev"], cards: [{ name: "Aki" }], reverts: ["struck", "rude"] });
  assert.deepEqual(out.map((p) => p.hash), ["first"]);
});

test("the pass helpers read days and levels plainly", async () => {
  assert.equal(machineCodeOf(HWID), "0123-4567-89AB");
  assert.equal(machineCodeOf("0123-4567-89ab"), "0123-4567-89AB");
  assert.equal(machineCodeOf("transferable"), null);
  assert.equal(await readPass(undefined, { hwidHash: HWID, now: NOW, keys: [passKey.raw] }), null);
  assert.equal(livePass({ level: "gold", until: "soon" }, "2026-12-23"), null);
  assert.equal(livePass({ level: "crown", until: "2027-01-20" }, "2026-12-23"), null);
});
