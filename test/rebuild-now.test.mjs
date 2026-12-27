// worker/rebuild-now.js: the list rebuilt inside the doorman, against a fake
// GitHub and a fake Stripe.
//
// What this pins: a payment puts its buyer on main in one commit, a commit that
// came first is kept, a list that got shorter or a rail that does not answer
// writes nothing, and nothing but GitHub and Stripe is asked.

import { strict as assert } from "node:assert";
import { createHmac } from "node:crypto";
import { test } from "node:test";

import doorman from "../worker/kofi-doorman.js";
import { rebuildNow, shorter } from "../worker/rebuild-now.js";
import { hashCode } from "../cards.mjs";
import { DONATE_URL } from "../custom-amount.mjs";

const ENV = { GH_TOKEN: "gh", GH_REPO: "owner/repo", STRIPE_RESTRICTED_KEY: "rk_old,rk_hgm" };
const GH = "https://api.github.com/repos/owner/repo/";
const PACK = {
  id: "cs_founder",
  created: Date.parse("2026-12-27T20:15:17Z") / 1000,
  mode: "payment",
  payment_status: "paid",
  payment_intent: "pi_founder",
  payment_link: "plink_hgm_founder",
  amount_total: 1000,
  currency: "usd",
  metadata: { founder: "founder", sku: "founder_pack" },
  client_reference_id: "PV-ABCDEF",
  custom_fields: [{ key: "displayname", text: { value: "Una" } }],
};

const text = (v) => `${JSON.stringify(v, null, 2)}\n`;
const repo = () => new Map(Object.entries({
  "manifest.json": text({
    schema: 1,
    updated_at: "2026-12-27T18:00:00.000Z",
    goals: [{ id: "living", kind: "monthly", target_usd: 500, current_usd: 0 }],
    links: [{ platform: "stripe", url: "https://buy.stripe.com/x", custom_url: "https://donate.example", custom_min_usd: 1 }],
    supporters: [],
    fx: { base: "USD", rates: { CNY: 6.7 } },
  }),
  "overrides.json": text({ manual_usd: {} }),
  "ledger.json": text({
    entries: [{ id: "kofi:1", platform: "kofi", month: "2026-08", at: "2026-08-04T05:00:00Z", amount: 5, currency: "USD", goal: "living", name: "Bo", link: "", recurring: false }],
  }),
  "card-owners.json": text({ owners: {}, approved: {}, now: {} }),
  "bands-earned.json": text({ earned: {} }),
  "founders.json": text({ cap: 500, launch: "2026-12-15" }),
  "founders-assigned.json": text({ assigned: [] }),
}));

/** Runs `fn` against main holding `files`. `sessions` is what the second Stripe
 *  account lists, `first` runs once right before main is moved. */
async function onMain(files, fn, { sessions = [PACK], stripe = 200, first } = {}) {
  const main = { sha: "c0", tree: "t0", files };
  const trees = new Map();
  const seen = [];
  const commits = [];
  const real = globalThis.fetch;
  const reply = (body, status = 200) => new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    seen.push(`${init.method ?? "GET"} ${url}`);
    const body = init.body ? JSON.parse(init.body) : null;
    if (url.startsWith("https://api.stripe.com/v1/")) {
      const what = url.slice("https://api.stripe.com/v1/".length).split("?")[0];
      if (what === "charges" || what === "disputes") return reply({ error: {} }, 403);
      if (stripe !== 200) return reply({ error: {} }, stripe);
      const mine = init.headers.Authorization === "Bearer rk_hgm" && what === "checkout/sessions" ? sessions : [];
      return reply({ data: mine, has_more: false });
    }
    if (url === `${GH}branches/main`) return reply({ commit: { sha: main.sha, commit: { tree: { sha: main.tree } } } });
    if (url.startsWith(`${GH}contents/`)) {
      const [path, query] = url.slice(`${GH}contents/`.length).split("?");
      assert.equal(query, `ref=${main.sha}`, "every file is read at one commit");
      return main.files.has(path) ? reply(main.files.get(path)) : reply({}, 404);
    }
    if (url === `${GH}git/trees`) {
      assert.equal(body.base_tree, main.tree);
      trees.set(`t${trees.size + 1}`, body.tree);
      return reply({ sha: `t${trees.size}` });
    }
    if (url === `${GH}git/commits`) {
      commits.push(body);
      return reply({ sha: `c${commits.length}`, tree: { sha: body.tree } });
    }
    if (url === `${GH}git/refs/heads/main`) {
      if (first) {
        first(main);
        first = null;
        return reply({ message: "Update is not a fast forward" }, 422);
      }
      const made = commits.at(-1);
      assert.deepEqual(made.parents, [main.sha]);
      for (const { path, content } of trees.get(made.tree)) main.files.set(path, content);
      Object.assign(main, { sha: body.sha, tree: made.tree });
      return reply({});
    }
    if (url === `${GH}dispatches`) return new Response(null, { status: 204 });
    throw new Error(`nobody should ask ${url}`);
  };
  const quiet = ["log", "warn", "error"].map((k) => [k, console[k]]);
  const said = [];
  for (const [k] of quiet) console[k] = (line) => void said.push(String(line));
  try {
    const out = await fn(main);
    return { out, main, seen, said, list: JSON.parse(main.files.get("manifest.json")), commits };
  } finally {
    globalThis.fetch = real;
    for (const [k, f] of quiet) console[k] = f;
  }
}

