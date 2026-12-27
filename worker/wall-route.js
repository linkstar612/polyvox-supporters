// GET /wall: the supporters list as it is on main this moment (polyvox-vrc R-PQB.5).
//
// The apps read manifest.json from raw.githubusercontent.com, which keeps each
// answer for five minutes, so a card somebody had just saved stayed out of
// everybody's sight that long. GitHub's API gives the file as it is. A request
// that names the version it has (If-None-Match) and gets a 304 takes nothing
// from the token's 5,000 an hour, which the other doors need too, so one copy
// is kept per Cloudflare location and GitHub is asked about it every FRESH_S.
//
// The answer is the public file and nothing else, the same for everybody.

import { gh, json } from "./card-route.js";

/// How long a location answers from its copy before it asks for a newer one.
export const FRESH_S = 5;
/// How long the copy is kept to be asked about.
const KEEP_S = 86_400;
/// The copy's place in the cache. No door of this Worker has this address.
const COPY = "https://doorman.getpolyvox.com/wall/copy";

/** An ETag without its weak mark. Cloudflare marks ours weak where it compresses the answer,
 *  and the app names it back that way. */
const plain = (etag) => etag?.replace(/^W\//, "");

/** `now` and `cache` are injectable for the tests. */
export async function handleWall(request, env, { now = Date.now(), cache = caches.default } = {}) {
  if (!env.GH_TOKEN || !env.GH_REPO) return json({ error: "not_configured" }, 503);
  const kept = await cache.match(COPY);
  let list = kept && { etag: kept.headers.get("etag"), asked: Number(kept.headers.get("x-asked")), text: await kept.text() };

  if (!list || now - list.asked >= FRESH_S * 1000) {
    const res = await gh(env, "manifest.json", {
      headers: { Accept: "application/vnd.github.raw+json", ...(list?.etag ? { "If-None-Match": list.etag } : {}) },
    }).catch(() => null);
    if (res?.status === 200) list = { etag: res.headers.get("etag"), text: await res.text() };
    if (res?.status === 200 || (list && res?.status === 304)) {
      const headers = { "cache-control": `max-age=${KEEP_S}`, "x-asked": String(now), ...(list.etag ? { etag: list.etag } : {}) };
      await cache.put(COPY, new Response(list.text, { headers }));
    }
    // GitHub did not answer: the last list is better than none.
    if (!list) return json({ error: "upstream" }, 502);
  }

  const headers = {
    "content-type": "application/json; charset=utf-8",
    "cache-control": `public, max-age=${FRESH_S}`,
    ...(list.etag ? { etag: list.etag } : {}),
  };
  const same = list.etag && plain(request.headers.get("if-none-match")) === plain(list.etag);
  return same ? new Response(null, { status: 304, headers }) : new Response(list.text, { headers });
}
