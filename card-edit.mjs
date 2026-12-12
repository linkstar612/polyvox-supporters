// R-OJJ.11: a supporter personalizes their own card from inside Polyvox.
//
// Shared by the doorman Worker (worker/card-route.js, which accepts an edit)
// and the aggregator (cards.mjs, which merges it), so the two can never
// disagree about what an edit may contain. No side effects and no Node-only
// imports: the Worker bundles this file as it is.
//
// What an edit can set is deliberately small: a display name, a short tagline,
// an accent and a background picked from the lists below, and optionally a
// VRChat profile picture URL on VRChat's own image hosts. There is no image
// upload and no free color, so nothing on the wall is something this repo
// would have to host or moderate as an image.
//
// R-OXB.4, R-OXB.6, R-OXB.7: a card can also wear a nameplate, an emblem, up
// to three stamps and a chained title. Each is an id from the guild card
// catalog (card-catalog.mjs, copied from the app), and a title is a list of
// catalog word ids, never typed text. card-titles.mjs renders and checks it.

/// Accent colors a card may wear. Ids are permanent: card-edits.json and
/// installed apps key on them, so a color is retuned here and never renamed.
export const CARD_ACCENTS = [
  { id: "rose", color: "#fb7185" },
  { id: "amber", color: "#fbbf24" },
  { id: "lime", color: "#a3e635" },
  { id: "emerald", color: "#34d399" },
  { id: "sky", color: "#38bdf8" },
  { id: "indigo", color: "#818cf8" },
  { id: "violet", color: "#a78bfa" },
  { id: "pink", color: "#f472b6" },
  { id: "slate", color: "#94a3b8" },
];

/// Card backgrounds, each a two-stop gradient drawn top-left to bottom-right.
/// Same permanence rule as the accents.
export const CARD_BACKGROUNDS = [
  { id: "midnight", from: "#0f172a", to: "#1e1b4b" },
  { id: "dusk", from: "#312e81", to: "#9d174d" },
  { id: "forest", from: "#052e16", to: "#166534" },
  { id: "ocean", from: "#082f49", to: "#0e7490" },
  { id: "ember", from: "#431407", to: "#9a3412" },
  { id: "plum", from: "#2e1065", to: "#6b21a8" },
  { id: "graphite", from: "#18181b", to: "#3f3f46" },
];

/// Field limits, in Unicode code points after trimming.
export const CARD_LIMITS = { name: 32, tagline: 60, avatar_url: 512 };

/// The hosts a VRChat profile picture is served from. `api.vrchat.cloud`
/// carries `/api/1/file/...` and `/api/1/image/...`; the others are VRChat's
/// file and asset CDNs. Exact host match over https only: a lookalike such as
/// `api.vrchat.cloud.example` is refused.
export const VRCHAT_IMAGE_HOSTS = [
  "api.vrchat.cloud",
  "files.vrchat.cloud",
  "assets.vrchat.com",
  "d348imysud55la.cloudfront.net",
];

/// How long a code waits between two accepted edits.
export const CARD_EDIT_INTERVAL_S = 600;

import { CARD_CATALOG, CARD_FORMS } from "./card-catalog.mjs";
import { checkLook } from "./card-titles.mjs";

/// Catalog ids are short lowercase words with dots or underscores.
const CATALOG_ID = /^[a-z0-9][a-z0-9_.]{0,39}$/;
/// A title's JSON, as the app sends it, stays small.
const TITLE_JSON_MAX = 512;

/// What the doorman can check without the card: everything but tier, founder
/// and badge unlocks (the aggregator checks those with the card in hand) and
/// play progress, which lives on the player's machine (card-titles.mjs).
export const DOORMAN_PROGRESS = Object.freeze({ trustPlay: true, trustCard: true });

/// What the aggregator checks a card's look against.
export function cardProgress(card) {
  const badges = Array.isArray(card?.badges) ? card.badges.map(String) : [];
  return {
    trustPlay: true,
    tier: String(card?.tier ?? ""),
    founder: Boolean(card?.founder_no) || badges.includes("founder"),
    founderPlus: Boolean(card?.founder_plus),
    badges,
  };
}

const ACCENT_IDS = new Set(CARD_ACCENTS.map((a) => a.id));
const BACKGROUND_IDS = new Set(CARD_BACKGROUNDS.map((b) => b.id));

// C0 and C1 controls, plus the bidi overrides and isolates, which can make a
// name render as something it is not.
const UNSAFE_TEXT = /[\u0000-\u001f\u007f-\u009f‪-‮⁦-⁩]/;

const length = (s) => [...s].length;

/// The published preset catalog, so the app draws a new preset without a
/// release.
export const CARD_PRESETS = {
  accents: CARD_ACCENTS,
  backgrounds: CARD_BACKGROUNDS,
  limits: CARD_LIMITS,
};

