// R-OSL.3 (D1001): social links, the 18+ box, Gold perks and the ladder.
//
// What this pins: links are built only from a listed platform's own pattern
// and a handle that matches it, never from a typed URL; at most three, one per
// platform; socials need the 18+ box; the doorman refuses a perk above the
// card's ladder step before writing anything, and the aggregator drops it
// again; the wall publishes the built link and never a typed one.

import { strict as assert } from "node:assert";
import { test } from "node:test";

import {
  CARD_LIMITS,
  CARD_PRESETS,
  SOCIAL_PLATFORMS,
  checkEdit,
  normalizeHandle,
  perksBeyond,
  socialUrl,
} from "../card-edit.mjs";
import { applyCardEdits, buildWall, hashCode, ladderByCode } from "../cards.mjs";
import { LADDER, ladderReaches } from "../ladder.mjs";
import { BANDS } from "../cards.mjs";
import { canonicalBodyOfSigned, codeHash, donationCode, handleCard } from "../worker/card-route.js";

test("the platform list is D1001's, in order", () => {
  assert.deepEqual(
    SOCIAL_PLATFORMS.map((p) => p.id),
    ["x", "bluesky", "youtube", "twitch", "tiktok", "bilibili", "pixiv", "booth", "instagram", "vrchat"],
  );
  assert.equal(CARD_LIMITS.socials, 3);
  assert.deepEqual(CARD_PRESETS.perk_tiers, { socials: "silver", frame: "gold" });
  // The catalog the app reads carries ids and labels, never a pattern or URL.
  assert.ok(CARD_PRESETS.social_platforms.every((p) => Object.keys(p).join() === "id,label"));
});

test("each platform builds its link from a handle, and only from a handle", () => {
  const cases = [
    ["x", "@polyvox_app", "https://x.com/polyvox_app"],
    ["bluesky", "Polyvox.bsky.social", "https://bsky.app/profile/polyvox.bsky.social"],
    ["youtube", "@PolyvoxVRC", "https://www.youtube.com/@PolyvoxVRC"],
    ["twitch", "Polyvox_Live", "https://www.twitch.tv/polyvox_live"],
    ["tiktok", "@poly.vox", "https://www.tiktok.com/@poly.vox"],
    ["bilibili", "12345678", "https://space.bilibili.com/12345678"],
    ["pixiv", "1234567", "https://www.pixiv.net/users/1234567"],
    ["booth", "polyvox", "https://polyvox.booth.pm/"],
    ["instagram", "poly.vox", "https://www.instagram.com/poly.vox/"],
    [
      "vrchat",
      "usr_12345678-90ab-cdef-1234-567890abcdef",
      "https://vrchat.com/home/user/usr_12345678-90ab-cdef-1234-567890abcdef",
    ],
  ];
  for (const [platform, handle, url] of cases) assert.equal(socialUrl(platform, handle), url, platform);
  assert.equal(cases.length, SOCIAL_PLATFORMS.length, "a platform has no case here");
});

test("a URL, a path, a lookalike or a bad character is refused, never repaired", () => {
  const refused = [
    ["x", "https://x.com/someone"],
    ["x", "someone/status/1"],
    ["x", "much_too_long_handle"],
    ["bluesky", "evil.example/../x"],
    ["bluesky", "nodot"],
    ["youtube", "chan nel"],
    ["twitch", "abc"],
    ["tiktok", "trailing."],
    ["bilibili", "0123"],
    ["pixiv", "users/1"],
    ["booth", "shop.evil.com"],
    ["booth", "-shop"],
    ["instagram", "a..b"],
    ["instagram", ".lead"],
    ["vrchat", "usr_not-a-uuid"],
    ["myspace", "tom"],
    ["x", "tom‮"],
    ["x", 7],
  ];
  for (const [platform, handle] of refused) {
    assert.equal(normalizeHandle(platform, handle), null, `${platform} ${handle}`);
    assert.equal(socialUrl(platform, handle), null, `${platform} ${handle}`);
  }
});