test("a paid Founder pack is on main in one commit, with the number, the card and the app's code", async () => {
  const { out, list, commits, main } = await onMain(repo(), () => rebuildNow(ENV));
  assert.deepEqual(out, { ok: true, committed: true });
  assert.equal(commits.length, 1);
  const una = list.supporters.find((s) => s.name === "Una");
  // Bo gave before launch, so theirs is the first number.
  assert.deepEqual([una.founder_no, una.founder_kind, una.band], [2, "founder", "silver"]);
  assert.ok(list.card_codes.includes(hashCode("PV-ABCDEF")));
  assert.ok(list.founder_codes.includes(hashCode("PV-ABCDEF")));
  assert.equal(list.founders.sold, 2);
  assert.equal(list.links[0].custom_url, DONATE_URL, "the amount field stays, and nobody asked its Worker");
  assert.deepEqual(JSON.parse(main.files.get("founders-assigned.json")).assigned.map((a) => a.key), ["bo", "una"]);
});

test("a commit that came first is kept, and the list is built on it", async () => {
  const first = (main) => {
    main.files.set("ledger.json", main.files.get("ledger.json").replace('"Bo"', '"Bobby"'));
    Object.assign(main, { sha: "someone", tree: "theirs" });
  };
  const { out, list } = await onMain(repo(), () => rebuildNow(ENV), { first });
  assert.deepEqual(out, { ok: true, committed: true });
  assert.deepEqual(list.supporters.map((s) => s.name).sort(), ["Bobby", "Una"]);
});

test("nothing new is no commit, and a second run after a payment is one", async () => {
  const { out, commits } = await onMain(repo(), async () => {
    await rebuildNow(ENV);
    return rebuildNow(ENV);
  });
  assert.deepEqual(out, { ok: true, committed: false });
  assert.equal(commits.length, 1);
});

test("a list that got shorter, a rail that does not answer and a missing key write nothing", async () => {
  // This place sees no session the Action saw: the buyer would drop off the wall.
  const filled = (await onMain(repo(), () => rebuildNow(ENV))).main.files;
  const less = await onMain(new Map(filled), () => rebuildNow(ENV), { sessions: [] });
  assert.deepEqual([less.out, less.commits.length], [{ ok: false, why: "shorter" }, 0]);
  assert.equal(shorter(text({ supporters: [{}, {}] }), text({ supporters: [{}] })), true);
  assert.equal(shorter(text({ supporters: [{}] }), text({ supporters: [{}] })), false);

  const down = await onMain(repo(), () => rebuildNow(ENV).catch((e) => e.message), { stripe: 500 });
  assert.match(down.out, /Stripe/);
  assert.equal(down.commits.length, 0);

  const bare = await onMain(repo(), () => rebuildNow({ ...ENV, STRIPE_RESTRICTED_KEY: undefined }));
  assert.deepEqual([bare.out, bare.seen], [{ ok: false, why: "not_configured" }, []]);
});

