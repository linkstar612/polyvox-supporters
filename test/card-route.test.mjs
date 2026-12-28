// R-OJJ.11: worker/card-route.js, POST /card, against a fake GitHub.
//
// What this pins: a license nobody signed, the shared transferable license and
// a real license whose code names no card are all refused with 403 before the
// edit file is touched; fields over their limits or off the preset lists are
// 400; one code gets one edit per interval; and an accepted edit lands in
// card-edits.json keyed by the code's hash with nothing of the license in it.

import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { test } from "node:test";

import { CARD_EDIT_INTERVAL_S, CARD_LIMITS, checkEdit, isVrchatImage } from "../card-edit.mjs";
import {
  canonicalBodyOfSigned,
  codeHash,
  donationCode,
  handleCard,
  licenseFileTexts,
  licenseSigned,
} from "../worker/card-route.js";
import doorman from "../worker/kofi-doorman.js";

const ENV = { GH_TOKEN: "gh", GH_REPO: "owner/repo" };
const NOW = Date.parse("2026-10-13T12:00:00Z");

const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
const KEYS = [new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey))];

/** A license file as the app stores it, signed by the test key. */
async function licenseText(over = {}) {
  const signed = {
    licensee: "auto-2026-09-01",
    issued_at: "2026-09-01",
    hwid_hash: "0123456789abcdef0123",
    expires_at: null,
    role: "",
    ...over,
  };
  const msg = new TextEncoder().encode(JSON.stringify(canonicalBodyOfSigned(signed)));
  const sig = new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, pair.privateKey, msg));
  return JSON.stringify({ ...signed, signature: btoa(String.fromCharCode(...sig)) });
}

const b64 = (text) => Buffer.from(text, "utf8").toString("base64");

/** A fake contents API holding manifest.json and, optionally, card-edits.json. */
function fakeGitHub({ cardCodes = [], edits } = {}) {
  const files = new Map([["manifest.json", JSON.stringify({ card_codes: cardCodes })]]);
  if (edits) files.set("card-edits.json", JSON.stringify({ edits }));
  const calls = [];
  const fetch = async (url, init = {}) => {
    const path = new URL(url).pathname.replace("/repos/owner/repo/contents/", "");
    calls.push({ path, method: init.method ?? "GET" });
    if ((init.method ?? "GET") === "PUT") {
      const body = JSON.parse(init.body);
      files.set(path, Buffer.from(body.content, "base64").toString("utf8"));
      return new Response("{}", { status: 200 });
    }
    if (!files.has(path)) return new Response("{}", { status: 404 });
    return Response.json({ content: b64(files.get(path)), sha: `sha-${path}` });
  };
  return { fetch, files, calls };
}

async function post(body, { github, now = NOW, env = ENV } = {}) {
  const real = globalThis.fetch;
  globalThis.fetch = github.fetch;
  try {
    const res = await handleCard(
      new Request("https://doorman.example/card", { method: "POST", body: JSON.stringify(body) }),
      env,
      { now, keys: KEYS },
    );
    return { status: res.status, body: await res.json() };
  } finally {
    globalThis.fetch = real;
  }
}

test("the donation code matches the app's derivation, bit for bit", async () => {
  // Independent of the route's shift arithmetic: read the 30 bits through
  // BigInt off the hex digest, as license.rs does through a u32.
  for (const text of ["", "{}", '{"licensee":"x"}', "ÿþ license"]) {
    const d = createHash("sha256").update(text, "utf8").digest("hex");
    const bits = BigInt(`0x${d.slice(0, 8)}`) >> 2n;
    let want = "";
    for (let i = 5; i >= 0; i -= 1) want += "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"[Number((bits >> BigInt(5 * i)) & 31n)];
    assert.equal(await donationCode(text), `PV-${want}`);
  }
  assert.equal(
    await codeHash("PV-C3WDTO"),
    createHash("sha256").update("PV-C3WDTO").digest("hex"),
  );
});

test("the donation code matches vectors from license.rs supporter_code_from", async () => {
  // Printed by a copy of the Rust function, compiled 2026-10-13.
  const vectors = [
    ["", "PV-4OYMIQ"],
    ["{}", "PV-IQJW7I"],
    ['{"licensee":"x"}', "PV-2NYN6T"],
    ["ÿþ license", "PV-HPFDNN"],
  ];
  for (const [text, code] of vectors) assert.equal(await donationCode(text), code);
  assert.equal(
    await codeHash("PV-4OYMIQ"),
    "054bb0aa08cbff864af599ab627da951887f6bee22402e92b6dbc1c98f6099d6",
  );
});

