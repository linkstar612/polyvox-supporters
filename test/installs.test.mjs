// installs.mjs (polyvox-vrc R-PQB.3): a supporter keeps their card, trophies
// and Founder number when the app's license is renewed, which gives the same
// install another donation code every week.

import { strict as assert } from "node:assert";
import { test } from "node:test";

import { hashOfLicense, hashOfPc, linkCode } from "../card-link.mjs";
import { bindCardOwners } from "../card-owners.mjs";
import { applyCardEdits, buildUnlocks, buildWall, cardCodes, codeOwns, hashCode, ladderByCode, passCards } from "../cards.mjs";
import { askMint, editsByInstall, installs, readNow, withInstall } from "../installs.mjs";
import { codeHash, donationCode, handleCard, installHash } from "../worker/card-route.js";

const h = (code) => hashCode(`PV-${code}`);
const [WEEK1, WEEK2, WEEK3, INSTALL] = [h("AAAAAA"), h("BBBBBB"), h("CCCCCC"), h("INSTALL")];
const [OTHER, OTHER_NOW] = [h("MMMMMM"), h("NNNNNN")];
const RECORDS = [
  { name: "Mei", platform: "stripe", month: "2026-09", usd: 25, client_reference_id: "PV-AAAAAA", first_of_month: true },
  { name: "Lin", platform: "stripe", month: "2026-10", usd: 5, client_reference_id: "PV-MMMMMM" },
];
const now = { [WEEK1]: { code: WEEK3, install: INSTALL }, [OTHER]: { code: OTHER_NOW, install: null } };
const binding = { ...bindCardOwners(RECORDS), now };

test("every code of one install carries its card, and nobody else's", () => {
  const codes = cardCodes(binding);
  for (const hash of [WEEK1, WEEK3, INSTALL]) assert.equal(codes.get(hash), "mei");
  for (const hash of [OTHER, OTHER_NOW]) assert.equal(codes.get(hash), "lin");
  assert.equal(codes.get(WEEK2), undefined, "a code the mint did not name is nobody's");
  assert.equal(codeOwns(binding, "Mei", WEEK3), true);
  assert.equal(codeOwns(binding, "Lin", WEEK3), false);
});

test("trophies and the band go with the install", () => {
  const wall = buildWall(RECORDS, {});
  const unlocks = buildUnlocks(RECORDS, wall, binding);
  assert.ok(unlocks[WEEK1].includes("first_of_month"));
  assert.deepEqual(unlocks[WEEK3], unlocks[WEEK1]);
  assert.deepEqual(unlocks[INSTALL], unlocks[WEEK1]);
  assert.ok(!unlocks[OTHER_NOW].includes("first_of_month"));
  const ladder = ladderByCode(cardCodes(binding), [{ name: "Mei", band: "silver" }]);
  assert.deepEqual(Object.keys(ladder).sort(), [WEEK1, WEEK3, INSTALL].sort());
});

test("a second payment with a later code is the same person", () => {
  const again = { ...binding, now: { ...now, [WEEK2]: { code: WEEK3, install: INSTALL } } };
  assert.equal(codeOwns(again, "Mei", WEEK2), true);
});

test("an install tied to two cards edits neither", () => {
  const both = { owners: { mei: WEEK1 }, approved: { lin: [WEEK3] }, now };
  assert.equal(cardCodes(both).size, 0);
});

test("the newest edit is the card, whatever its hash", () => {
  const wall = buildWall(RECORDS, {});
  const worn = (edits) => applyCardEdits(wall, { edits, owners: cardCodes(binding) }).find((c) => c.name === "Mei").tagline;
  assert.equal(worn({ [WEEK1]: { tagline: "old", at: "2026-12-01T00:00:00Z" }, [WEEK3]: { tagline: "new", at: "2026-12-20T00:00:00Z" } }), "new");
  assert.equal(worn({ [WEEK1]: { tagline: "new", at: "2026-12-20T00:00:00Z" }, [WEEK3]: { tagline: "old", at: "2026-12-01T00:00:00Z" } }), "new");
});

