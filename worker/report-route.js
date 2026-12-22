// R-OSL.3 (D1001): `POST /report`, anyone's report of a card on the wall.
//
// A report names a card the way the wall shows it and gives one reason from
// a fixed list (reports.mjs). The card hides on the aggregator's next run and
// stays hidden until the owner reviews it (overrides.json -> report_reviews).
//
// No proof is asked for: a reader on the website has no license, and the
// report only asks the owner to look. Nothing about the reporter is stored or
// logged: no address, no header, no license. What reaches the repo is the
// card's folded name, the reason counts and a time, in reports.json.
//
// Bounded writes: one card's entry is written at most every
// REPORT_WRITE_INTERVAL_S, and a card already off the wall (or never on it)
// answers `no_card` without a write, so reporting every card over and over
// costs at most one commit per card per interval.

import { addReport, checkReport, fold } from "../reports.mjs";
import { gh, json as jsonBody, readRepoJson, toB64Utf8 } from "./card-route.js";

// The site's report button posts from the browser as a simple request (a text
// body, no preflight); this header lets it read the answer. Nothing here
// depends on who is asking, so any origin may.
const json = (body, status = 200) => jsonBody(body, status, { "access-control-allow-origin": "*" });

const REPORTS_PATH = "reports.json";
const MANIFEST_PATH = "manifest.json";
const MAX_BODY_BYTES = 2048;

const REPORTS_COMMENT =
  "Reports of supporter wall cards (R-OSL.3, D1001), written by the doorman Worker's POST /report and read by aggregate.mjs, which hides a reported card until the owner reviews it. Keyed by the card's case-folded name; each entry holds the reason counts and the last time. Nothing about who reported is kept. To show a card again, add its name and the review time to overrides.json -> report_reviews.";

/** `POST /report`. `now` is injectable for the tests. */
export async function handleReport(request, env, { now = Date.now() } = {}) {
  const text = await request.text();
  if (text.length > MAX_BODY_BYTES) return json({ error: "too_large" }, 413);
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    return json({ error: "bad_json" }, 400);
  }
  const checked = checkReport(body);
  if (checked.error) return json(checked, 400);

  if (!env.GH_TOKEN || !env.GH_REPO) return json({ error: "not_configured" }, 503);

  const manifest = await readRepoJson(env, MANIFEST_PATH);
  if (manifest.failed) return json({ error: "upstream" }, 502);
  const onWall = (manifest.data?.supporters ?? []).some((c) => fold(c?.name) === fold(checked.name));
  if (!onWall) return json({ error: "no_card" }, 404);

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const file = await readRepoJson(env, REPORTS_PATH);
    if (file.failed) return json({ error: "upstream" }, 502);
    const { reports, write } = addReport(file.data?.reports ?? {}, { ...checked, now });
    // Inside the window the report is already on file; say so and write nothing.
    if (!write) return json({ ok: true });
    const sorted = Object.fromEntries(Object.entries(reports).sort(([a], [b]) => a.localeCompare(b)));
    const content = `${JSON.stringify({ _comment: REPORTS_COMMENT, reports: sorted }, null, 2)}\n`;
    const put = await gh(env, REPORTS_PATH, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "report: a wall card was reported",
        content: toB64Utf8(content),
        ...(file.sha ? { sha: file.sha } : {}),
      }),
    });
    if (put.ok) return json({ ok: true });
    if (put.status !== 409 && put.status !== 422) return json({ error: "upstream" }, 502);
  }
  return json({ error: "upstream" }, 502);
}
