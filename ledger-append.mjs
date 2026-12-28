// Append one donation to ledger.json from a repository_dispatch payload.
//
// The Ko-fi doorman tells GitHub Actions about each payment with a
// `repository_dispatch`, so the workflow runs this, then aggregate.mjs, then
// commits both. Reads the payload from LEDGER_ENTRY (raw JSON). What an entry
// may hold is ledger-entry.mjs, which the doorman uses as well.

import { readFile, writeFile } from "node:fs/promises";

import { addEntry, ledgerEntry } from "./ledger-entry.mjs";

const raw = process.env.LEDGER_ENTRY;
if (!raw) {
  console.error("LEDGER_ENTRY not set: nothing to append.");
  process.exit(1);
}

const incoming = JSON.parse(raw);
const { entry, error, ignored } = ledgerEntry(incoming);
if (error) {
  console.error(`${error}: refusing.`, entry);
  process.exit(1);
}
if (ignored !== undefined) console.warn(`Ignoring at "${ignored}": not a dated time inside ${entry.month}.`);

const { text, added } = addEntry(await readFile("ledger.json", "utf8"), incoming);
if (!added) {
  console.log(`Already recorded: ${entry.id}, no change.`);
  process.exit(0);
}
await writeFile("ledger.json", text);
console.log(`Recorded ${entry.platform} ${entry.amount} ${entry.currency} → ${entry.goal} (${entry.name ? "named" : "anonymous"})`);