test("a signed license verifies and a tampered one does not", async () => {
  const text = await licenseText();
  assert.equal(await licenseSigned(JSON.parse(text), KEYS), true);
  assert.equal(await licenseSigned({ ...JSON.parse(text), licensee: "me" }, KEYS), false);
});

test("a code that names no card is refused with 403 and writes nothing", async () => {
  const github = fakeGitHub({ cardCodes: ["0".repeat(64)] });
  const r = await post({ license: await licenseText(), name: "Mei" }, { github });
  assert.deepEqual(r, { status: 403, body: { error: "no_card" } });
  assert.equal(github.calls.some((c) => c.method === "PUT"), false);
});

test("the first license of a PC proves its card after a renewal, and the renewed one does not", async () => {
  // Why the app keeps the first one (polyvox-vrc R-PQB.2): the code is made from
  // the file's bytes, so another date or a device key makes another code.
  const first = await licenseText();
  const github = fakeGitHub({ cardCodes: [await codeHash(await donationCode(first))] });
  for (const over of [{ issued_at: "2026-09-08" }, { device_key: "a-device-key" }]) {
    const r = await post({ license: await licenseText(over), name: "Mei" }, { github });
    assert.deepEqual(r, { status: 403, body: { error: "no_card" } }, JSON.stringify(over));
  }
  assert.equal((await post({ license: first, name: "Mei" }, { github })).status, 200);
});

test("an unsigned, forged or transferable license is 403 before any GitHub call", async () => {
  const github = fakeGitHub();
  const forged = JSON.stringify({ ...JSON.parse(await licenseText()), licensee: "someone else" });
  for (const license of [undefined, "", "not json", forged, "{}"]) {
    const r = await post({ license, name: "Mei" }, { github });
    assert.deepEqual(r, { status: 403, body: { error: "bad_license" } }, String(license));
  }
  const shared = await post({ license: await licenseText({ hwid_hash: "transferable" }) }, { github });
  assert.deepEqual(shared, { status: 403, body: { error: "license_not_machine_bound" } });
  assert.equal(github.calls.length, 0);
});

test("fields over their limits or off the preset lists are 400", async () => {
  const github = fakeGitHub();
  const license = await licenseText();
  const bad = [
    [{ name: "x".repeat(CARD_LIMITS.name + 1) }, "name"],
    [{ name: "line\nbreak" }, "name"],
    [{ name: "‮evil" }, "name"],
    [{ name: 7 }, "name"],
    [{ tagline: "t".repeat(CARD_LIMITS.tagline + 1) }, "tagline"],
    [{ accent: "#ff0000" }, "accent"],
    [{ background: "upload.png" }, "background"],
    [{ motif: "polka" }, "motif"],
    [{ frame: "neon" }, "frame"],
    [{ stats: { heard_h: -1 } }, "stats"],
    [{ avatar_url: "https://evil.example/a.png" }, "avatar_url"],
    [{ avatar_url: "http://api.vrchat.cloud/api/1/file/f/1/file" }, "avatar_url"],
    [{ avatar_url: "https://api.vrchat.cloud.evil.example/x" }, "avatar_url"],
  ];
  for (const [fields, field] of bad) {
    const r = await post({ license, ...fields }, { github });
    assert.deepEqual(r, { status: 400, body: { error: "invalid_field", field } }, JSON.stringify(fields));
  }
  // Limits count code points, so a CJK name uses its own length.
  assert.ok(checkEdit({ name: "灯".repeat(CARD_LIMITS.name) }).edit);
  assert.equal(isVrchatImage("https://api.vrchat.cloud/api/1/image/file_x/1/256"), true);
  assert.equal(isVrchatImage("https://files.vrchat.cloud/thumbnails/x.png"), true);
  assert.equal((await post("[]", { github })).status, 400);
});

test("an accepted edit lands keyed by the code hash, with nothing of the license", async () => {
  const license = await licenseText();
  const key = await codeHash(await donationCode(license));
  const github = fakeGitHub({ cardCodes: [key] });
  const r = await post(
    {
      license,
      name: "  Mei  ",
      tagline: "hi",
      accent: "sky",
      background: "ocean",
      avatar_url: "https://api.vrchat.cloud/api/1/file/file_abc/1/file",
    },
    { github },
  );
  assert.equal(r.status, 200);
  assert.equal(r.body.key, key);
  const written = github.files.get("card-edits.json");
  assert.deepEqual(JSON.parse(written).edits, {
    [key]: {
      name: "Mei",
      tagline: "hi",
      accent: "sky",
      background: "ocean",
      avatar_url: "https://api.vrchat.cloud/api/1/file/file_abc/1/file",
      at: new Date(NOW).toISOString(),
    },
  });
  assert.equal(written.includes("signature"), false);
  assert.equal(written.includes("0123456789abcdef0123"), false);
});

