// One donation as ledger.json keeps it, from a payload somebody sent us.
//
// ledger-append.mjs (the Action) and worker/rebuild-now.js (the doorman) both
// add entries through here. This is the last gate before a donor's name becomes
// world-readable, so it re-checks the two things the Worker already checked.
// Defence in depth is cheap here and a mistake is not retractable: the file is
// public and mirrored by anyone who cloned it.

/** `{ entry }`, with `ignored` when its time was no good, or `{ error }`. */
export function ledgerEntry(incoming) {
  // Allowlist, not blocklist: anything the Worker invents beyond these keys is
  // dropped rather than trusted. `email` is the field this exists to stop.
  const entry = {
    id: String(incoming.id ?? "").slice(0, 128),
    platform: String(incoming.platform ?? "").slice(0, 32),
    month: String(incoming.month ?? "").slice(0, 7),
    amount: Number(incoming.amount ?? 0),
    currency: String(incoming.currency ?? "USD").slice(0, 8).toUpperCase(),
    goal: String(incoming.goal ?? "living").slice(0, 32),
    name: String(incoming.name ?? "").trim().slice(0, 48),
    link: "",
    // NOT `Boolean(...)`: a dispatch sent as form fields (`gh api -f`, curl)
    // delivers the string "false", and `Boolean("false")` is true, which would
    // read as a standing subscription and promote a one-off donor to patron.
    recurring: incoming.recurring === true || incoming.recurring === "true",
    // Only set when a Stripe payment was recorded by hand before the poller was
    // switched on: it is how rebuild.mjs knows not to count it twice.
    ...(incoming.stripe_pi ? { stripe_pi: String(incoming.stripe_pi).slice(0, 64) } : {}),
  };
  if (!entry.id || !entry.platform || !/^\d{4}-\d{2}$/.test(entry.month)) return { error: "Malformed entry (id / platform / month)", entry };

  // When the money moved, for the first-of-the-month trophy (cards.mjs): a date,
  // or a date and time with its zone, on the same clock as `month`. A bad one is
  // dropped, never refused. The doorman has already answered Ko-fi by now, so a
  // refused entry is a donation nobody retries, and the trophy is not worth one.
  const at = String(incoming.at ?? "").trim();
  let ignored;
  if (at) {
    const shaped = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2}))?$/.test(at);
    if (shaped && !Number.isNaN(Date.parse(at)) && at.slice(0, 7) === entry.month) entry.at = at;
    else ignored = at.slice(0, 40);
  }
  if (!Number.isFinite(entry.amount) || entry.amount <= 0) return { error: "Non-positive amount", entry };
  return { entry, ...(ignored === undefined ? {} : { ignored }) };
}

/** ledger.json's `text` with `incoming` in it: `{ text, entry, added }`. Ko-fi
 *  retries a webhook it thinks failed, and a retry carries the same id, so one
 *  that is there already changes nothing. A malformed one throws. */
export function addEntry(text, incoming) {
  const read = ledgerEntry(incoming);
  if (read.error) throw new Error(read.error);
  const ledger = JSON.parse(text);
  if (ledger.entries.some((e) => e.id === read.entry.id)) return { text, ...read, added: false };
  ledger.entries.push(read.entry);
  return { text: `${JSON.stringify(ledger, null, 2)}\n`, ...read, added: true };
}