test("a Ko-fi payment goes into the ledger with the same commit, once", async () => {
  const entry = { id: "kofi:2", platform: "kofi", month: "2026-12", at: "2026-12-27T21:00:00.000Z", amount: 3, currency: "USD", goal: "living", name: "Kit", recurring: false, email: "k@k.example" };
  const { list, main, commits } = await onMain(repo(), async () => {
    await rebuildNow(ENV, { entry });
    return rebuildNow(ENV, { entry });
  }, { sessions: [] });
  assert.ok(list.supporters.some((s) => s.name === "Kit"));
  const { entries } = JSON.parse(main.files.get("ledger.json"));
  assert.equal(entries.filter((e) => e.id === "kofi:2").length, 1);
  assert.doesNotMatch(main.files.get("ledger.json"), /email|k\.example/);
  assert.equal(commits.length, 1);
});

test("a signed Stripe event rebuilds here and asks the Action as well; a failure here is no failure there", async () => {
  const SECRET = "whsec_test";
  const event = JSON.stringify({ type: "v1.checkout.session.completed" });
  const t = Math.floor(Date.now() / 1000);
  const sig = createHmac("sha256", SECRET).update(`${t}.${event}`).digest("hex");
  const ring = async () => {
    const later = [];
    const res = await doorman.fetch(
      new Request("https://doorman.example/stripe", { method: "POST", headers: { "stripe-signature": `t=${t},v1=${sig}` }, body: event }),
      { ...ENV, STRIPE_WEBHOOK_SECRET: SECRET },
      { waitUntil: (p) => later.push(p) },
    );
    await Promise.all(later);
    return res.status;
  };
  const good = await onMain(repo(), ring);
  assert.equal(good.out, 200);
  assert.ok(good.list.supporters.some((s) => s.name === "Una"));
  assert.equal(good.seen.filter((s) => s === `POST ${GH}dispatches`).length, 1);
  const bad = await onMain(repo(), ring, { stripe: 500 });
  assert.equal(bad.out, 200);
  assert.ok(bad.said.some((line) => line.includes("left to the Action")));
  assert.equal(bad.seen.filter((s) => s === `POST ${GH}dispatches`).length, 1);
});

// R-PRT.9: the name at the checkout is optional, and a buyer who left it empty had a number and nothing to see.
test("a pack bought without a name opens the app's card, and the name typed there gets the number", async () => {
  const hash = hashCode("PV-ABCDEF");
  const { custom_fields: _, ...blank } = PACK;
  const bought = await onMain(repo(), () => rebuildNow(ENV), { sessions: [blank] });
  assert.ok(!bought.list.supporters.some((s) => s.founder_no === 2), "nobody knows a name yet");
  assert.deepEqual(bought.list.unnamed_codes, [hash]);
  for (const codes of ["card_codes", "founder_codes"]) assert.ok(bought.list[codes].includes(hash), codes);
  assert.deepEqual([bought.list.card_ladder[hash], bought.list.founder_numbers[hash]], ["silver", 2]);

  const files = new Map(bought.main.files);
  files.set("card-edits.json", text({ edits: { [hash]: { name: "Una", background: "dusk", at: "2026-12-27T20:30:00.000Z" } } }));
  const { list, main } = await onMain(files, () => rebuildNow(ENV), { sessions: [blank] });
  const una = list.supporters.find((s) => s.name === "Una");
  assert.deepEqual([una.founder_no, una.founder_kind, una.band, una.background], [2, "founder", "silver", "dusk"]);
  assert.deepEqual([list.founders.sold, list.unnamed_codes, list.founder_numbers[hash]], [2, [], 2]);
  assert.deepEqual(JSON.parse(main.files.get("founders-assigned.json")).assigned.map((a) => [a.no, a.key]), [[1, "bo"], [2, "una"]]);

  // The next run reads the name from the card's owner, and a cleared card keeps its place.
  const later = new Map(main.files);
  later.set("card-edits.json", text({ edits: { [hash]: { at: "2026-12-27T21:00:00.000Z" } } }));
  const cleared = (await onMain(later, () => rebuildNow(ENV), { sessions: [blank] })).list;
  assert.equal(cleared.supporters.find((s) => s.founder_no === 2)?.name.toLowerCase(), "una");
  assert.equal(cleared.founders.sold, 2);
});
