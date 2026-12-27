// polyvox-vrc R-PQB.4: a person saves their card on a device the wall does not
// know, and it is filed under the install they paid from, on that install's word.
//
// What this pins: the word is that install's own signature over its key and the
// last second it holds; one that is forged, over, reshaped or from an install the
// list does not know opens nothing, not even with a Supporter Pass beside it; and
// the sender's license and pass stay the sender's own.

import { strict as assert } from "node:assert";
import { test } from "node:test";

import { canonicalBodyOfSigned, codeHash, donationCode, handleCard, installHash, installThatSaidSo } from "../worker/card-route.js";

const NOW = Date.parse("2026-12-27T12:00:00Z");
const DAY = 86_400;
const b64 = (bytes) => Buffer.from(bytes).toString("base64");
const newKey = () => crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
const publicHalf = async (pair) => b64(await crypto.subtle.exportKey("raw", pair.publicKey));
const sign = async (pair, text) => b64(await crypto.subtle.sign({ name: "Ed25519" }, pair.privateKey, new TextEncoder().encode(text)));

/** The word as the app writes it (license.rs, `card_word`; the message is the same literal there). */
async function word(pair, { until = NOW / 1000 + 180 * DAY, signer = pair } = {}) {
  const key = await publicHalf(pair);
  return `v1.${key}.${until}.${await sign(signer, `polyvox-card-word-v1\n${key}\n${until}`)}`;
}

const mint = await newKey();
const KEYS = [new Uint8Array(await crypto.subtle.exportKey("raw", mint.publicKey))];

/** The license of the device that sends, which is on no list. */
async function license(over = {}) {
  const body = { licensee: "Auto-issued 2026-12-20", issued_at: "2026-12-20", hwid_hash: "99887766aabb", expires_at: null, role: "", ...over };
  return JSON.stringify({ ...body, signature: await sign(mint, JSON.stringify(canonicalBodyOfSigned(body))) });
}

function repo(manifest, edits) {
  const files = new Map([["manifest.json", manifest], ...(edits ? [["card-edits.json", { edits }]] : [])]);
  const writes = [];
  const fetch = async (url, init = {}) => {
    const path = new URL(url).pathname.replace("/repos/owner/repo/contents/", "");
    if (init.method === "PUT") {
      files.set(path, JSON.parse(Buffer.from(JSON.parse(init.body).content, "base64").toString("utf8")));
      writes.push(path);
      return new Response("{}", { status: 200 });
    }
    if (!files.has(path)) return new Response("{}", { status: 404 });
    return Response.json({ content: b64(JSON.stringify(files.get(path))), sha: "s" });
  };
  return { fetch, writes, edits: () => files.get("card-edits.json")?.edits ?? {} };
}

async function post(github, body, options = {}) {
  const real = globalThis.fetch;
  globalThis.fetch = github.fetch;
  try {
    const req = new Request("https://doorman.example/card", { method: "POST", body: JSON.stringify(body) });
    const res = await handleCard(req, { GH_TOKEN: "gh", GH_REPO: "owner/repo" }, { keys: KEYS, now: NOW, ...options });
    return { status: res.status, body: await res.json() };
  } finally {
    globalThis.fetch = real;
  }
}

const pc = await newKey();
const pcHash = await installHash(await publicHalf(pc));

test("a card from another device is filed under the install that said so", async () => {
  // The list knows the PC by its key, and by the code its card is kept under.
  for (const [manifest, place] of [
    [{ card_codes: [pcHash] }, pcHash],
    [{ card_codes: ["first-code", pcHash], card_alias: { [pcHash]: "first-code" } }, "first-code"],
    [{ pass_codes: [pcHash] }, pcHash],
  ]) {
    const github = repo(manifest);
    const r = await post(github, { license: await license(), for: await word(pc), name: "Mei" });
    assert.deepEqual([r.status, r.body.key], [200, place]);
    assert.deepEqual(Object.keys(github.edits()), [place]);
    assert.equal(JSON.stringify(github.edits()).includes("v1."), false, "the word is not kept");
  }
});

test("a developer's other device may pick the band, and a supporter's may not", async () => {
  const list = { card_codes: [pcHash], developer_codes: [pcHash] };
  const body = { license: await license(), for: await word(pc), name: "Mei", band: "diamond" };
  assert.equal((await post(repo(list), body)).status, 200);
  assert.equal((await post(repo({ ...list, developer_codes: [] }), body)).body.field, "band");
});

test("a word that is forged, over, reshaped or from a stranger opens nothing", async () => {
  const stranger = await newKey();
  const good = await word(pc);
  const bad = {
    "signed by another key": await word(pc, { signer: stranger }),
    "over since a second": await word(pc, { until: NOW / 1000 - 1 }),
    "a later end than was signed": good.replace(/\.\d{10}\./, `.${NOW / 1000 + 900 * DAY}.`),
    "another install's key in it": good.replace(await publicHalf(pc), await publicHalf(stranger)),
    "from an install the list does not know": await word(stranger),
    "an empty text": "",
    "no text": 7,
  };
  for (const [what, said] of Object.entries(bad)) {
    const github = repo({ card_codes: [pcHash] });
    const r = await post(github, { license: await license(), for: said, name: "Mallory" });
    assert.deepEqual([r.status, r.body.error, github.writes.length], [403, "no_card", 0], what);
  }
  assert.equal(await installThatSaidSo(good, NOW), pcHash);
  assert.equal(await installThatSaidSo(good, NOW + 181 * DAY * 1000), null);
});

test("without a license of its own a device sends nothing, whatever word it has", async () => {
  const github = repo({ card_codes: [pcHash] });
  const r = await post(github, { license: "{}", for: await word(pc), name: "Mei" });
  assert.deepEqual([r.status, r.body.error, github.writes.length], [403, "bad_license", 0]);
});

test("a pass opens no card under an install that has none", async () => {
  const passes = await newKey();
  const passKeys = [new Uint8Array(await crypto.subtle.exportKey("raw", passes.publicKey))];
  const github = repo({ card_codes: [] });
  const r = await post(github, { license: await license(), pass: "{}", for: await word(pc), name: "Mei" }, { passKeys });
  assert.deepEqual([r.status, r.body.error, github.writes.length], [403, "no_card", 0]);
});

test("Clear on another device clears the one card there is", async () => {
  const github = repo({ card_codes: [pcHash] }, { [pcHash]: { name: "Mei", at: "2026-12-26T00:00:00Z" } });
  const r = await post(github, { license: await license(), for: await word(pc), clear: true });
  assert.equal(r.status, 200);
  assert.deepEqual(Object.keys(github.edits()[pcHash]), ["at"]);
});

test("with no word the sender's own license decides, as before", async () => {
  const text = await license();
  const own = await codeHash(await donationCode(text));
  const github = repo({ card_codes: [own, pcHash] });
  assert.equal((await post(github, { license: text, name: "Mei" })).body.key, own);
});
