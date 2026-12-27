// The list rebuilt right here, the moment somebody pays or saves a card
// (polyvox-vrc R-PRT.4).
//
// It is the rebuild GitHub Actions runs (rebuild.mjs), on main's files as they
// are now, put back as one commit on top of them. The Action takes about 25
// seconds, most of them to start, and so long the app kept selling people what
// they had just bought. It still runs after this one: it knows the licenses
// that were renewed (MINT_CARD_TOKEN), and it is the way back when this fails.
//
// Needs STRIPE_RESTRICTED_KEY, the same read-only keys the Action has. Without
// it nothing runs here and the wall waits for the Action, as it did before.

import { addEntry } from "../ledger-entry.mjs";
import { rebuild } from "../rebuild.mjs";

/// Every file a rebuild reads. One that does not exist yet reads as missing.
const FILES = [
  "manifest.json",
  "overrides.json",
  "ledger.json",
  "card-owners.json",
  "card-edits.json",
  "bands-earned.json",
  "founders.json",
  "founders-assigned.json",
  "reports.json",
];

/// Somebody else's commit came first this many times: the Action does it then.
const TRIES = 4;

const api = (env, path, { method = "GET", body, accept = "application/vnd.github+json" } = {}) =>
  fetch(`https://api.github.com/repos/${env.GH_REPO}/${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${env.GH_TOKEN}`,
      Accept: accept,
      "User-Agent": "polyvox-kofi-doorman",
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });

async function asked(res, what) {
  if (!res.ok) throw new Error(`GitHub ${what}: ${res.status}`);
  return res.json();
}

/** main's newest commit, its tree and the files of it. */
async function readMain(env) {
  const { commit } = await asked(await api(env, "branches/main"), "branch");
  const files = new Map();
  await Promise.all(FILES.map(async (path) => {
    const res = await api(env, `contents/${path}?ref=${commit.sha}`, { accept: "application/vnd.github.raw+json" });
    if (res.status === 404) return;
    if (!res.ok) throw new Error(`GitHub ${path}: ${res.status}`);
    files.set(path, await res.text());
  }));
  return { sha: commit.sha, tree: commit.commit.tree.sha, files };
}

/** `changed` as one commit on `head`: false when main moved on in between. */
async function commit(env, head, changed, message) {
  const tree = await asked(await api(env, "git/trees", {
    method: "POST",
    body: { base_tree: head.tree, tree: changed.map(([path, content]) => ({ path, mode: "100644", type: "blob", content })) },
  }), "tree");
  const made = await asked(await api(env, "git/commits", { method: "POST", body: { message, tree: tree.sha, parents: [head.sha] } }), "commit");
  const moved = await api(env, "git/refs/heads/main", { method: "PATCH", body: { sha: made.sha, force: false } });
  if (moved.status === 422 || moved.status === 409) return false;
  await asked(moved, "main");
  return true;
}

/** What the list says, without the time it was built at. */
const said = (text) => JSON.stringify({ ...JSON.parse(text ?? "{}"), updated_at: "" });

/** Whether `next` holds less than `have`. A payment or a saved card never takes
 *  anybody off the wall, so a list that got shorter means this place could not
 *  see something the Action can. */
export function shorter(have, next) {
  const [a, b] = [have, next].map((text) => JSON.parse(text ?? "{}"));
  return (
    (b.supporters ?? []).length < (a.supporters ?? []).length ||
    (b.founders?.sold ?? 0) < (a.founders?.sold ?? 0) ||
    (b.card_codes ?? []).length < (a.card_codes ?? []).length
  );
}

/** One rebuild of main's list. `entry` is a Ko-fi payment that is not in the
 *  ledger yet. Answers `{ ok, why, committed }` and throws when GitHub or
 *  Stripe does not answer; then nothing was written. */
export async function rebuildNow(env, { entry } = {}) {
  if (!env.STRIPE_RESTRICTED_KEY || !env.GH_TOKEN || !env.GH_REPO) return { ok: false, why: "not_configured" };
  for (let attempt = 0; attempt < TRIES; attempt += 1) {
    const head = await readMain(env);
    const files = new Map(head.files);
    if (entry) files.set("ledger.json", addEntry(files.get("ledger.json"), entry).text);
    await rebuild({
      readText: async (path) => {
        if (!files.has(path)) throw new Error(`no ${path}`);
        return files.get(path);
      },
      writeText: async (path, text) => void files.set(path, text),
      env: { STRIPE_RESTRICTED_KEY: env.STRIPE_RESTRICTED_KEY },
      // Asking the donate Worker from here gets no answer (a Worker cannot fetch
      // another one of its account over workers.dev), and no answer would take
      // the amount field away. The Action asks it.
      donateOn: async (links) => (links ?? []).some((l) => l.custom_url),
    });
    const [have, next] = [head.files, files].map((m) => m.get("manifest.json"));
    if (shorter(have, next)) return { ok: false, why: "shorter" };
    const changed = [...files].filter(([path, text]) => text !== head.files.get(path) && (path !== "manifest.json" || said(text) !== said(have)));
    if (!changed.length) return { ok: true, committed: false };
    if (await commit(env, head, changed, "wall: rebuilt as somebody paid or saved a card")) return { ok: true, committed: true };
  }
  return { ok: false, why: "main_moved" };
}

/** [`rebuildNow`] after the answer went out. It never fails the request behind
 *  it: the Action that was asked for as well does the same work later. */
export function rebuildSoon(ctx, env, options) {
  ctx?.waitUntil(
    rebuildNow(env, options).then(
      (out) => out.ok || out.why === "not_configured" || console.error(`rebuild here left to the Action: ${out.why}`),
      (e) => console.error(`rebuild here failed, left to the Action: ${e.message}`),
    ),
  );
}
