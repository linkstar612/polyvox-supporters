#!/usr/bin/env bun
// Ties a PC to its owner's card on the wall (polyvox-vrc R-PQB.1, R-PQB.3).
//
// A payment without a code (a WeChat or Alipay collection code, a Ko-fi tip)
// puts a name on the wall that no install can edit: the app keeps that
// person's card on their PC and sends nothing. Once we know which PC is theirs,
// or they sent us their code from the app's Card page:
//
//   bun card-link.mjs "<name>" PV-XXXXXX            the code they sent
//   bun card-link.mjs "<name>" --pc <Machine Code>  a PC of the license list
//   bun card-link.mjs "<name>" --license <file>     a license we issued by hand
//   bun card-link.mjs ... --dry-run                 say what it would do
//   bun card-link.mjs                               who has no code yet
//
// `--pc` and `--license` need MINT_ADMIN_TOKEN: the license mint knows the code
// of each PC and remembers it from then on, so the card follows the PC through
// every renewal of its license (installs.mjs). The Machine Code goes to the mint
// only, never into this repo.
//
// The name on a payment is free text and the wall is public, so anybody can
// ask for any card. Ask the person themselves, where you know them, before you
// tie one.
//
// It adds the code's hash to card-owners.json -> `approved` in a throwaway
// worktree on origin/main and pushes, so the state of this checkout does not
// matter. That push runs the aggregator, and their app offers "Save and
// upload" the next time it reads the wall's list.

import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { cardCodes, fold, hashCode } from "./cards.mjs";
import { codeHash, donationCode } from "./worker/card-route.js";

const OWNERS = "card-owners.json";
const CODE = /^PV-[A-Z2-7]{6}$/;
const MINT = process.env.MINT_BASE_URL ?? "https://polyvox-license-mint.terry61295.workers.dev";

/** `file` (card-owners.json) with `code`, or its `hash`, tied to the card
 *  `name`: `{ file, hash }`, with `already` when it was tied before, or
 *  `{ error }`. `cards` are the wall's names as they were paid, case-folded
 *  (bands-earned.json), which an edited display name does not change. */
export function linkCode(file, { name, code, hash: known, cards }) {
  const typed = String(code ?? "").trim().toUpperCase();
  if (!known && !CODE.test(typed)) return { error: `"${code}" is not a code: PV- and six letters or digits from 2 to 7` };
  const key = fold(name);
  if (!cards.includes(key)) return { error: `nobody on the wall paid as "${name}"` };
  const hash = known ?? hashCode(typed);
  const held = cardCodes(file).get(hash);
  if (held === key) return { file, hash, already: true };
  // A code with two cards edits neither (cards.mjs `cardCodes`).
  if (held) return { error: `that code already edits the card "${held}"` };
  const approved = { ...file.approved, [key]: [...(file.approved?.[key] ?? []), hash] };
  return { file: { ...file, approved }, hash };
}

/** The names on the wall that no code can edit. */
export function unlinked(file, cards) {
  const linked = new Set(cardCodes(file).values());
  return cards.filter((name) => !linked.has(name));
}

/** The hash of the code a PC has now, which the mint keeps from here on. A PC
 *  still on a license we issued by hand has no code the mint knows, so a made-up
 *  hash stands for it until its first license from the mint. */
export async function hashOfPc(machine, { token = process.env.MINT_ADMIN_TOKEN, base = MINT, fetch = globalThis.fetch } = {}) {
  const now = await askForPc({ machine_codes: [machine], keep: true }, { token, base, fetch });
  const pc = Object.values(now)[0];
  if (!pc) throw new Error("that PC is not in the license list, or its license was revoked");
  if (pc.code) return pc.code;
  const code = randomBytes(32).toString("hex");
  await askForPc({ hand: [{ machine_code: machine, code }] }, { token, base, fetch });
  return code;
}

/** The hash of the code a hand-issued license gives, from the file we sent. The
 *  mint is told whose it is, so it finds the PC once it renews. */
export async function hashOfLicense(text, { token = process.env.MINT_ADMIN_TOKEN, base = MINT, fetch = globalThis.fetch } = {}) {
  const code = await codeHash(await donationCode(text));
  await askForPc({ hand: [{ machine_code: JSON.parse(text).hwid_hash, code }] }, { token, base, fetch });
  return code;
}

async function askForPc(body, { token, base, fetch }) {
  if (!token) throw new Error("MINT_ADMIN_TOKEN is not set");
  const res = await fetch(`${base}/admin/card-codes`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`the license mint answered ${res.status}`);
  return (await res.json()).now;
}

function git(cwd, ...args) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", windowsHide: true });
  if (r.status !== 0) throw new Error(`git ${args[0]}: ${r.stderr.trim()}`);
  return r.stdout;
}

async function main() {
  const dry = process.argv.includes("--dry-run");
  const [name, second] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
  const [byPc, byLicense] = ["--pc", "--license"].map((flag) => process.argv.includes(flag));
  const code = byPc || byLicense ? undefined : second;
  const here = import.meta.dirname;
  git(here, "fetch", "-q", "origin", "main");
  const published = (file) => JSON.parse(git(here, "show", `origin/main:${file}`));
  const cards = Object.keys(published("bands-earned.json").earned);
  if (!name) {
    console.log(`No code yet:\n  ${unlinked(published(OWNERS), cards).join("\n  ")}`);
    return 0;
  }
  const hash = byPc ? await hashOfPc(second) : byLicense ? await hashOfLicense(readFileSync(second, "utf8")) : undefined;
  const seen = linkCode(published(OWNERS), { name, code, hash, cards });
  if (seen.error) {
    console.error(seen.error);
    return 1;
  }
  if (seen.already || dry) {
    console.log(seen.already ? `${name} has that code already.` : `Would tie ${seen.hash.slice(0, 8)} to ${name}.`);
    return 0;
  }
  const dir = mkdtempSync(path.join(tmpdir(), "card-link-"));
  git(here, "worktree", "add", "-q", "--detach", dir, "origin/main");
  try {
    // The bot may publish in between, so a refused push starts again on its commit.
    for (let left = 3; ; left -= 1) {
      const at = path.join(dir, OWNERS);
      const next = linkCode(JSON.parse(readFileSync(at, "utf8")), { name, code, hash, cards });
      if (next.error) throw new Error(next.error);
      writeFileSync(at, `${JSON.stringify(next.file, null, 2)}\n`);
      git(dir, "commit", "-q", "-m", `cards: ${name} can edit their card`, OWNERS);
      try {
        git(dir, "push", "-q", "origin", "HEAD:main");
        break;
      } catch (e) {
        if (left === 1) throw e;
        git(dir, "fetch", "-q", "origin", "main");
        git(dir, "reset", "-q", "--hard", "origin/main");
      }
    }
  } finally {
    git(here, "worktree", "remove", "--force", dir);
  }
  console.log(`Tied. The list has it in about two minutes, and ${name}'s app then says "Save and upload" on the Card page.`);
  return 0;
}

if (import.meta.main) process.exit(await main());
