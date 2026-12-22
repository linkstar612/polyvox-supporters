// custom-amount.mjs: the manifest carries the minter's URL only while the
// minter is configured. Pins both directions, because the failure that
// matters is a `custom_url` that survives a revoked key.

import { strict as assert } from "node:assert";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

import {
  DONATE_MIN_USD,
  DONATE_URL,
  donateHealthy,
  publishCustomAmount,
} from "../custom-amount.mjs";

const links = () => [
  { platform: "kofi", url: "https://ko-fi.com/x" },
  { platform: "stripe", url: "https://buy.stripe.com/a", tiers: [{ amount_usd: 5, url: "u" }] },
];

test("healthy: the Stripe link gains custom_url and custom_min_usd", () => {
  const l = links();
  const touched = publishCustomAmount(l, { healthy: true });
  assert.equal(touched.platform, "stripe");
  assert.equal(l[1].custom_url, DONATE_URL);
  assert.equal(l[1].custom_min_usd, DONATE_MIN_USD);
  assert.equal("custom_url" in l[0], false);
});

test("unhealthy: a previously published custom_url is removed", () => {
  const l = links();
  l[1].custom_url = DONATE_URL;
  l[1].custom_min_usd = 1;
  publishCustomAmount(l, { healthy: false });
  assert.equal("custom_url" in l[1], false);
  assert.equal("custom_min_usd" in l[1], false);
});

test("no Stripe link: nothing to publish on, nothing thrown", () => {
  assert.equal(publishCustomAmount([{ platform: "kofi", url: "k" }], { healthy: true }), null);
  assert.equal(publishCustomAmount(undefined, { healthy: true }), null);
});

test("donateHealthy is true only on a 200 from /health", async () => {
  const seen = [];
  const answer = (status) => async (url) => {
    seen.push(url);
    return { status };
  };
  assert.equal(await donateHealthy(answer(200)), true);
  assert.equal(await donateHealthy(answer(503)), false);
  assert.equal(await donateHealthy(answer(404)), false);
  const down = async () => {
    throw new Error("ENOTFOUND");
  };
  assert.equal(await donateHealthy(down), false);
  assert.equal(seen[0], `${DONATE_URL}/health`);
});

// A player looked for Google Pay, did not see it, and left without tipping
// (2026-12-22). App builds up to 2026.12.17 list only links without preset
// amounts and search their names and methods, so the wallets the tip checkout
// takes stand there as a row of their own, after the tip link publishCustomAmount
// must keep finding first.
test("the wallets the tip checkout takes are a row of their own, after the tip link", async () => {
  const { links } = JSON.parse(await readFile(new URL("../manifest.json", import.meta.url), "utf8"));
  const tip = links.findIndex((l) => l.platform === "stripe");
  assert.ok(links[tip].tiers.length > 0, "the tip link leads with its amounts");
  const row = links.findIndex((l) => l.platform === "Google Pay, Apple Pay");
  assert.ok(row > tip, "the wallet row follows it");
  assert.equal(links[row].url, links[tip].url, "same checkout, so a newer app can drop the row");
  assert.ok(!links[row].tiers, "a row with amounts would replace the tip card");
  for (const name of ["Cash App Pay", "Amazon Pay", "Link", "card"]) assert.ok(links[row].methods.includes(name), name);
});