test("socials: three at most, one per platform, and only with the 18+ box", () => {
  const three = [
    { platform: "x", handle: "a_b" },
    { platform: "twitch", handle: "abcd" },
    { platform: "pixiv", handle: "42" },
  ];
  assert.deepEqual(checkEdit({ socials: three, adult: true }).edit, {
    socials: three,
    adult: true,
  });
  assert.deepEqual(checkEdit({ socials: three }), { error: "adult_required", field: "adult" });
  assert.deepEqual(checkEdit({ socials: three, adult: "yes" }), { error: "adult_required", field: "adult" });
  assert.deepEqual(checkEdit({ socials: [...three, { platform: "booth", handle: "shop" }], adult: true }), {
    error: "too_many",
    field: "socials",
  });
  assert.deepEqual(
    checkEdit({ socials: [{ platform: "x", handle: "a" }, { platform: "x", handle: "b" }], adult: true }),
    { error: "invalid_field", field: "socials" },
  );
  assert.deepEqual(checkEdit({ socials: [{ platform: "x", handle: "https://x.com/a" }], adult: true }), {
    error: "invalid_handle",
    field: "x",
  });
  assert.deepEqual(checkEdit({ socials: [{ platform: "web", url: "https://a.example" }], adult: true }), {
    error: "invalid_field",
    field: "socials",
  });
  assert.deepEqual(checkEdit({ socials: "x:a" }), { error: "invalid_field", field: "socials" });
  // An empty list removes them, with or without the box.
  assert.deepEqual(checkEdit({ socials: [] }), { edit: {} });
});

test("a moving frame needs Gold, and a color of one's own needs no band", () => {
  assert.deepEqual(checkEdit({ frame: "aurora", accent_hex: "#A1B2C3" }).edit, {
    frame: "aurora",
    accent_hex: "#a1b2c3",
  });
  assert.deepEqual(checkEdit({ frame: "sparkle" }), { error: "invalid_field", field: "frame" });
  // Only the frames that move need Gold (polyvox-vrc D1434); a still one needs
  // no band, and the Founder+ frame is no band's to open.
  for (const frame of ["shimmer", "aurora", "lantern"]) {
    assert.deepEqual(perksBeyond({ frame, accent_hex: "#a1b2c3" }, "silver"), [{ field: "frame", need: "gold" }]);
    assert.deepEqual(perksBeyond({ frame, accent_hex: "#a1b2c3" }, "gold"), []);
  }
  // Colors are earned, never sold.
  assert.deepEqual(perksBeyond({ accent_hex: "#a1b2c3" }, null), []);
  assert.deepEqual(perksBeyond({ frame: "stitched" }, "bronze"), []);
  assert.deepEqual(perksBeyond({ frame: "beacon" }, "bronze"), []);
  assert.deepEqual(perksBeyond({ frame: "lantern", accent_hex: "#a1b2c3" }, "diamond"), []);
  for (const bad of ["red", "#fff", "#12345678", "rgb(1,2,3)", "#12345g"]) {
    assert.deepEqual(checkEdit({ accent_hex: bad }), { error: "invalid_field", field: "accent_hex" }, bad);
  }
});

test("the ladder is the bands: one list, Bronze to Diamond", () => {
  assert.deepEqual(LADDER, BANDS.map((b) => b.id));
  assert.ok(ladderReaches("platinum", "silver"));
  assert.ok(ladderReaches("silver", "silver"));
  assert.ok(!ladderReaches("bronze", "silver"));
  assert.ok(!ladderReaches("gold", "platinum"));
  assert.ok(!ladderReaches("mystery", "silver"));
  // The old step names reach nothing above Bronze.
  assert.ok(!ladderReaches("patron", "silver"));
});

const rec = (over) => ({ name: "", platform: "kofi", month: "2026-12", usd: 5, recurring: false, link: "", ...over });