test("one install has one stored edit, and the doorman is told where it is", () => {
  const { edits, alias } = editsByInstall({ [WEEK1]: { tagline: "old", at: "2026-12-01" }, [WEEK3]: { tagline: "new", at: "2026-12-20" }, x: { at: "1" } }, now);
  assert.deepEqual(Object.keys(edits).sort(), [WEEK3, "x"].sort());
  assert.deepEqual(alias, Object.fromEntries([[WEEK1, WEEK3], [INSTALL, WEEK3], [OTHER_NOW, OTHER]].sort(([a], [b]) => a.localeCompare(b))));
  // Nothing saved yet: a known code, so the first edit has a place to go.
  assert.equal(editsByInstall({}, now).alias[WEEK3], WEEK1);
});

test("somebody with only a pass stays one card after a renewal", () => {
  const pass = (since) => ({ level: "gold", until: "2027-06-01", since });
  const saved = { [WEEK1]: { name: "Pia", at: "2026-12-01", pass: pass("2026-11") }, [WEEK3]: { name: "Pia P", at: "2026-12-20", pass: pass("2026-12") } };
  const { edits } = editsByInstall(saved, now);
  const cards = passCards(edits, {});
  assert.equal(cards.length, 1);
  assert.equal(cards[0].card.name, "Pia P");
  assert.equal(cards[0].card.since, "2026-11");
  assert.deepEqual(withInstall([cards[0].hash], now).sort(), [WEEK1, WEEK3, INSTALL].sort());
});

const mintSaying = (answers, seen = []) => async (url, init) => {
  const { codes } = JSON.parse(init.body);
  seen.push({ url, count: codes.length, auth: init.headers.authorization });
  return Response.json({ now: Object.fromEntries(codes.map((c) => [c, answers[c] ?? null])) });
};

test("the mint is asked about hashes only, a few at a time, and a forgotten code leads on through the last one", async () => {
  const many = Array.from({ length: 30 }, (_, i) => h(`FILL${i}`));
  const seen = [];
  const fetch = mintSaying({ [WEEK2]: { code: WEEK3, install: INSTALL }, [many[0]]: { code: many[0], install: null } }, seen);
  const out = await askMint([WEEK1, ...many, "not a hash"], { base: "https://mint.example", token: "t", previous: { [WEEK1]: { code: WEEK2, install: INSTALL } }, fetch });
  assert.deepEqual(out, { [WEEK1]: { code: WEEK3, install: INSTALL }, [many[0]]: { code: many[0], install: null } });
  assert.deepEqual(seen.map((s) => s.count), [25, 7]);
  assert.ok(seen.every((s) => s.url === "https://mint.example/admin/card-codes" && s.auth === "Bearer t"));
  await assert.rejects(askMint([WEEK1], { base: "x", token: "t", fetch: async () => new Response("", { status: 503 }) }), /503/);
});

test("a hand edit cannot put anything but hashes into the list", () => {
  assert.deepEqual(readNow({ [WEEK1]: { code: WEEK2, install: "4430A8121A37" }, x: { code: WEEK2 }, [WEEK3]: { code: "x" } }), { [WEEK1]: { code: WEEK2, install: null } });
  assert.deepEqual(installs(readNow(undefined)), []);
});

test("a PC is tied by its Machine Code or its license file, which reach the mint and never the file", async () => {
  const seen = [];
  const fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    seen.push(body);
    const says = { none: null, byhand: { code: null, install: null } };
    return Response.json({ now: body.machine_codes ? { pc: says[body.machine_codes[0]] === undefined ? { code: WEEK2, install: null } : says[body.machine_codes[0]] } : {} });
  };
  assert.equal(await hashOfPc("4430-A812-1A37", { token: "t", fetch }), WEEK2);
  assert.equal(seen[0].keep, true);
  await assert.rejects(hashOfPc("none", { token: "t", fetch }), /not in the license list/);
  const standIn = await hashOfPc("byhand", { token: "t", fetch });
  assert.match(standIn, /^[0-9a-f]{64}$/);
  assert.deepEqual(seen.at(-1), { hand: [{ machine_code: "byhand", code: standIn }] });
  await assert.rejects(hashOfPc("4430-A812-1A37", { token: "", fetch }), /MINT_ADMIN_TOKEN/);

  const license = JSON.stringify({ licensee: "Lin-", hwid_hash: "1A2B-3C4D-5E6F", signature: "x" }, null, 2);
  const hash = await hashOfLicense(license, { token: "t", fetch });
  assert.equal(hash, await codeHash(await donationCode(license)));
  assert.deepEqual(seen.at(-1), { hand: [{ machine_code: "1A2B-3C4D-5E6F", code: hash }] });

  const { file } = linkCode({ owners: {}, approved: {} }, { name: "Lin-", hash, cards: ["lin-"] });
  assert.deepEqual(file.approved, { "lin-": [hash] });
  assert.ok(!JSON.stringify(file).toLowerCase().includes("1a2b"));
});