/** Whether `url` is an https URL on one of VRChat's own image hosts. */
export function isVrchatImage(url) {
  if (typeof url !== "string" || length(url) > CARD_LIMITS.avatar_url) return false;
  let u;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  return (
    u.protocol === "https:" &&
    !u.username &&
    !u.password &&
    !u.port &&
    VRCHAT_IMAGE_HOSTS.includes(u.hostname.toLowerCase())
  );
}

/** Check an edit as a request carried it.
 *
 *  Returns `{ edit }`, the normalized fields (an empty or absent field is left
 *  out, meaning "use the card's default"), or `{ error, field }` naming the
 *  first field that is wrong. A field of the wrong type is an error, not a
 *  silent drop: the editor shows what it sent, and a value it never stored
 *  would read as a bug. */
/** A title as a request carried it, in its saved shape, or null when the
 *  shape is wrong. A two-word array is the first release's title and reads as
 *  the default pattern. */
export function titleShape(raw) {
  if (Array.isArray(raw)) {
    if (raw.length !== 2 || !raw.every((w) => typeof w === "string" && CATALOG_ID.test(w))) return null;
    return { clauses: [{ pattern: "p.quality_role", words: [...raw] }] };
  }
  if (!raw || typeof raw !== "object") return null;
  let size;
  try {
    size = JSON.stringify(raw).length;
  } catch {
    return null;
  }
  if (size > TITLE_JSON_MAX) return null;
  const clauses = raw.clauses;
  if (!Array.isArray(clauses) || clauses.length < 1 || clauses.length > CARD_CATALOG.limits.clauses) return null;
  const out = { clauses: [] };
  for (const c of clauses) {
    if (!c || typeof c !== "object" || typeof c.pattern !== "string" || !CATALOG_ID.test(c.pattern)) return null;
    if (!Array.isArray(c.words) || c.words.length < 1 || c.words.length > CARD_CATALOG.limits.words) return null;
    if (!c.words.every((w) => typeof w === "string" && CATALOG_ID.test(w))) return null;
    out.clauses.push({ pattern: c.pattern, words: [...c.words] });
  }
  for (const k of ["join", "agree"]) {
    const v = raw[k];
    if (v === undefined || v === null || v === "") continue;
    if (typeof v !== "string" || !CATALOG_ID.test(v)) return null;
    out[k] = v;
  }
  return out;
}

/** The look fields of a request: `{ look }` with only the fields it set, or
 *  `{ error: "invalid_field", field }` for a wrong shape. */
export function lookShape(body = {}) {
  const look = {};
  for (const f of ["plate", "emblem"]) {
    const raw = body?.[f];
    if (raw === undefined || raw === null || raw === "") continue;
    if (typeof raw !== "string" || !CATALOG_ID.test(raw)) return { error: "invalid_field", field: f };
    look[f] = raw;
  }
  const stamps = body?.stamps;
  if (stamps !== undefined && stamps !== null) {
    if (
      !Array.isArray(stamps) ||
      stamps.length > CARD_CATALOG.limits.stamps ||
      !stamps.every((s) => typeof s === "string" && CATALOG_ID.test(s))
    ) {
      return { error: "invalid_field", field: "stamps" };
    }
    if (stamps.length) look.stamps = [...stamps];
  }
  const title = body?.title;
  if (title !== undefined && title !== null) {
    const t = titleShape(title);
    if (!t) return { error: "invalid_field", field: "title" };
    look.title = t;
  }
  return { look };
}

export function checkEdit(body = {}, { progress = DOORMAN_PROGRESS } = {}) {
  const edit = {};
  const text = (field, max) => {
    const raw = body?.[field];
    if (raw === undefined || raw === null) return null;
    if (typeof raw !== "string") return { error: "invalid_field", field };
    const v = raw.normalize("NFC").trim();
    if (UNSAFE_TEXT.test(v) || length(v) > max) return { error: "invalid_field", field };
    if (v) edit[field] = v;
    return null;
  };
  const pick = (field, ids) => {
    const raw = body?.[field];
    if (raw === undefined || raw === null || raw === "") return null;
    if (typeof raw !== "string" || !ids.has(raw)) return { error: "invalid_field", field };
    edit[field] = raw;
    return null;
  };
  const avatar = () => {
    const raw = body?.avatar_url;
    if (raw === undefined || raw === null || raw === "") return null;
    if (!isVrchatImage(raw)) return { error: "invalid_field", field: "avatar_url" };
    edit.avatar_url = raw;
    return null;
  };
  const err =
    text("name", CARD_LIMITS.name) ??
    text("tagline", CARD_LIMITS.tagline) ??
    pick("accent", ACCENT_IDS) ??
    pick("background", BACKGROUND_IDS) ??
    avatar();
  if (err) return err;
  const shaped = lookShape(body);
  if (shaped.error) return shaped;
  // A refusal names the item and why, in the codes the app turns into words
  // (`title_refused:locked:w.patient`, `title_refused:too_long:de`).
  const refused = checkLook(CARD_CATALOG, CARD_FORMS, shaped.look, progress);
  if (refused) return { error: "title_refused", field: refused };
  Object.assign(edit, shaped.look);
  return { edit };
}