test("a card's band is its ladder step, and a perk above it is dropped", () => {
  const wall = buildWall([
    rec({ name: "Ann", usd: 30, note: "PV-AAAAAA" }),
    rec({ name: "Bo", usd: 5, note: "PV-BBBBBB" }),
    rec({ name: "Cy", usd: 60, recurring: true, note: "PV-CCCCCC" }),
    rec({ name: "Di", usd: 12, note: "PV-DDDDDD" }),
  ]);
  const by = Object.fromEntries(wall.map((c) => [c.name, c.band]));
  assert.deepEqual(by, { Ann: "gold", Bo: "bronze", Cy: "platinum", Di: "silver" });

  const owners = new Map([
    [hashCode("PV-AAAAAA"), "ann"],
    [hashCode("PV-BBBBBB"), "bo"],
    [hashCode("PV-CCCCCC"), "cy"],
    [hashCode("PV-DDDDDD"), "di"],
  ]);
  assert.deepEqual(ladderByCode(owners, wall), {
    [hashCode("PV-AAAAAA")]: "gold",
    [hashCode("PV-CCCCCC")]: "platinum",
    [hashCode("PV-DDDDDD")]: "silver",
  });

  const ask = {
    socials: [{ platform: "x", handle: "ann_vr" }],
    adult: true,
    frame: "lantern",
    accent_hex: "#123456",
    at: "2026-12-02T00:00:00Z",
  };
  const edits = {
    [hashCode("PV-AAAAAA")]: ask,
    [hashCode("PV-BBBBBB")]: ask,
    [hashCode("PV-CCCCCC")]: ask,
    [hashCode("PV-DDDDDD")]: ask,
  };
  const out = Object.fromEntries(applyCardEdits(wall, { edits, owners }).map((c) => [c.name, c]));
  // Silver: socials yes, the moving frame no. Everybody keeps a color of their own.
  for (const c of Object.values(out)) assert.equal(c.accent_hex, "#123456", c.name);
  assert.deepEqual(out.Di.socials, [{ platform: "x", handle: "ann_vr", url: "https://x.com/ann_vr" }]);
  assert.equal(out.Di.frame, undefined);
  // Bronze: neither.
  assert.equal(out.Bo.socials, undefined);
  assert.equal(out.Bo.frame, undefined);
  // Gold and Platinum: all of them.
  for (const c of [out.Ann, out.Cy]) {
    assert.equal(c.frame, "lantern", c.name);
    assert.equal(c.socials.length, 1, c.name);
  }
  // A stored edit missing the box loses its socials and keeps the rest.
  const noBox = { [hashCode("PV-AAAAAA")]: { socials: ask.socials, tagline: "hi" } };
  const ann = applyCardEdits(wall, { edits: noBox, owners }).find((c) => c.name === "Ann");
  assert.equal(ann.socials, undefined);
  assert.equal(ann.tagline, "hi");
});

// --- The doorman ---------------------------------------------------------------

const ENV = { GH_TOKEN: "gh", GH_REPO: "owner/repo" };
const NOW = Date.parse("2026-12-02T12:00:00Z");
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

function fakeGitHub(manifest) {
  const files = new Map([["manifest.json", JSON.stringify(manifest)]]);
  const fetch = async (url, init = {}) => {
    const path = new URL(url).pathname.replace("/repos/owner/repo/contents/", "");
    if ((init.method ?? "GET") === "PUT") {
      files.set(path, Buffer.from(JSON.parse(init.body).content, "base64").toString("utf8"));
      return new Response("{}", { status: 200 });
    }
    if (!files.has(path)) return new Response("{}", { status: 404 });
    return Response.json({ content: Buffer.from(files.get(path)).toString("base64"), sha: "s" });
  };
  return { fetch, files };
}

async function post(body, github) {
  const real = globalThis.fetch;
  globalThis.fetch = github.fetch;
  try {
    const res = await handleCard(
      new Request("https://doorman.example/card", { method: "POST", body: JSON.stringify(body) }),
      ENV,
      { now: NOW, keys: KEYS },
    );
    return { status: res.status, body: await res.json() };
  } finally {
    globalThis.fetch = real;
  }
}

const SOCIALS = { socials: [{ platform: "bluesky", handle: "me.bsky.social" }], adult: true };

test("the doorman refuses socials on a Bronze card and writes nothing", async () => {
  const license = await licenseText();
  const key = await codeHash(await donationCode(license));
  const github = fakeGitHub({ card_codes: [key] });
  const r = await post({ license, ...SOCIALS }, github);
  assert.equal(r.status, 403);
  assert.deepEqual(r.body, { error: "tier_required", field: "socials", need: "silver" });
  assert.equal(github.files.has("card-edits.json"), false);
});

test("the doorman refuses Gold perks on a Silver card, and takes socials", async () => {
  const license = await licenseText();
  const key = await codeHash(await donationCode(license));
  const github = fakeGitHub({ card_codes: [key], card_ladder: { [key]: "silver" } });
  const frame = await post({ license, frame: "aurora" }, github);
  assert.equal(frame.status, 403);
  assert.deepEqual(frame.body, { error: "tier_required", field: "frame", need: "gold" });
  const ok = await post({ license, ...SOCIALS }, github);
  assert.equal(ok.status, 200);
  const stored = JSON.parse(github.files.get("card-edits.json")).edits[key];
  assert.deepEqual(stored.socials, [{ platform: "bluesky", handle: "me.bsky.social" }]);
  assert.equal(stored.adult, true);
  // Only the handle is stored; the link is built when the wall is.
  assert.equal(JSON.stringify(stored).includes("https://"), false);
});

test("the doorman refuses socials without the 18+ box before checking the license", async () => {
  const github = fakeGitHub({ card_codes: [] });
  const r = await post({ license: "x", socials: SOCIALS.socials }, github);
  assert.equal(r.status, 400);
  assert.deepEqual(r.body, { error: "adult_required", field: "adult" });
});