// --- The doorman -----------------------------------------------------------------

const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
const KEYS = [new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey))];
const DEVICE = Buffer.alloc(32, 7).toString("base64");

/** The license an install holds in the week of `day`. */
async function license(day, device = DEVICE) {
  const body = { licensee: `Auto-issued ${day}`, issued_at: day, hwid_hash: "0123456789ab", expires_at: null, role: "", entitlements: ["study", "community"], device_key: device };
  const sig = new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, pair.privateKey, new TextEncoder().encode(JSON.stringify(body))));
  return JSON.stringify({ ...body, signature: btoa(String.fromCharCode(...sig)) });
}
const codeOf = async (text) => codeHash(await donationCode(text));

/** Saves a card at a doorman whose list came from `now`, and says where it went. */
async function save(text, { known, nowMap, edits = {} }) {
  const files = new Map([
    ["manifest.json", { card_codes: [...cardCodes({ owners: { mei: known }, now: nowMap }).keys()], card_alias: editsByInstall(edits, nowMap).alias }],
    ["card-edits.json", { edits }],
  ]);
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const path = new URL(url).pathname.replace("/repos/owner/repo/contents/", "");
    if (init.method === "PUT") {
      files.set(path, JSON.parse(Buffer.from(JSON.parse(init.body).content, "base64").toString("utf8")));
      return new Response("{}", { status: 200 });
    }
    return Response.json({ content: Buffer.from(JSON.stringify(files.get(path))).toString("base64"), sha: "s" });
  };
  try {
    const req = new Request("https://d.example/card", { method: "POST", body: JSON.stringify({ license: text, tagline: "hello" }) });
    const res = await handleCard(req, { GH_TOKEN: "gh", GH_REPO: "owner/repo" }, { keys: KEYS, now: Date.parse("2027-01-10T00:00:00Z") });
    return { status: res.status, edits: files.get("card-edits.json").edits };
  } finally {
    globalThis.fetch = real;
  }
}

test("a renewed license changes the card its install already has", async () => {
  const [first, second, third] = await Promise.all(["2026-12-26", "2027-01-02", "2027-01-09"].map((d) => license(d)));
  const [known, code] = await Promise.all([codeOf(first), codeOf(second)]);
  const nowMap = { [known]: { code, install: await installHash(DEVICE) } };
  // The app of today: its code is the one of this week.
  const week2 = await save(second, { known, nowMap });
  assert.equal(week2.status, 200);
  assert.deepEqual(Object.keys(week2.edits), [known]);
  // A license the list has not caught up with yet, of the same install.
  const week3 = await save(third, { known, nowMap, edits: { [known]: { tagline: "old", at: "2027-01-01T00:00:00Z" } } });
  assert.equal(week3.status, 200);
  assert.deepEqual(Object.keys(week3.edits), [known]);
  assert.equal(week3.edits[known].tagline, "hello");
  // Somebody else's install, with a license just as real.
  const stranger = await save(await license("2027-01-09", Buffer.alloc(32, 9).toString("base64")), { known, nowMap });
  assert.equal(stranger.status, 403);
});

// One spelling in three places: this repo, the mint and the app.
test("the install hash is the one the license mint gives", async () => {
  assert.equal(await installHash("abc"), hashCode("polyvox-card-install-v1\nabc"));
  assert.equal(await installHash(undefined), null);
});
