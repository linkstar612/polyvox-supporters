# polyvox-supporters

Live data for the **Polyvox VRC** Supporters page. The app fetches
[`manifest.json`](./manifest.json) (a plain public `GET`, no auth) and renders
the funding-goal bars, the donation links, and the supporter wall from it. A
GitHub Action rebuilds it on a schedule for Stripe, and within seconds of a
Ko-fi donation, so both move without shipping an app update.

It's kept **separate** from the release repo on purpose, since this repo holds a Stripe API
key and a bot that commits on every donation, and neither belongs anywhere near
the software-update channel.

## What's here

| File | Role |
|---|---|
| `manifest.json` | The live data the app polls (schema 1). Rebuilt by the Action, so don't hand-edit goals or supporters. The two top-level `cn_alipay_url` / `cn_wechat_url` keys are the exception, hand-kept payloads of the mainland wallet codes, which `aggregate.mjs` parses and writes back untouched (see the app repo's `docs/CN-QR-DONATION-SETUP.md`). |
| `aggregate.mjs` | Folds Stripe + Afdian + `ledger.json` + `overrides.json` into the goal totals and the wall, and pulls the tester roster from the license mint. |
| `goals.mjs` | Sums each goal bar. A `monthly` goal counts the current UTC month only (see [Goal totals](#goal-totals)). |
| `afdian.mjs` | The Afdian (爱发电) rail, with signing, paging, and the order/sponsor split. Importable with no side effects, which is what makes it testable. |
| `test/` | `npm test` (`node --test "test/**/*.test.mjs"`). No dependencies. |
| `ledger.json` | Append-only record of donations Stripe cannot see. One entry per payment. |
| `ledger-append.mjs` | Adds one entry from a `repository_dispatch` payload; dedupes and strips anything not allowlisted. |
| `card-link.mjs` | Ties a supporter's PC, or a donation code they sent us, to their card on the wall. |
| `installs.mjs` | Asks the license mint which code each known PC has now, since a license is renewed every week and its code with it. |
| `cn-record.mjs` | Turns a WeChat / Alipay bill line into a ledger entry and hands it to `ledger-append.mjs`. The manual half of the mainland rail. |
| `overrides.json` | A standing per-goal $ nudge (added every month on a monthly goal), the CNY rate, the Afdian goal, and the tester-wall approval and strike lists. |
| `wall.mjs` | Splits the opted-in roster into what is approved and what is waiting. |
| `wall-pending.json` | Opted-in testers waiting for the owner. Rebuilt every run; a queue, never a roster. |
| `rebuild.mjs` | One rebuild of `manifest.json` from every rail. GitHub Actions runs it through `aggregate.mjs`, the doorman through `worker/rebuild-now.js`. |
| `unnamed.mjs` | Whose payment one without a name is: the card of its install, or the name typed there since. |
| `worker/rebuild-now.js` | The same rebuild inside the doorman, as one commit on main, a few seconds after a payment or a saved card. Needs `STRIPE_RESTRICTED_KEY` on the Worker, the value the Action has. The Action still runs after it. |
| `worker/index.js` | What wrangler deploys: `kofi-doorman.js`, and `SupportersBell`, which the payment server (polyvox-vrc `worker/usage-gateway`) rings when a Founder pack or a tip is paid on HGM LLC's Stripe account. |
| `worker/kofi-doorman.js` | Cloudflare Worker that turns a Ko-fi webhook into a `repository_dispatch`. |
| `worker/donate/donate.js` | Cloudflare Worker that mints a one-time Stripe Checkout Session for the amount the app asked for and redirects to it. The custom-amount rail; no cap below Stripe's own. |
| `custom-amount.mjs` | Publishes the minter's URL on the manifest's Stripe link (`custom_url`, `custom_min_usd`) only while `worker/donate` answers `/health` with 200. |
| `.github/workflows/aggregate.yml` | Runs the above on dispatch, on cron (~2×/hour), and on demand. |

## How a donation reaches the app

```
Ko-fi ──webhook──▶ Cloudflare Worker ──repository_dispatch──▶ Action
                   (verifies token,                            │
                    DROPS the email,                    ledger-append.mjs
                    honours is_public)                         │
Stripe ◀──polled by the cron───────────────────────────▶ aggregate.mjs
                                                               │
                                                    commit manifest.json
                                                               │
                                    raw.githubusercontent.com/…/manifest.json
                                                               │
                                          app polls it (get_supporters_manifest)
```

Ko-fi is push-only with no read API, and its webhook cannot set an
`Authorization` header, which is exactly what `repository_dispatch` needs.
That gap is the only reason the Worker exists.

## Goal totals

A goal with `"kind": "monthly"` counts only records whose `month` is the
current UTC month, so its bar starts over at 00:00 UTC on the 1st. Any other
kind counts every record. Stripe, Afdian and Ko-fi stamp `month` in UTC; a
hand-written ledger entry, `cn-record.mjs` included, takes the month on the
bill. The wall still reads every month, so card levels and month strips are
unaffected.

`manual_usd` in `overrides.json` is added on every run, so on a monthly goal it
lands in every month. A one-off lump sum goes in `ledger.json` with its month
and `name: ""`.

**Stripe subscription renewals count in the month they are paid.** A "Fund
monthly" subscription makes one Checkout Session, at signup, and each renewal
after that is a paid invoice with `billing_reason: subscription_cycle`.
`stripe.mjs` books each renewal on the goal and the card of the session that
started its subscription. The signup invoice is never counted twice, since its
session already carries that money. A renewal whose subscription no session
started is skipped and counted in the run log. Ko-fi renewals are counted too, since
the doorman forwards every `Subscription` payment.

## First of the month

The `first_of_month` trophy goes to everyone who gave on the 1st. In a month
nobody opened on the 1st it goes to that month's earliest payment, and if that
payment was anonymous the month stays unclaimed (a donation code on it still
unlocks the trophy in that donor's app). It is earned once per person, like
the others, and shows no amount.

It reads `at`, when the money moved. Stripe takes it from the Checkout Session
(a renewal from the invoice's `paid_at`), Afdian from the order and Ko-fi from the webhook's `timestamp`, all in UTC. A
hand entry carries the time on its bill with the zone (`cn-record.mjs` writes
`+08:00`), and the day is read on that clock, so a WeChat payment at 07:00 on
the 1st in Beijing counts as the 1st. The earliest payment is compared as an
instant, across clocks.

A payment with no `at` cannot be placed. It never takes away somebody's 1st,
but while one sits in a month, nobody is named that month's first, and the run log
lists those months as "scored on the 1st only". The Ko-fi entries from July to
September 2026 predate `at`, so those months can only be won on the 1st.

## Wall order and bands

The wall is ranked by what each person has given in total, across every rail
(R-DON.14). `place` is 1 for the most and the supporters array is published in
that order; a tie goes to more months supported, then the earlier `since`, then
the name. `band` reads the same total against five steps named after Google
Play's tiers, which the app draws as materials.

| band | total |
|---|---|
| bronze | under $10 |
| silver | $10 |
| gold | $25 |
| platinum | $50 |
| diamond | $100 |

These are the defaults. The steps the wall uses are `overrides.json` ->
`bands` (R-OJJ.10), one map the owner edits, for example `"diamond": 150`;
a band left out keeps its default, and a step below the one before it is
ignored. The resolved steps are published as `manifest.bands` so the app's
legend follows them.

A band once reached is kept. `bands-earned.json` records the highest band each
supporter reached at the steps in force at the time, keyed by the case-folded
card name, and the wall shows the higher of that and today's band. A run never
removes an entry, so raising Diamond later leaves everybody already on Diamond
there, while a newcomer at the same total gets the lower band. Each run logs
the cards held up by an earned band (`held by an earned band: none` means
today's steps alone give every card its band). To correct one, edit its entry.

No amount is published. The order and the band show a range, the figure stays
inside `cards.mjs`, and `test/cards.test.mjs` fails if a row ever carries one.
`level` (months supported) stays on every card for apps from before the band.
There is no founder trophy and no founders list; every card comes from a
payment.

## A supporter's own card edit (R-OJJ.11)

A supporter can set a display name, a tagline, an accent, a background and a
VRChat profile picture on their own card from inside Polyvox. The app POSTs to
the doorman's `/card` route (`worker/card-route.js`) with the install's
license file as the proof.

**Why the license and not the donation code.** The `PV-` code is 30 bits.
`manifest.unlocks` publishes SHA-256 of every code, which inverts by trying
all 2^30 in seconds, and a code typed into a payment memo sits in
`ledger.json` in plain text. So the route verifies the license's Ed25519
signature against the two keys every build ships, refuses the transferable
license (it is in every binary), and derives the code itself. The license is
never stored or forwarded.

What it writes. `card-edits.json`, through the contents API with the doorman's
`GH_TOKEN`, keyed by SHA-256 of the code (the same key `manifest.unlocks`
uses), holding only the chosen fields and a time. That push runs the
aggregator, which puts the edit onto the card the code names
(`applyCardEdits` in `cards.mjs`, every field checked again with
`card-edit.mjs`). A code names the card it owns; the hashes that do are
published as `manifest.card_codes`, and the preset lists as
`manifest.card_presets`. A card can be saved again after 20 seconds.

Another device of the same person (polyvox-vrc R-PQB.4). A card saved on a
phone or a Steam Deck goes up from there. The install the person paid from
signs with its device key that their other devices may send its card. They get
that word through the person's sealed Sync and send it as `for`, beside their
own license, and the card is filed under the install that signed, which has to
be on the list. The word is `v1.<public half>.<last second it holds>.<signature>`
over `polyvox-card-word-v1\n<public half>\n<last second>`. It opens this route
alone and is not kept.

Who owns a card (security audit 2026-12-15). The name on a payment is free
text, so it proves nothing about who paid. The first donation code ever paid
under a card's name owns that card, and `card-owners.json` keeps it: `owners`
maps the case-folded name to the SHA-256 of that code, the aggregator adds new
names in payment order and never changes one already there. Another code that
later pays under an owned name still adds its money to the card, but it
cannot edit the card, does not unlock its trophies and does not take its
Founder number. A code that owns two cards edits neither.

**A card nobody can edit yet.** A payment without a code (a WeChat or Alipay
collection code, a tip with no note) puts a name on the wall that no install
owns, and the app then keeps that person's card on their PC. They ask from the
app's Card page, which sends their code to the owner's Discord channel. Once
you know it is them, tie it:

```
bun card-link.mjs "<name on the wall>" PV-XXXXXX    # commits and pushes card-owners.json
bun card-link.mjs "<name on the wall>" --pc <Machine Code>   # a PC of the license list we know is theirs
bun card-link.mjs "<name on the wall>" --license <file>      # a license we issued by hand
bun card-link.mjs                                    # who has no code yet
```

It adds the code's hash under `approved`, which also serves a supporter's
second PC. To hand a card to a different code, edit its `owners` entry.

The app's license is renewed every week, and each renewal is another code. So
every run asks the license mint which code each known PC has now and keeps the
answer under `now` in `card-owners.json`. `card_codes` lists all of them, and
`card_alias` tells the doorman under which one a card is stored. `--pc` and
`--license` need `MINT_ADMIN_TOKEN`. The mint is asked with hashes, never with a
name, and no Machine Code is written into this repo.

To revert a card, add its name (as paid or as edited) or its key to
`overrides.json` -> `card_edit_reverts`. The supporter can clear their own
edit with `{"clear": true}`.

## A Supporter Pass on a card (R-PIY.8)

A pass is a purchase and no gift, so it adds nothing to a card's band. While it
runs it opens the looks its level promises: Silver the social links, Gold and
Platinum the moving frames as well.

The app sends the pass's own license (`pass`) with the edit. The doorman checks
the payment server's signature, the last day, and that it was issued to the
same machine as the app license beside it (`pass.mjs`), then drops it. A pass
that fails any of these reads as no pass. `card-edits.json` keeps
`pass: { level, until, since, at }` with the edit: `until` is the pass's last
day, and the first aggregator run after it takes the look off again. The
answer's `by_pass` names the fields gifts alone would not have opened, which the
app takes off the cards it draws itself when the pass ends. The app
sends `{"renew": true, "pass": ...}` with the best pass it still holds when one
renews or was refunded, and leaves `pass` out when it holds none.

Somebody who never gave can save a card too, under a name nobody on the wall
wears (`name_needed`, `name_taken`). It goes after the givers as a Bronze card (`passCards` in `cards.mjs`),
stays without the look when the pass ends, and its key is in
`manifest.pass_codes` so its owner can edit it again.

## Social links, moving frames and the band ladder (R-OSL.3, D1001)

A card can list up to three social links, one per platform, from a fixed
list: X, Bluesky, YouTube, Twitch, TikTok, Bilibili, pixiv, BOOTH, Instagram
and a VRChat profile. The supporter gives a handle only; `card-edit.mjs`
checks it against the platform's own pattern and builds the link from that
platform's address (`socialUrl`). A typed URL is refused, never repaired, and
the wall publishes only links built this way. Socials need the 18+ box
(`adult: true`): the supporter says they are 18 or older before their links
go up.

Gold cards can also wear a moving frame (`shimmer`, `aurora`, `lantern`). A card
of any band can have one color of its own (`accent_hex`, `#rrggbb`): the app opens
it after 60 days of use, because colors are earned and never sold.

Who may set what follows the card's band, Bronze to Diamond (`ladder.mjs`).
Socials need Silver and a moving frame needs Gold
(`PERK_TIERS` in `card-edit.mjs`), and Gold and up is the catalog's
Gold step (its id was `patron` until 2026-12-23). A live pass counts as its
level's band where that is higher (above). The aggregator publishes each
editable card's band above Bronze as `manifest.card_ladder` (keyed like `card_codes`), the doorman refuses a
perk above it with `tier_required` before writing anything, and
`applyCardEdits` drops it again.

What a card can wear is the app's catalog (`data/cards` there, copied here by
`card-catalog-sync.mjs`; run it again when the app's changes). Each part says
what opens it. What is earned by using the app is counted on the player's
machine, a season's goal included, so both sides here take the app's word for
it. What is paid is checked here: a step or a Founder number against the card, a
part that comes with a Supporter Pass (`pass`) against a pass of any level that
runs today, and the developers' own words and picture (`pack`) open for nobody else. A shut
part comes off by itself and the rest of the card stays (R-POZ.14).

`manifest.founder_codes` lists the codes whose card holds a Founder number, by
hash like `card_codes`, so the app can open the Founder parts before the card is
ever saved.

## The list as it is now (polyvox-vrc R-PQB.5)

`GET https://doorman.getpolyvox.com/wall` answers with `manifest.json` as it is
on main, at most 5 seconds old (`worker/wall-route.js`).
`raw.githubusercontent.com` keeps each answer for five minutes, so a card just
saved was out of sight that long. The app asks here while the wall is on screen
and reads GitHub's copy when this door does not answer.

## Reporting a card (R-OSL.3)

Anyone can report a card on the wall with `POST /report` on the doorman
(`worker/report-route.js`): `{"name": "<card as shown>", "reason": "adult" |
"scam" | "hate" | "impersonation" | "other"}`. No proof is asked for, since a
reader on the website has no license. The route writes `reports.json` (the
card's case-folded name, the reason counts and the last time; nothing about
who reported), at most once per card every 10 minutes, and answers `no_card`
for a name not on the wall.

The aggregator hides a reported card on its next run and counts it in
`manifest.hidden_cards`. To show it again after a look, add the card's name and
the time you reviewed it to `overrides.json` -> `report_reviews`, for example
`{"Ann": "2026-12-20T09:00:00Z"}`. A later report hides it again only if the
supporter changed the card after your review. To take the card's own edit off
instead, use `card_edit_reverts` as above.

## Developers (R-PKT.3)

The people who make Polyvox have every perk and a card of their own.
`overrides.json` -> `developers` lists them:

```json
"developers": [{ "name": "Polyvox", "codes": ["<sha256 of PV-XXXXXX>"] }]
```

`name` is what the card reads until its owner picks a display name, and
`codes` holds the hash of the donation code of each install they use, made with
the command above. A license that is issued again has a new code, so add the
new hash then.

A developer is not a supporter. Their card is published as
`manifest.developers`, apart from `supporters`, so it takes no place on the
wall, no Founder number and no part in a goal, and an app or a site that does
not know the field does not draw it. It appears once they save a card from the
app, and goes away when they clear it. They pick the band it wears (the edit's
`band`, Diamond when they pick none); the doorman refuses a `band` from anybody
else. `manifest.developer_codes` is how the doorman knows them.

## Guild card titles (R-OXB.4, R-OXB.6, R-OXB.7)

The same `/card` route also takes a nameplate, an emblem, up to three stamps
and a chained title. Every one is an id from the guild card catalog, and a
title is a list of word ids in a pattern, never typed text, so the wall can
only show words the catalog wrote. The catalog is written and translated in
the app (polyvox-vrc `data/cards`); `card-catalog.mjs` is a copy, refreshed
with `node card-catalog-sync.mjs <polyvox-vrc>/data/cards`.
`test/card-titles.test.mjs` fails when the copy renders any title differently
from the app.

What is checked where. The doorman (`card-edit.mjs`, `card-titles.mjs`)
refuses a wrong shape as `invalid_field`, and an unknown id, a word in the
wrong slot, a refused word pair or a title over the length limit in any
language as `title_refused` with the code the app shows. The aggregator also
holds the card, so it drops a plate, stamp or title word the card has not
earned by tier, founder or badge, keeping the rest of the edit. Play progress
(level, totals, languages, quests, Study and season words) lives on the
player's machine and is trusted to the editor's own check for now: cosmetic
only, since every word is still the catalog's.

Backdrops, motifs, frames and stats (R-OXB.5). `background` takes any of the
catalog's sixteen backdrops (the first seven are the original presets, colors
unchanged; `card_presets.backgrounds` is derived from the catalog), `motif` and
`frame` take a catalog id or nothing, and `stats` is the owner's strip
(`{ langs: [{code, band}], heard_h, spoken_h, streak }`), shape-checked against
the catalog's `stats` limits as `invalid_field:stats`; its numbers are the
owner's app's word. A backdrop, motif or frame with a tier or Founder unlock
(`founders_night`, `gilt`, `lattice`, the moving frames) is dropped by the
aggregator like a plate the card has not earned. The Lighthouse look (the
`beacon` frame and nameplate, the word `w.lighthouse_keeper`) and the
`lantern_wave` emblem need a card whose `founder_kind` is `founder_plus`: its
owner bought Founder+, whatever earned the card its number.

## The two sides of a card (R-PPB.6)

A press turns a card over. Three more fields of the same `/card` edit say how:

- `turn`, how it turns over, and `hover`, what it does under a pointer. Both are
  ids from the app's `data/cards/motion.json`, which `card-catalog-sync.mjs`
  copies into `card-catalog.mjs` as `CARD_MOTION`. A hover that says something
  takes a language after a colon (`hello:ja`). An effect with a tier or Founder
  unlock is dropped by the aggregator like a plate the card has not earned, a
  live pass opens the Gold ones while it runs, and an effect earned by play is
  the owner's app's word, like every other play unlock.
- `study`, the code of the owner's Study progress card: ten characters, nothing
  else. The back of the card opens that progress card at the community service
  when somebody turns it, so no level, streak or count is ever in
  `card-edits.json` or `manifest.json`. Its owner picks what the progress card
  shows and takes it down in Study, and the back is empty from then on. The app
  sends the code only after its owner switched the back on.

Everything is checked by `lookShape` (the shape) and `lookRefused` (the unlock)
in `card-edit.mjs`; `test/card-motion.test.mjs` pins it.

## One-time setup

1. Make a restricted Stripe key in Dashboard → Developers → API keys → *Create
   restricted key*. Grant **read** on *Checkout Sessions* and *Invoices*;
   everything else **None**, including *Payment Intents* and *Subscriptions*.
   `stripe.mjs` only ever lists Checkout Sessions and paid invoices, and reads
   `payment_intent` as the plain string id the list
   response already carries, and it never expands or retrieves the intent, so
   granting that permission would widen the key for nothing. Also grant
   **read** on *Charges* and *Disputes*: a Checkout Session stays "paid"
   after a refund or a chargeback, so `stripeReversals` lists the charges
   refunded in full and the disputes lost or still open, and the aggregator
   leaves those payments out of the goals and the wall. A key without them
   still runs, with a warning, and counts those payments as before. Copy the
   `rk_live_…`. Never use your `sk_live_` secret key here.
2. Add it here as a secret in **Settings → Secrets and variables → Actions → New
   repository secret**, named `STRIPE_RESTRICTED_KEY`. Never commit the key.
3. Map your links to goals by editing `LINK_TO_GOAL` at the top of
   `aggregate.mjs` with your Payment Link ids. That is the **`plink_…`** on the
   link's own page (or `GET /v1/payment_links`), *not* the `buy.stripe.com/…`
   slug from the address bar. Anything unmapped (quick-donate tiers, custom
   amount) funds `living`.
4. Deploy the Ko-fi doorman. The instructions are in the header comment of
   [`worker/kofi-doorman.js`](./worker/kofi-doorman.js).
5. Add the name field to checkout (this is what makes the wall opt-in for
   Stripe). On each Payment Link, add an **optional** text custom field with the
   key `displayname`, labeled something like *"Name for the supporters wall
   (leave blank to stay anonymous)"*. Blank is anonymous; the money still counts. Stripe derives the field key from the label and permits alphanumerics only, so a label of "Display name" yields the key displayname, with no underscore; it must match NAME_FIELD in aggregate.mjs.
6. Run it once from **Actions → aggregate-supporters → Run workflow**.
7. Switch on custom amounts (the app's "Custom amount" field) by deploying
   [`worker/donate`](./worker/donate/donate.js) and giving it a second restricted
   key, this one with **write** on *Checkout Sessions* and nothing else. From
   `worker/donate`, run `npx wrangler deploy`, then
   `npx wrangler secret put STRIPE_RESTRICTED_KEY`. That is the whole switch,
   the next Action run sees `/health` answer 200 and publishes `custom_url` on
   the Stripe link, and the app shows the field on its next manifest poll.
   Until then the manifest carries no `custom_url` and the app shows no field.
   Sessions the minter creates already carry the optional `displayname` field
   and the app's `client_reference_id`, so `aggregate.mjs` counts them like any
   Payment Link payment.
8. Make Stripe payments land in minutes (live since 2026-10-12) in Workbench
   → Webhooks → *Add destination*, payload style **Thin**, events
   `v1.checkout.session.completed`, `v1.checkout.session.async_payment_succeeded`
   and `v1.invoice.paid`, type *Webhook endpoint*, URL
   `https://polyvox-kofi-doorman.terry61295.workers.dev/stripe`. Then, from
   `worker/`, `npx wrangler secret put STRIPE_WEBHOOK_SECRET` with the
   destination's `whsec_…`. Thin payloads carry no donor details; the doorman
   checks the signature and dispatches `stripe-payment`, and the Action polls
   Stripe as usual. *Ping* on the destination page should show `200 OK`. Without
   it the cron still catches every payment, just hours later.
   That destination is on the old "Polyvox VRC" account. HGM LLC's webhook goes
   to the payment server, which rings `SupportersBell` (`worker/index.js`)
   through a service binding once a Founder pack, Founder+ or a tip is paid.
9. 3D Secure (on since 2026-10-12) means Radar → Rules → *Request 3DS if 3D
   Secure is supported for card* is enabled, which covers every Payment Link;
   `worker/donate` asks for it on custom amounts itself
   (`request_three_d_secure=any`). A card with no 3D Secure still pays.

Until the Stripe secret exists the Action still runs. It just skips the Stripe
rail and applies the ledger and overrides. Nothing breaks.

## Point the app at it

`MANIFEST_URL` in the app's `src-tauri/src/commands/supporters.rs` and
`native/app/src/supporters_data.rs` already points at this file's raw URL.

```
https://raw.githubusercontent.com/linkstar612/polyvox-supporters/main/manifest.json
```

The founders wall in the Polyvox world reads a copy of that one file at
`https://linkstar612.github.io/polyvox-supporters/manifest.json`, since VRChat
loads text from `*.github.io` and not from the address above. The `wall-list`
workflow puts it there after every rebuild that changed it.

For testing without a rebuild, launch the app with
`POLYVOX_SUPPORTERS_MANIFEST_URL=<that URL>`.

## Recording a donation by hand

Patreon, pixiv and BOOTH have no read API and no webhook we can receive, so they
are hand-appended. Add an entry to `ledger.json` and let the Action rebuild.

```json
{
  "id": "patreon:2026-07-alex",
  "platform": "patreon",
  "month": "2026-07",
  "at": "2026-07-12T21:05:00+09:00",
  "amount": 10,
  "currency": "USD",
  "goal": "living",
  "name": "Alex",
  "link": "",
  "recurring": true
}
```

`id` must be unique, since it is the dedupe key. `name: ""` counts toward the goal
without naming anyone. `at` is the payment time from the receipt, with its zone
(a bare `2026-07-12` works when there is no time); it must fall inside `month`.
Leave it off and the entry still counts, but its month can then only be won on
the 1st ([First of the month](#first-of-the-month)).

### BOOTH orders

BOOTH never shows the shop a digital buyer's name, so its orders are recorded
anonymous from the order mail itself, and `node booth-record.mjs --mbox <inbox mbox>`
turns each paid "Someone placed an order on your shop" mail into
`booth:<id>` through `ledger-append.mjs` (`--dry-run` to preview, a `.eml` path
works too). It needs the receiving server's DKIM pass for booth.pm. On the
owner's PC the "Polyvox BOOTH orders" task runs it every 30 minutes against
Thunderbird's copy of the inbox and pushes what it adds. A buyer who asks to be
named gets `name` set by hand, as below.

An order number opens what was bought in the Polyvox app, so it is not written here:
the id is a hash of it under a key on the owner's PC (`--id-key`). To find the entry of
a buyer who tells you their number, run
`node booth-record.mjs --id-of <order number> --id-key <file>` and look for that id.
The three orders recorded before 2026-12-22 carry their plain number and open nothing.

### …including a Stripe payment that predates the poller

If you record a **Stripe** payment by hand, one that arrived before
`STRIPE_RESTRICTED_KEY` was configured, add its PaymentIntent as `stripe_pi`.

```json
{ "id": "stripe:pi_3Twkkw…", "platform": "stripe", "…": "…",
  "stripe_pi": "pi_3Twkkw…" }
```

Without it the payment is counted **twice** the moment the poller goes live,
since the ledger knows a `pi_…` and the poller sees a `cs_…`, so they cannot match on
`id` alone. `stripe_pi` is what makes `aggregate.mjs` skip that session.

### Naming someone later

Everyone in `ledger.json` with `name: ""` is anonymous, counted but never shown.
To name them once they have said yes, set `name` on **every** entry that is
theirs (that is what groups a person across months) and let the Action rebuild.
Removing a name is the same edit in reverse.

A name that arrived on a live rail (a Stripe display name, an Afdian sponsor
name) is not in `ledger.json` and cannot be edited there, since the poller pulls it
fresh on every run. Map it in `overrides.json` → `aliases` instead, keyed by
the name as the rail delivered it, valued by the name the card wears.

```json
"aliases": { "Name typed on Stripe": "Name on the wall" }
```

Both sides are case-folded. The aliased records fold onto the existing card
(one card, both rails, `two_rails` earned), and a donation code they carried
unlocks that card's trophies for the install that made it when that code owns
the card (`card-owners.json`): if the card already had another code, add this
one under `approved`. Removing the alias splits the cards again on the next
run.

### A Stripe payment with the name left blank

A blank name is anonymous, with one exception that needs no edit. A payment
made from the app's Supporters tab carries the install's donation code
(`client_reference_id`), and when that code already carries a name on any
rail, the payment joins that card (`linkByCode` in `cards.mjs`). A code that
has carried two different names links nothing.

A payment made from a plain `buy.stripe.com` link carries no code. When its
donor tells you it was theirs, record it by hand with its PaymentIntent (the
**Payment ID** on the payment's page in the dashboard) as `stripe_pi`, so the
poller skips the anonymous session and this line counts instead.

```json
{ "id": "stripe:pi_3Twkkw…", "platform": "stripe", "month": "2026-07",
  "at": "2026-07-12T21:05:00+09:00", "amount": 5, "currency": "USD",
  "goal": "living", "name": "Alex", "link": "", "recurring": false,
  "stripe_pi": "pi_3Twkkw…", "note": "who confirmed it, and when" }
```

The same line with `name: ""` (and no `PV-` code in `note`) keeps a coded
payment off its card, for a donor who asks for that.

## Recording a WeChat or Alipay payment

**Nothing polls these, and nothing ever will.** アたる's WeChat and Alipay
collection codes are *personal* codes tied to her own account. Neither wallet
exposes an API for one, so a payment scanned into it is invisible to
`aggregate.mjs` until a human writes it down. Until that entry exists the goal
bars have not moved and the donor is nowhere on the wall.

So the rail is a person and one command.

1. **The payer** scans the code in the app's Supporters tab. The card tells them
   to type the name they want shown into the payment memo (微信 付款备注 /
   支付宝 备注) and to leave it blank to stay anonymous. That memo is the only
   consent the wall ever gets from this rail.
2. **アたる** forwards the bill lines whenever she likes (a screenshot of
   微信 收款小账本 / 支付宝 账单 is enough) with the platform, date, time, yuan, and the
   memo if there was one. The masked payer name the bill shows (`*饭`) is not
   part of it.
3. **The owner** records each line with `cn-record.mjs`, which builds the entry
   and hands it to `ledger-append.mjs` (same validation and dedupe as the Ko-fi
   path), then commits `ledger.json`. The Action rebuilds the goal bars on its
   next tick, or right away from **Actions → aggregate-supporters → Run
   workflow**.

```
node cn-record.mjs wechat 2026-09-05 16:52 66                      # anonymous
node cn-record.mjs alipay 2026-09-05 20:14 20 --name "小明"         # memo said 小明
node cn-record.mjs --batch lines.txt                              # one payment per line, "#" comments
node cn-record.mjs wechat 2026-09-05 16:52 66 --dry-run           # print the entry, write nothing
```

A batch file is the same four fields per line, with the memo name quoted.

```
# platform  date        time   yuan  [--name "memo"]
wechat      2026-09-05  16:51  1
wechat      2026-09-05  16:52  66
wechat      2026-09-05  19:10  1     --name "我心态很差"   # memo; also an existing Ko-fi wall name
```

This is the entry it writes

```json
{
  "id": "wechat:2026-09-05-1652-66.00",
  "platform": "wechat",
  "month": "2026-09",
  "at": "2026-09-05T16:52:00+08:00",
  "amount": 66,
  "currency": "CNY",
  "goal": "living",
  "name": "",
  "link": "",
  "recurring": false
}
```

- Record the yuan, not the dollars. `currency: "CNY"` and the raw amount;
  `aggregate.mjs` converts through `overrides.json` → `fx.cny_per_usd`
  (patched over the manifest's own snapshot). Converting by hand and writing
  `USD` freezes that day's rate into the ledger forever. If you must record USD,
  divide by the same `cny_per_usd` and say so in a `note`.
- **`id` is `platform:date-HHMM-amount`**, built from the bill line, so the same
  line recorded twice is refused by `ledger-append.mjs` and two payments of the
  same amount in the same minute need a hand-edited id. Times are as printed in
  her bill (Asia/Shanghai); they only feed the id.
- `name` is the memo, or nothing. No memo is anonymous, and the money still
  counts. A memo is the payer choosing the name they want shown, whatever it
  reads like (the 19:10 line's 我心态很差 is a wall name that was already
  opted in through Ko-fi). `cn-record.mjs` refuses only what cannot be a chosen
  name, so a string starting with `*` (the bill's masked payer), a six-digit run
  (phone, account) or a handle. `--goal` picks the bar; every rail defaults to
  `living`.
- A donation code in the memo goes in `note`, never in `name`. The app shows
  the payer a code (`PV-` and six characters) to type after their name, and
  `cards.mjs` reads it from `note` to unlock the card's trophies in the app that
  made it. `ledger-append.mjs` drops `note`, so add it by hand once
  `cn-record.mjs` has written the entry (`alipay:2026-09-27-2008-80.00` is the
  first one).
- **Never put a WeChat ID, an Alipay account, a phone number or memo text that
  is not the chosen name or a donation code in this file.** It is world-readable
  and mirrored by anyone who cloned it.

给 アたる 的说明（可直接转发）

1. 收到打赏后不用马上处理。攒一批（比如每周一次）把「微信 收款小账本」或
   「支付宝 账单」截图发给 Terry 就行，需要的只有微信/支付宝、日期、时间、
   金额、以及付款人写的备注（如果有）。
2. 付款人在备注里写的内容，就是他希望在支持者墙上显示的名字（写什么都算）；
   没写备注就匿名，金额照样计入目标。
3. 账单上带星号的付款人姓名（比如 `*饭`）、微信号、手机号都不需要，也不会被
   记录。

Refresh `fx.cny_per_usd` and `fx.as_of` in `overrides.json` when the rate has
drifted enough to matter. It applies to the Afdian rail as well.

A currency that `manifest.json` → `fx.rates` does not list counts as $0, and
the run log names it (`No FX rate for …`). Add its rate there to count it.

## Afdian (爱发电)

The one CN rail that moves the bars by itself. Orders fund the goal named by
`overrides.json` → `afdian_goal`; sponsors (who carry a display name) become
cards on the wall. Both are polled by the same cron that polls Stripe.

The one owner step is on afdian.com. Open the creator dashboard's developer
page (开发者 / API), copy the **user id** and the **token**, then add both here as
Actions secrets.

| Secret | Value |
|---|---|
| `AFDIAN_USER_ID` | The developer user id from that page |
| `AFDIAN_TOKEN` | The token from that page. Rotating it there requires updating it here. |

Both or neither. With either missing, `aggregate.mjs` prints
`AFDIAN_USER_ID / AFDIAN_TOKEN not set. Afdian orders and sponsors skipped` and
publishes every other rail as usual.

Some details worth knowing

- Money is `total_amount`, in CNY. `show_amount` is the pre-discount price
  and would over-report; an order paid with a redeem code has `total_amount`
  `0.00` and is dropped, because no money arrived.
- Orders are anonymous and sponsors are named. An order carries a user id and
  no display name, so orders only feed the total. The name on a card comes from
  `query-sponsor`, which is the same name Afdian already shows publicly on the
  creator page. There is no separate consent flag on that endpoint, so
  `overrides.json` → `wall_exclude` is the strike list, so add a name to it and the
  next rebuild drops the card while keeping the money.
- A standing plan is a patron. Afdian has no auto-renew, so a sponsor
  holding a `current_plan` is someone who chose to renew, and that is what earns
  the recurring chip. No amount ever reaches the app per person.
- **An Afdian order recorded by hand** uses the id `afdian:<out_trade_no>`,
  which is what stops the poller counting it again.

## The opt-in pre-alpha tester wall (R-DON.6)

`manifest.testers` is a roster of people who *asked* to be acknowledged as early
testers **and whom the owner then approved**. It is not derived here.
`aggregate.mjs` reads `GET /wall` from the license mint Worker, which is the only
thing that can check an Ed25519 signature against the shipped keys.

Opting in through the app is a **request**. Nothing is published until its key is
in `overrides.json` → `wall_approved`, so an unreviewed name cannot appear on a
page the owner publishes under their own name.

| Secret | Value |
|---|---|
| `MINT_ADMIN_TOKEN` | The same value as the Worker's `ADMIN_TOKEN` secret. |

Set `MINT_BASE_URL` as an Actions *variable* only if the Worker ever moves.

- Unset is safe. The run prints
  `MINT_ADMIN_TOKEN not set. Tester wall skipped` and leaves `manifest.testers`
  exactly as the last good run wrote it. An unreachable Worker does the same and
  logs an error rather than failing the run, since this script also publishes the
  donation totals, and failing it over a badge would cost a donation its record.
- Four fields per person, and the endpoint returns nothing else.

  ```json
  { "id": "a1b2c3d4e5f60718", "name": "Sam", "badge": "prealpha", "since": "2026-07-04" }
  ```

  No machine code, no license, no role. A value that never crosses the wire
  cannot end up in this public file by mistake. `id` is the approval key; only
  `name`, `badge` and `since` reach `manifest.testers`.
- **`overrides.json` → `wall_exclude`** strikes someone already approved,
  matching either the key or the display name (case-folded), and beats an
  approval. Leaving instead of being struck is `DELETE /wall/opt-in` from the
  app, which is theirs to do.

### Approving a tester

1. Every run rewrites **`wall-pending.json`** with everyone who has opted in and
   is not yet approved, and prints one `PENDING` line each plus a count.

   ```
   PENDING a1b2c3d4e5f60718  prealpha since 2026-07-04  Zoe
   Tester wall: 0 published, 1 awaiting approval (copy a key above into overrides.json → wall_approved to publish it)
   ```

2. To publish someone, copy their **`key`** into `overrides.json` →
   `wall_approved` and commit. The next run moves them into `manifest.testers`
   and drops them from the pending file.
3. To turn someone down, or to remove someone already published, add their key
   or their name to `wall_exclude`. It beats an approval and it also drops them
   from `wall-pending.json`, so the same decision is not offered again on every
   run. Leaving an entry pending is not a rejection, it is a decision not yet
   made, and it stays visible until one is.

`wall-pending.json` is **public**, like everything else in this repo, so an
opt-in is visible before it is approved. That is within what the tester agreed
to (they asked to be shown), but it means the gate controls the app's supporter
wall, not the existence of the request.

The key is a one-way digest of the machine code, computed by the Worker. It is
stable across a rename, which is why approval is not keyed on the display name,
and it is not the machine code, which is the seat key and does not belong in a
public file.

## Notes

- Nobody is named without opting in. Ko-fi's `is_public` flag and Stripe's
  blank-able `displayname` field are the two consent gates, and
  `ledger-append.mjs` allowlists the fields that may be written at all. The
  donor's Ko-fi *message* is never forwarded. It was written to the developer,
  not to a public wall.
- `manifest.json` is rebuilt, not patched. A name added to it by hand will
  be gone on the next run; put the payment in `ledger.json`.
- Amounts never reach the app per person. The manifest carries aggregate USD
  per goal and a tier chip per supporter; the amount that earned the tier stays
  in `ledger.json`.
- Cron lags, since GitHub's free scheduler runs 10–45 min late and skips under
  load, so Stripe donations show within ~an hour. The Ko-fi path does not wait
  on cron and dispatches right away.