test("one code gets one edit per interval; clearing is an edit too", async () => {
  const license = await licenseText();
  const key = await codeHash(await donationCode(license));
  const at = new Date(NOW - 5_000).toISOString();
  const github = fakeGitHub({ cardCodes: [key], edits: { [key]: { name: "Mei", at } } });
  const early = await post({ license, clear: true }, { github });
  assert.equal(early.status, 429);
  assert.equal(early.body.error, "rate_limited");
  assert.equal(early.body.retry_after, CARD_EDIT_INTERVAL_S - 5);

  const later = await post({ license, clear: true }, { github, now: NOW + CARD_EDIT_INTERVAL_S * 1000 });
  assert.equal(later.status, 200);
  assert.deepEqual(Object.keys(JSON.parse(github.files.get("card-edits.json")).edits[key]), ["at"]);
});

// Security audit F-f707daa4f1: the signature covers the parsed fields, not the
// file's bytes, so any other spelling of a signed license would derive another
// code. Only the bytes an issuer writes are accepted.

/** The signed fields and signature of a test license, as an object. */
const signedOf = async (over) => JSON.parse(await licenseText(over));

/** A license in issue_license's layout, spelled out by hand the way serde_json's
 *  `to_string_pretty` writes it (two-space indent, `": "`, no trailing newline),
 *  so this does not test JSON.stringify against itself. */
function prettyByHand(s) {
  return [
    "{",
    `  "licensee": "${s.licensee}",`,
    `  "issued_at": "${s.issued_at}",`,
    `  "hwid_hash": "${s.hwid_hash}",`,
    '  "expires_at": null,',
    `  "role": "${s.role}",`,
    `  "min_version": "${s.min_version}",`,
    '  "entitlements": [',
    '    "study",',
    '    "community"',
    "  ],",
    `  "signature": "${s.signature}"`,
    "}",
  ].join("\n");
}

test("the mint's compact layout and issue_license's pretty layout are the file texts", async () => {
  const s = await signedOf({ min_version: "0.9.0", entitlements: ["study", "community"] });
  const compact =
    `{"licensee":"${s.licensee}","issued_at":"${s.issued_at}","hwid_hash":"${s.hwid_hash}",` +
    `"expires_at":null,"role":"","min_version":"0.9.0","entitlements":["study","community"],` +
    `"signature":"${s.signature}"}`;
  assert.deepEqual(licenseFileTexts(s), [compact, prettyByHand(s)]);
});

test("both issuer layouts are accepted, and the code is the file's own", async () => {
  for (const text of licenseFileTexts(await signedOf({ min_version: "0.9.0", entitlements: ["study", "community"] }))) {
    const key = await codeHash(await donationCode(text));
    const github = fakeGitHub({ cardCodes: [key] });
    const r = await post({ license: text, name: "Mei" }, { github });
    assert.equal(r.status, 200, text);
    assert.equal(r.body.key, key);
  }
});

test("a re-spelled copy of a signed license is refused, even when its code names a card", async () => {
  const s = await signedOf();
  const compact = JSON.stringify(s);
  const { signature, ...rest } = s;
  const variants = [
    `${compact} `,
    `${compact}\n`,
    `﻿${compact}`,
    ` ${compact}`,
    JSON.stringify(s, null, 4),
    JSON.stringify(s, null, "\t"),
    JSON.stringify({ signature, ...rest }),
    JSON.stringify({ ...s, padding: "x".repeat(9) }),
    compact.replace('"licensee"', '"licensee":"decoy","licensee"'),
    compact.replace("auto-", "\\u0061uto-"),
    compact.replace(":null", ": null"),
  ];
  for (const text of variants) {
    // Every variant still carries a valid signature: that is the gap.
    assert.equal(await licenseSigned(JSON.parse(text.replace(/^﻿/, "")), KEYS), true, text);
    const github = fakeGitHub({ cardCodes: [await codeHash(await donationCode(text))] });
    const r = await post({ license: text, name: "Mallory" }, { github });
    assert.deepEqual(r, { status: 403, body: { error: "bad_license" } }, text);
    assert.equal(github.calls.length, 0, text);
  }
});

test("the doorman routes /card before the Ko-fi form branch", async () => {
  const github = fakeGitHub();
  const real = globalThis.fetch;
  globalThis.fetch = github.fetch;
  try {
    const res = await doorman.fetch(
      new Request("https://doorman.example/card", { method: "POST", body: "{}" }),
      ENV,
    );
    assert.equal(res.status, 403);
    assert.deepEqual(await res.json(), { error: "bad_license" });
  } finally {
    globalThis.fetch = real;
  }
});

