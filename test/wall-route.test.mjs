// polyvox-vrc R-PQB.5: GET /wall, the supporters list as it is on main now.
//
// What this pins: GitHub is asked at most every FRESH_S per location and always
// names the version it is asked about, which costs nothing of the token's hour; an
// app that has the list gets a 304; and when GitHub is down the last list stays.

import { strict as assert } from "node:assert";
import { test } from "node:test";

import doorman from "../worker/kofi-doorman.js";
import { FRESH_S, handleWall } from "../worker/wall-route.js";

const ENV = { GH_TOKEN: "gh", GH_REPO: "owner/repo" };
const T0 = Date.parse("2026-12-27T12:00:00Z");

/** One Cloudflare location's cache, and a GitHub that has one version of the list. */
function world() {
  const kept = new Map();
  const w = {
    list: '{"v":1}', etag: '"one"', down: false, asked: [],
    cache: {
      match: async (at) => kept.has(at) ? new Response(kept.get(at).text, { headers: kept.get(at).headers }) : undefined,
      put: async (at, res) => void kept.set(at, { text: await res.text(), headers: [...res.headers] }),
    },
    fetch: async (url, init) => {
      w.asked.push(init.headers["If-None-Match"] ?? null);
      assert.equal(new URL(url).pathname, "/repos/owner/repo/contents/manifest.json");
      assert.equal(init.headers.Accept, "application/vnd.github.raw+json");
      if (w.down) throw new Error("no way there");
      if (init.headers["If-None-Match"] === w.etag) return new Response(null, { status: 304 });
      return new Response(w.list, { headers: { etag: w.etag } });
    },
  };
  return w;
}

async function get(w, { at = T0, headers = {}, env = ENV } = {}) {
  const real = globalThis.fetch;
  globalThis.fetch = w.fetch;
  try {
    const res = await handleWall(new Request("https://doorman.example/wall", { headers }), env, { now: at, cache: w.cache });
    return { status: res.status, text: await res.text(), etag: res.headers.get("etag") };
  } finally {
    globalThis.fetch = real;
  }
}

test("a new list is there within seconds, and GitHub is asked only about what is new", async () => {
  const w = world();
  assert.deepEqual(await get(w), { status: 200, text: '{"v":1}', etag: '"one"' });
  await get(w, { at: T0 + FRESH_S * 1000 - 1 });
  assert.deepEqual(w.asked, [null], "the second one came out of the copy");
  await get(w, { at: T0 + FRESH_S * 1000 });
  assert.deepEqual(w.asked, [null, '"one"'], "asked about the version it has");
  await get(w, { at: T0 + FRESH_S * 1000 + 1 });
  assert.equal(w.asked.length, 2, "an unchanged list is fresh again");

  [w.list, w.etag] = ['{"v":2}', '"two"'];
  assert.equal((await get(w, { at: T0 + 2 * FRESH_S * 1000 })).text, '{"v":2}');
});

test("an app that has the list gets no body", async () => {
  const w = world();
  assert.deepEqual(await get(w, { headers: { "if-none-match": '"one"' } }), { status: 304, text: "", etag: '"one"' });
  assert.equal((await get(w, { headers: { "if-none-match": 'W/"one"' } })).status, 304, "as Cloudflare names it on a compressed answer");
  assert.equal((await get(w, { headers: { "if-none-match": '"older"' } })).status, 200);
});

test("the last list stays while GitHub does not answer", async () => {
  const w = world();
  w.down = true;
  assert.equal((await get(w)).status, 502);
  w.down = false;
  await get(w);
  w.down = true;
  assert.deepEqual(await get(w, { at: T0 + 3_600_000 }), { status: 200, text: '{"v":1}', etag: '"one"' });
  assert.equal((await get(w, { env: {} })).status, 503);
});

test("the door is on the custom domain alone, and the others stay as they were", async () => {
  const w = world();
  const [realFetch, realCaches] = [globalThis.fetch, globalThis.caches];
  [globalThis.fetch, globalThis.caches] = [w.fetch, { default: w.cache }];
  try {
    const status = async (url, init) => (await doorman.fetch(new Request(url, init), ENV)).status;
    assert.equal(await status("https://doorman.getpolyvox.com/wall"), 200);
    assert.equal(await status("https://polyvox-kofi-doorman.someone.workers.dev/wall"), 405);
    assert.equal(await status("https://doorman.getpolyvox.com/"), 405);
    assert.equal(await status("https://doorman.getpolyvox.com/card"), 405);
    assert.equal(w.asked.length, 1);
  } finally {
    [globalThis.fetch, globalThis.caches] = [realFetch, realCaches];
  }
});
