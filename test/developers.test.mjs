// R-PKT.3: the people who make Polyvox have every perk and a card of their own.
//
// What this pins: only a code hash the owner listed counts as a developer; a
// developer has no card until they save one; every look item is open to them
// whatever band the card wears; the band is theirs to pick and nobody else's;
// and none of it touches a supporter's card, place, number or total.

import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { bindCardOwners } from "../card-owners.mjs";
import { CARD_CATALOG } from "../card-catalog.mjs";
import { applyCardEdits, buildWall, cardCodes, developerCards, hashCode, readDevelopers } from "../cards.mjs";
import { canonicalBodyOfSigned, codeHash, donationCode, handleCard } from "../worker/card-route.js";

const DEV = hashCode("PV-DEVDEV");
const DEV2 = hashCode("PV-DEVTWO");
const listed = [{ name: "Polyvox", codes: [DEV, DEV2] }];

test("a developer is a name and the hashes of their installs, and nothing else", () => {
  assert.deepEqual(readDevelopers(listed), listed);
  assert.deepEqual(readDevelopers(undefined), []);
  assert.deepEqual(readDevelopers({ name: "x" }), []);
  // No name, no code, a code that is not a hash, and one listed twice.
  assert.deepEqual(readDevelopers([{ codes: [DEV] }, { name: "A" }, { name: "B", codes: ["PV-DEVDEV"] }]), []);
  assert.deepEqual(
    readDevelopers([
      { name: "A", codes: [DEV.toUpperCase()] },
      { name: "B", codes: [DEV, DEV2] },
    ]),
    [
      { name: "A", codes: [DEV] },
      { name: "B", codes: [DEV2] },
    ],
  );
});

test("no card until one is saved, and none again once it is cleared", () => {
  assert.deepEqual(developerCards(listed, { edits: {} }), []);
  assert.deepEqual(developerCards(listed, { edits: { [DEV]: { at: "2026-12-22T00:00:00Z" } } }), []);
  const [card] = developerCards(listed, { edits: { [DEV]: { tagline: "hi", at: "2026-12-22T00:00:00Z" } } });
  assert.deepEqual(card, { name: "Polyvox", developer: true, band: "diamond", tagline: "hi" });
  // The owner can take it off like any other edit.
  const edits = { [DEV]: { tagline: "hi", at: "2026-12-22T00:00:00Z" } };
  assert.deepEqual(developerCards(listed, { edits, reverts: ["polyvox"] }), []);
  assert.deepEqual(developerCards(listed, { edits, reverts: [DEV] }), []);
});

test("the card made for who makes Polyvox stands until they save one, and not after they clear it", () => {
  const maker = CARD_CATALOG.maker;
  const [who] = readDevelopers([{ name: "Polyvox", codes: [DEV], card: "maker" }]);
  const [card] = developerCards([who], { edits: {} });
  assert.deepEqual(card, {
    name: maker.name,
    developer: true,
    band: "diamond",
    accent: maker.accent,
    background: maker.background,
    frame: maker.frame,
    plate: maker.plate,
    title: maker.title,
    turn: maker.turn,
    hover: maker.hover,
    socials: [
      { platform: "x", handle: "getpolyvox", url: "https://x.com/getpolyvox" },
      { platform: "booth", handle: "polyvox", url: "https://polyvox.booth.pm/" },
    ],
    link: maker.link,
  });
  const own = { [DEV]: { tagline: "hi", at: "2026-12-26T00:00:00Z" } };
  assert.deepEqual(developerCards([who], { edits: own }), [{ name: "Polyvox", developer: true, band: "diamond", tagline: "hi" }]);
  assert.deepEqual(developerCards([who], { edits: { [DEV]: { at: "2026-12-26T00:00:00Z" } } }), [], "cleared");
  assert.deepEqual(developerCards([who], { reverts: ["polyvox"] }), []);
  assert.deepEqual(readDevelopers([{ name: "A", codes: [DEV2], card: { name: "x" } }]), [{ name: "A", codes: [DEV2] }]);
});

test("the owner's own list has that card", () => {
  const { developers } = JSON.parse(readFileSync(new URL("../overrides.json", import.meta.url), "utf8"));
  assert.equal(developerCards(readDevelopers(developers))[0]?.name, "getpolyvox");
});