// The mint and the app sign `device_key` (security audit C1), last and omitted when unset.
// The body is spelled out here rather than built with canonicalBodyOfSigned, so a dropped
// field shows up as a refused license instead of a test that signs what it checks.
test("a device-bound license from the mint is accepted, and its code is its own text's", async () => {
  const body = {
    licensee: "auto-2026-09-01",
    issued_at: "2026-09-01",
    hwid_hash: "0123456789abcdef0123",
    expires_at: null,
    role: "",
    entitlements: ["study"],
    device_key: "AAAA",
  };
  const sig = new Uint8Array(
    await crypto.subtle.sign({ name: "Ed25519" }, pair.privateKey, new TextEncoder().encode(JSON.stringify(body))),
  );
  const text = JSON.stringify({ ...body, signature: btoa(String.fromCharCode(...sig)) });
  const key = await codeHash(await donationCode(text));
  const r = await post({ license: text, name: "Mei" }, { github: fakeGitHub({ cardCodes: [key] }) });
  assert.equal(r.status, 200);
  assert.equal(r.body.key, key);
});

/** The lending database, holding `hours` for `account`; `asked` counts its queries. */
function lendDb(account, hours) {
  const db = {
    asked: 0,
    prepare: () => ({
      bind: (who) => ({
        first: async () => {
          db.asked += 1;
          return who === account ? hours * 3_600_000 : 0;
        },
      }),
    }),
  };
  return db;
}

test("the titles only lenders have need hours our own server counted (R-PMR.7)", async () => {
  const hwid_hash = "0123456789ABCDEF0123";
  const license = await licenseText({ hwid_hash });
  const cardCodes = [await codeHash(await donationCode(license))];
  const wears = (...words) => ({ license, name: "Mio", title: { clauses: [{ pattern: "p.quality_role", words }] } });
  const save = async (body, LEND_DB) => {
    const github = fakeGitHub({ cardCodes });
    const res = await post(body, { github, env: { ...ENV, LEND_DB } });
    return { ...res, wrote: github.calls.some((c) => c.method === "PUT") };
  };
  const mine = (hours) => lendDb(hwid_hash.toLowerCase(), hours);

  assert.deepEqual(await save(wears("w.curious", "w.lamplighter"), mine(9.9)), {
    status: 403,
    body: { error: "title_refused", field: "locked:w.lamplighter" },
    wrote: false,
  });
  assert.equal((await save(wears("w.curious", "w.lamplighter"), mine(10))).status, 200);
  assert.equal((await save(wears("w.tireless", "w.lamplighter"), mine(49))).body.field, "locked:w.tireless");
  assert.equal((await save(wears("w.tireless", "w.lamplighter"), mine(50))).wrote, true);
  assert.equal((await save(wears("w.tireless", "w.listener"), lendDb("somebody-else", 900))).status, 403);

  // No answer is no yes, and nobody else's edit waits on the lending server.
  assert.deepEqual((await save(wears("w.curious", "w.lamplighter"), undefined)).body, { error: "upstream" });
  const asked = mine(0);
  assert.equal((await save(wears("w.curious", "w.listener"), asked)).status, 200);
  assert.equal(asked.asked, 0);

  // A developer's app opens everything, so their card saves with none lent.
  const github = fakeGitHub({ cardCodes });
  github.files.set("manifest.json", JSON.stringify({ card_codes: cardCodes, developer_codes: cardCodes, supporters: [] }));
  assert.equal((await post(wears("w.tireless", "w.lamplighter"), { github, env: { ...ENV, LEND_DB: asked } })).status, 200);
  assert.equal(asked.asked, 0);
});

test("whoever paid without a name puts one on their first card, and not somebody else's (R-PRT.9)", async () => {
  const license = await licenseText();
  const hash = await codeHash(await donationCode(license));
  const github = fakeGitHub({ cardCodes: [hash] });
  github.files.set("manifest.json", JSON.stringify({ card_codes: [hash], unnamed_codes: [hash], supporters: [{ name: "Mei" }] }));
  for (const [name, error] of [[undefined, "name_needed"], ["mei", "name_taken"]]) {
    assert.deepEqual(await post({ license, name, accent: "sky" }, { github }), { status: 400, body: { error } });
  }
  assert.equal(github.calls.some((c) => c.method === "PUT"), false);
  assert.equal((await post({ license, name: "Una", accent: "sky" }, { github })).status, 200);
  assert.equal(JSON.parse(github.files.get("card-edits.json")).edits[hash].name, "Una");
});
