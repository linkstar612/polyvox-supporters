// R-OSL.3 (D1001): a reported card hides until the owner looks, and a report
// keeps nothing about who sent it.

import { strict as assert } from "node:assert";
import { test } from "node:test";

import { REPORT_WRITE_INTERVAL_S, addReport, checkReport, hiddenCards, withoutReported } from "../reports.mjs";
import { handleReport } from "../worker/report-route.js";

const T0 = Date.parse("2026-12-02T12:00:00Z");
const iso = (ms) => new Date(ms).toISOString();

test("a report names a card and one reason from the list", () => {
  assert.deepEqual(checkReport({ name: " Ann ", reason: "scam" }), { name: "Ann", reason: "scam" });
  assert.deepEqual(checkReport({ name: "Ann", reason: "boring" }), { error: "invalid_field", field: "reason" });
  assert.deepEqual(checkReport({ name: "", reason: "scam" }), { error: "invalid_field", field: "name" });
  assert.deepEqual(checkReport({ name: "x".repeat(65), reason: "scam" }), { error: "invalid_field", field: "name" });
  assert.deepEqual(checkReport(null), { error: "invalid_field", field: "name" });
});

test("reports fold by name, count reasons, and write once per window", () => {
  let { reports, write } = addReport({}, { name: "Ann", reason: "adult", now: T0 });
  assert.ok(write);
  const again = addReport(reports, { name: "ANN", reason: "scam", now: T0 + 1000 });
  assert.equal(again.write, false);
  assert.equal(again.reports, reports);
  ({ reports, write } = addReport(reports, {
    name: "ann",
    reason: "scam",
    now: T0 + REPORT_WRITE_INTERVAL_S * 1000,
  }));
  assert.ok(write);
  assert.deepEqual(reports, {
    ann: { last_at: iso(T0 + REPORT_WRITE_INTERVAL_S * 1000), count: 2, reasons: { adult: 1, scam: 1 } },
  });
});

test("hidden until reviewed; a review sticks unless the card changes after it", () => {
  const reports = { ann: { last_at: iso(T0 + 2000), count: 1, reasons: { scam: 1 } } };
  assert.deepEqual([...hiddenCards({ reports })], ["ann"]);
  // Reviewed after the report: shows.
  assert.equal(hiddenCards({ reports, reviews: { Ann: iso(T0 + 3000) } }).size, 0);
  // Reported again after the review, card unchanged: still shows.
  const review = { Ann: iso(T0 + 1000) };
  assert.equal(hiddenCards({ reports, reviews: review }).size, 0);
  assert.equal(hiddenCards({ reports, reviews: review, editedAt: new Map([["ann", T0 + 500]]) }).size, 0);
  // Card changed after the review, then reported: hidden again.
  assert.deepEqual([...hiddenCards({ reports, reviews: review, editedAt: new Map([["ann", T0 + 1500]]) })], ["ann"]);
});

test("the wall drops a reported card under either of its names", () => {
  const before = [{ name: "Ann" }, { name: "Bo" }];
  const after = [{ name: "Ann the Bold" }, { name: "Bo" }];
  const reports = { "ann the bold": { last_at: iso(T0), count: 1, reasons: { hate: 1 } } };
  const out = withoutReported(before, after, { reports });
  assert.deepEqual(out, { wall: [{ name: "Bo" }], hidden: 1 });
  // The owner reviews it by its ledger name.
  const shown = withoutReported(before, after, { reports, reviews: { ann: iso(T0 + 1) } });
  assert.equal(shown.hidden, 0);
  // A report for a card not on the wall changes nothing.
  assert.equal(withoutReported(before, after, { reports: { zed: { last_at: iso(T0) } } }).hidden, 0);
});

// --- POST /report ----------------------------------------------------------------

const ENV = { GH_TOKEN: "gh", GH_REPO: "owner/repo" };

function fakeGitHub(supporters) {
  const files = new Map([["manifest.json", JSON.stringify({ supporters })]]);
  const puts = [];
  const fetch = async (url, init = {}) => {
    const path = new URL(url).pathname.replace("/repos/owner/repo/contents/", "");
    if ((init.method ?? "GET") === "PUT") {
      puts.push(path);
      files.set(path, Buffer.from(JSON.parse(init.body).content, "base64").toString("utf8"));
      return new Response("{}", { status: 200 });
    }
    if (!files.has(path)) return new Response("{}", { status: 404 });
    return Response.json({ content: Buffer.from(files.get(path)).toString("base64"), sha: "s" });
  };
  return { fetch, files, puts };
}

async function report(body, github, { env = ENV, now = T0, headers = {} } = {}) {
  const real = globalThis.fetch;
  globalThis.fetch = github.fetch;
  try {
    const res = await handleReport(
      new Request("https://doorman.example/report", {
        method: "POST",
        body: typeof body === "string" ? body : JSON.stringify(body),
        headers,
      }),
      env,
      { now },
    );
    return { status: res.status, cors: res.headers.get("access-control-allow-origin"), body: await res.json() };
  } finally {
    globalThis.fetch = real;
  }
}

test("POST /report writes the card's entry and nothing about the sender", async () => {
  const github = fakeGitHub([{ name: "Ann" }]);
  const r = await report({ name: "ann", reason: "adult", license: "secret-license" }, github, {
    headers: { "cf-connecting-ip": "203.0.113.9", "user-agent": "probe" },
  });
  assert.deepEqual([r.status, r.cors, r.body], [200, "*", { ok: true }]);
  const stored = github.files.get("reports.json");
  const parsed = JSON.parse(stored);
  assert.deepEqual(parsed.reports, { ann: { last_at: iso(T0), count: 1, reasons: { adult: 1 } } });
  for (const leak of ["203.0.113.9", "probe", "secret-license"]) assert.equal(stored.includes(leak), false, leak);
});

test("POST /report: a flood inside the window costs one write", async () => {
  const github = fakeGitHub([{ name: "Ann" }]);
  for (let i = 0; i < 5; i += 1) {
    const r = await report({ name: "Ann", reason: "scam" }, github, { now: T0 + i * 1000 });
    assert.equal(r.status, 200);
  }
  assert.deepEqual(github.puts, ["reports.json"]);
});

test("POST /report refuses a card not on the wall, a bad body and a missing setup", async () => {
  const github = fakeGitHub([{ name: "Ann" }]);
  const none = await report({ name: "Zed", reason: "scam" }, github);
  assert.deepEqual([none.status, none.cors, none.body], [404, "*", { error: "no_card" }]);
  assert.equal((await report("{", github)).status, 400);
  assert.equal((await report({ name: "Ann", reason: "nope" }, github)).status, 400);
  assert.equal((await report("x".repeat(3000), github)).status, 413);
  assert.equal((await report({ name: "Ann", reason: "scam" }, github, { env: {} })).status, 503);
  assert.deepEqual(github.puts, []);
});