test("every item is open to a developer, whatever band the card wears", () => {
  const edits = {
    [DEV]: {
      name: "The Maker",
      band: "silver",
      background: "founders_night",
      motif: "lattice",
      frame: "aurora",
      accent_hex: "#123456",
      stamps: ["founder"],
      socials: [{ platform: "x", handle: "maker" }],
      adult: true,
      title: { clauses: [{ pattern: "p.quality_role", words: ["w.founding", "w.lantern_bearer"] }] },
      at: "2026-12-22T00:00:00Z",
    },
  };
  const [card] = developerCards(listed, { edits });
  assert.equal(card.name, "The Maker");
  assert.equal(card.band, "silver");
  assert.equal(card.background, "founders_night");
  assert.equal(card.motif, "lattice");
  assert.equal(card.frame, "aurora");
  assert.equal(card.accent_hex, "#123456");
  assert.deepEqual(card.stamps, ["founder"]);
  assert.deepEqual(card.socials, [{ platform: "x", handle: "maker", url: "https://x.com/maker" }]);
  assert.equal(card.title.clauses.length, 1);
  // A made-up band falls back to the top one, and a made-up item is dropped.
  const [odd] = developerCards(listed, { edits: { [DEV]: { band: "mythic", frame: "neon", tagline: "x" } } });
  assert.deepEqual(odd, { name: "Polyvox", developer: true, band: "diamond", tagline: "x" });
});

test("several installs share one card, and the latest edit is the card", () => {
  const edits = {
    [DEV]: { tagline: "old", at: "2026-12-20T00:00:00Z" },
    [DEV2]: { tagline: "new", at: "2026-12-22T00:00:00Z" },
  };
  const cards = developerCards(listed, { edits });
  assert.equal(cards.length, 1);
  assert.equal(cards[0].tagline, "new");
});

test("a developer never wears a supporter's name", () => {
  const edits = { [DEV]: { name: "Mei", at: "2026-12-22T00:00:00Z" } };
  assert.equal(developerCards(listed, { edits, taken: ["mei"] })[0].name, "Polyvox");
});

test("a supporter's edit never sets their band", () => {
  const records = [{ name: "Mei", platform: "kofi", month: "2026-08", usd: 5, note: "PV-AAAAAA" }];
  const wall = buildWall(records);
  const edits = { [hashCode("PV-AAAAAA")]: { band: "diamond", tagline: "hi" } };
  const [mei] = applyCardEdits(wall, { edits, owners: cardCodes(bindCardOwners(records)) });
  assert.equal(mei.band, "bronze");
  assert.equal(mei.tagline, "hi");
});

// --- The doorman ---------------------------------------------------------------

const ENV = { GH_TOKEN: "gh", GH_REPO: "owner/repo" };
const NOW = Date.parse("2026-12-22T12:00:00Z");
const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
const KEYS = [new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey))];

async function licenseText() {
  const signed = {
    licensee: "auto-2026-12-01",
    issued_at: "2026-12-01",
    hwid_hash: "0123456789abcdef0123",
    expires_at: null,
    role: "",
  };
  const msg = new TextEncoder().encode(JSON.stringify(canonicalBodyOfSigned(signed)));
  const sig = new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, pair.privateKey, msg));
  return JSON.stringify({ ...signed, signature: btoa(String.fromCharCode(...sig)) });
}

async function post(body, manifest) {
  const files = new Map([["manifest.json", JSON.stringify(manifest)]]);
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const path = new URL(url).pathname.replace("/repos/owner/repo/contents/", "");
    if ((init.method ?? "GET") === "PUT") {
      files.set(path, Buffer.from(JSON.parse(init.body).content, "base64").toString("utf8"));
      return new Response("{}", { status: 200 });
    }
    if (!files.has(path)) return new Response("{}", { status: 404 });
    return Response.json({ content: Buffer.from(files.get(path)).toString("base64"), sha: "s" });
  };
  try {
    const res = await handleCard(
      new Request("https://doorman.example/card", { method: "POST", body: JSON.stringify(body) }),
      ENV,
      { now: NOW, keys: KEYS },
    );
    const saved = files.get("card-edits.json");
    return { status: res.status, body: await res.json(), edits: saved ? JSON.parse(saved).edits : null };
  } finally {
    globalThis.fetch = real;
  }
}

test("the doorman takes a developer's band and every perk", async () => {
  const license = await licenseText();
  const key = await codeHash(await donationCode(license));
  const manifest = { card_codes: [key], developer_codes: [key], card_ladder: { [key]: "diamond" } };
  const r = await post({ license, band: "gold", frame: "aurora", accent_hex: "#123456" }, manifest);
  assert.equal(r.status, 200);
  assert.equal(r.edits[key].band, "gold");
  assert.equal(r.edits[key].frame, "aurora");
});

test("the doorman refuses a band from anybody else and writes nothing", async () => {
  const license = await licenseText();
  const key = await codeHash(await donationCode(license));
  const manifest = { card_codes: [key], developer_codes: [DEV], card_ladder: { [key]: "diamond" } };
  const r = await post({ license, band: "gold" }, manifest);
  assert.equal(r.status, 403);
  assert.deepEqual(r.body, { error: "invalid_field", field: "band" });
  assert.equal(r.edits, null);
  // A band that is not one is refused before the license is read.
  assert.deepEqual((await post({ license: "x", band: "mythic" }, manifest)).body, { error: "invalid_field", field: "band" });
});
