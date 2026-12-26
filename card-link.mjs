#!/usr/bin/env bun
// Ties a donation code somebody sent us to their card on the wall (polyvox-vrc
// R-PQB.1).
//
// A payment without a code (a WeChat or Alipay collection code, a Ko-fi tip)
// puts a name on the wall that no install can edit: the app keeps that
// person's card on their PC and sends nothing. They send us their code from
// the app's Card page, and once we know it is them:
//
//   bun card-link.mjs "<name>" PV-XXXXXX             tie it, on GitHub, at once
//   bun card-link.mjs "<name>" PV-XXXXXX --dry-run   say what it would do
//   bun card-link.mjs                                who has no code yet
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
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { cardCodes, fold, hashCode } from "./cards.mjs";

const OWNERS = "card-owners.json";
const CODE = /^PV-[A-Z2-7]{6}$/;

/** `file` (card-owners.json) with `code` tied to the card `name`:
 *  `{ file, hash }`, with `already` when it was tied before, or `{ error }`.
 *  `cards` are the wall's names as they were paid, case-folded
 *  (bands-earned.json), which an edited display name does not change. */
export function linkCode(file, { name, code, cards }) {
  const typed = String(code ?? "").trim().toUpperCase();
  if (!CODE.test(typed)) return { error: `"${code}" is not a code: PV- and six letters or digits from 2 to 7` };
  const key = fold(name);
  if (!cards.includes(key)) return { error: `nobody on the wall paid as "${name}"` };
  const hash = hashCode(typed);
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

function git(cwd, ...args) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", windowsHide: true });
  if (r.status !== 0) throw new Error(`git ${args[0]}: ${r.stderr.trim()}`);
  return r.stdout;
}

function main() {
  const dry = process.argv.includes("--dry-run");
  const [name, code] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
  const here = import.meta.dirname;
  git(here, "fetch", "-q", "origin", "main");
  const published = (file) => JSON.parse(git(here, "show", `origin/main:${file}`));
  const cards = Object.keys(published("bands-earned.json").earned);
  if (!name) {
    console.log(`No code yet:\n  ${unlinked(published(OWNERS), cards).join("\n  ")}`);
    return 0;
  }
  const seen = linkCode(published(OWNERS), { name, code, cards });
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
      const next = linkCode(JSON.parse(readFileSync(at, "utf8")), { name, code, cards });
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

if (import.meta.main) process.exit(main());
