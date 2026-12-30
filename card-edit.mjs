// R-OJJ.11: a supporter personalizes their own card from inside Polyvox.
//
// Shared by the doorman Worker (worker/card-route.js, which accepts an edit)
// and the aggregator (cards.mjs, which merges it), so the two can never
// disagree about what an edit may contain. No side effects and no Node-only
// imports: the Worker bundles this file as it is.
//
// What an edit can set is deliberately small: a display name, a short tagline,
// a color and a background picked from the card catalog, and optionally a
// VRChat profile picture URL on VRChat's own image hosts. There is no image
// upload and no free color, so nothing on the wall is something this repo
// would have to host or moderate as an image.
//
// R-OXB.4, R-OXB.6, R-OXB.7: a card can also wear a nameplate, an emblem, up
// to three stamps and a chained title. Each is an id from the guild card
// catalog (card-catalog.mjs, copied from the app), and a title is a list of
// catalog word ids, never typed text. card-titles.mjs renders and checks it.
//
// R-OXB.5: the catalog's sixteen backdrops, a drawn pattern (`motif`), a frame
// and the stats strip (`stats`, the owner's own numbers, shape-checked only).
// A backdrop, motif or frame with a tier or Founder unlock is checked like a
// plate.
//
// R-PPB.6: a card has two sides. `turn` is how it turns over, `hover` what it
// does under the pointer (both from data/cards/motion.json in the app, with
// their own unlocks), and `study` the code of the owner's Study progress card,
// which is what the back opens.
//
// R-POZ.5: a background is one of the catalog's pictures or one of the
// sixteen backdrops, an accent any of its colors, and a part can also open with
// a season's goal (the player's machine counts it) or with a Supporter Pass that
// runs now (`cardProgress`).
//
// R-PQT.5: a part can also come with a theme from the Store. `themesWorn` says
// which themes a look needs, and an edit keeps the ids of those that were proven.

import { CARD_CATALOG, CARD_FORMS, CARD_MOTION } from "./card-catalog.mjs";
import { checkLook, isUnlocked, itemOpen } from "./card-titles.mjs";
import { LADDER, ladderReaches } from "./ladder.mjs";

/// The accents of app versions from before the catalog's colors (R-POZ.8), which
/// draw and offer what `card_presets` lists. What a card may wear is the
/// catalog's `colors`, and these nine are among them with the same hex.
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

/// The plain backgrounds, each a two-stop gradient drawn top-left to
/// bottom-right: the catalog's backdrops (R-OXB.5), the first seven the original
/// presets with their colors unchanged. Ids are permanent, like every id of the
/// catalog: card-edits.json and installed apps key on them. The pictures are not
/// in `card_presets`, since an app that has none of them would offer sixty names
/// it cannot draw.
export const CARD_BACKGROUNDS = CARD_CATALOG.backdrops.map(({ id, from, to }) => ({ id, from, to }));

/// Field limits, in Unicode code points after trimming. `socials` is a count.
export const CARD_LIMITS = { name: 32, tagline: 60, avatar_url: 512, socials: 3 };

// --- R-OSL.3 (D1001): social links ------------------------------------
//
// A supporter types a HANDLE and picks a platform from this list; the link is
// built here from the platform's own address pattern, so no free URL ever
// reaches the wall. Each `pattern` is anchored and matched after one leading
// "@" is dropped; a handle that does not match is refused, never repaired.
// Ids are permanent like the presets: installed apps key on them. Adding or
// dropping a platform is one entry here (D1001, Reverse).
//
// The patterns are each platform's public handle rules as of 2026-12-01
// (Inferred from the platforms' sign-up rules, not read at a source today; see
// the app repo's docs/handoff/claude-rb-supporters.md).
export const SOCIAL_PLATFORMS = [
  { id: "x", label: "X", pattern: /^[A-Za-z0-9_]{1,15}$/, url: (h) => `https://x.com/${h}` },
  {
    id: "bluesky",
    label: "Bluesky",
    // A domain handle, e.g. name.bsky.social. Lowercased: handles are not case-sensitive.
    pattern: /^(?=.{3,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/,
    lower: true,
    url: (h) => `https://bsky.app/profile/${h}`,
  },
  {
    id: "youtube",
    label: "YouTube",
    pattern: /^[A-Za-z0-9][A-Za-z0-9._-]{1,28}[A-Za-z0-9_-]$/,
    url: (h) => `https://www.youtube.com/@${h}`,
  },
  { id: "twitch", label: "Twitch", pattern: /^[A-Za-z0-9_]{4,25}$/, lower: true, url: (h) => `https://www.twitch.tv/${h}` },
  {
    id: "tiktok",
    label: "TikTok",
    pattern: /^[A-Za-z0-9_](?:[A-Za-z0-9_.]{0,22}[A-Za-z0-9_])?$/,
    lower: true,
    url: (h) => `https://www.tiktok.com/@${h}`,
  },
  // Bilibili and pixiv address a profile by its numeric id, which is what the
  // supporter types.
  { id: "bilibili", label: "Bilibili", pattern: /^[1-9][0-9]{0,15}$/, url: (h) => `https://space.bilibili.com/${h}` },
  { id: "pixiv", label: "pixiv", pattern: /^[1-9][0-9]{0,11}$/, url: (h) => `https://www.pixiv.net/users/${h}` },
  // A BOOTH shop is its own subdomain of booth.pm.
  {
    id: "booth",
    label: "BOOTH",
    pattern: /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/,
    lower: true,
    url: (h) => `https://${h}.booth.pm/`,
  },
  {
    id: "instagram",
    label: "Instagram",
    pattern: /^(?!.*\.\.)(?!\.)[A-Za-z0-9._]{1,30}(?<!\.)$/,
    lower: true,
    url: (h) => `https://www.instagram.com/${h}/`,
  },
  // A VRChat profile is its user id, which the profile page's address carries.
  {
    id: "vrchat",
    label: "VRChat",
    pattern: /^usr_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    lower: true,
    url: (h) => `https://vrchat.com/home/user/${h}`,
  },
];

const PLATFORMS = new Map(SOCIAL_PLATFORMS.map((p) => [p.id, p]));

/// A color of one's own: one opaque sRGB color, `#rrggbb`. It is earned like the
/// catalog's colors, which are never sold, so no band opens it.
const ACCENT_HEX = /^#[0-9a-f]{6}$/;

/// Which band each perk needs (ladder.mjs). The doorman refuses an edit that
/// asks for more than the card's band; the aggregator drops it again. `frame`
/// is the moving frames only (`MOVING_FRAMES`): the catalog's still frames
/// open by play, so any card may wear one.
export const PERK_TIERS = { socials: "silver", frame: "gold" };

/// The catalog's frames with the Gold unlock: the ones a band opens. The
/// Founder+ frame moves too, but no band opens it (`cardProgress`).
const MOVING_FRAMES = new Set(
  (CARD_CATALOG.frames ?? []).filter((f) => f.unlock?.kind === "tier" && f.unlock.tier === "gold").map((f) => f.id),
);

/** A handle as the wall stores it, or null when the platform refuses it. One
 *  leading "@" is dropped; nothing else is changed but case where the
 *  platform ignores it. */
export function normalizeHandle(platform, raw) {
  const p = PLATFORMS.get(platform);
  if (!p || typeof raw !== "string") return null;
  let h = raw.normalize("NFC").trim();
  if (h.startsWith("@")) h = h.slice(1);
  if (p.lower) h = h.toLowerCase();
  return p.pattern.test(h) ? h : null;
}

/** The profile link for a platform and a handle, built from the platform's
 *  own pattern, or null. The only place a social URL is ever made. */
export function socialUrl(platform, handle) {
  const h = normalizeHandle(platform, handle);
  return h === null ? null : PLATFORMS.get(platform).url(h);
}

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

/// How long a card waits between two accepted edits. Ten minutes until 2026-12-27:
/// somebody who saw a slip in the card they had just saved could not put it right.
export const CARD_EDIT_INTERVAL_S = 20;

/// Catalog ids are short lowercase words with dots or underscores.
const CATALOG_ID = /^[a-z0-9][a-z0-9_.]{0,39}$/;
/// A title's JSON, as the app sends it, stays small.
const TITLE_JSON_MAX = 512;

/// What the doorman can check without the card: everything but tier, founder
/// and badge unlocks (the aggregator checks those with the card in hand) and
/// play progress, which lives on the player's machine (card-titles.mjs). Lent
/// hours have a check of their own, `unlentLook`.
export const DOORMAN_PROGRESS = Object.freeze({ trustPlay: true, trustCard: true, trustLend: true });

/** R-PMR.7: the first look of an edit that needs more lent hours than `hours`,
 *  as a refusal code, or null. */
export function unlentLook(edit, hours) {
  return checkLook(CARD_CATALOG, CARD_FORMS, edit, { ...DOORMAN_PROGRESS, trustLend: false, lentHours: hours });
}

/// What the aggregator checks a card's look against. A card's step is its
/// band, as in the app (`progress_with`): Gold and up is the Gold step, any
/// other band a Supporter. A card with no band keeps its old tier. Founder+ is
/// the kind founders.mjs `applyFounderNumbers` put on the card; the app knows
/// it from its own license (polyvox-vrc D1433). `pass` says a Supporter Pass of
/// any level runs on the card today (pass.mjs `livePass`), which opens the parts
/// that come with one (R-POZ.14). `themes` are the Store themes the owner proved
/// (R-PQT.5).
export function cardProgress(card, { pass = false, themes = [] } = {}) {
  const badges = Array.isArray(card?.badges) ? card.badges.map(String) : [];
  const step = LADDER.includes(card?.band)
    ? ladderReaches(card.band, "gold")
      ? "gold"
      : "supporter"
    : String(card?.tier ?? "");
  return {
    trustPlay: true,
    trustLend: true,
    tier: step,
    founder: Boolean(card?.founder_no) || badges.includes("founder"),
    founderPlus: card?.founder_kind === "founder_plus",
    pass: Boolean(pass),
    themes,
    badges,
  };
}

/** R-PQT.5: the Store themes that what an edit wears comes with. */
export function themesWorn(edit = {}) {
  const words = (edit.title?.clauses ?? []).flatMap((c) => c.words);
  const parts = [
    [CARD_CATALOG.colors, [edit.accent]],
    [[...CARD_CATALOG.pictures, ...CARD_CATALOG.backdrops], [edit.background]],
    [CARD_CATALOG.motifs, [edit.motif]],
    [CARD_CATALOG.frames, [edit.frame]],
    [CARD_CATALOG.plates, [edit.plate]],
    [CARD_CATALOG.emblems, [edit.emblem]],
    [CARD_CATALOG.stamps, edit.stamps ?? []],
    [CARD_CATALOG.words, words],
  ].flatMap(([list, ids]) => list.filter((part) => ids.includes(part.id)));
  return [...new Set(parts.filter((part) => part.unlock.kind === "theme").map((part) => part.unlock.theme))].sort();
}

const ACCENT_IDS = new Set(CARD_CATALOG.colors.map((c) => c.id));
const BACKGROUND_IDS = new Set([...CARD_CATALOG.pictures, ...CARD_CATALOG.backdrops].map((b) => b.id));
/// R-OXB.5: a drawn pattern over the backdrop, and the card's frame.
const MOTIF_IDS = new Set((CARD_CATALOG.motifs ?? []).map((m) => m.id));
const FRAME_IDS = new Set((CARD_CATALOG.frames ?? []).map((f) => f.id));
const BAND_IDS = new Set(LADDER);
/// R-PPB.3, R-PPB.4: how the card turns over and what it does under a pointer.
const TURN_IDS = new Set(CARD_MOTION.turns.map((t) => t.id));
const HOVERS = new Map(CARD_MOTION.hovers.map((h) => [h.id, h]));
/// A progress card's code as the community service prints it: ten characters
/// of Crockford's alphabet in lower case, which has no i, l, o or u
/// (polyvox-vrc `progress_card::read_code`).
const STUDY_CODE = /^[0-9a-hjkmnp-tv-z]{10}$/;

/** A hover as a request carried it: an id, and for one that speaks a language
 *  after a colon (`hello:ja`). Null when it is not one. */
export function hoverShape(raw) {
  if (typeof raw !== "string") return null;
  const [id, lang, more] = raw.split(":");
  const hover = HOVERS.get(id);
  if (!hover || more !== undefined) return null;
  if (lang === undefined) return id;
  return hover.speaks && Object.hasOwn(CARD_MOTION.hellos, lang) ? `${id}:${lang}` : null;
}

/** Why a card may not wear this look, in the codes the app shows, or null.
 *  The guild card catalog first, then the two movements. */
export function lookRefused(look, progress) {
  const refused = checkLook(CARD_CATALOG, CARD_FORMS, look, progress);
  if (refused) return refused;
  for (const [id, list] of [
    [look.turn, CARD_MOTION.turns],
    [look.hover?.split(":")[0], CARD_MOTION.hovers],
  ]) {
    const shut = id ? itemOpen(list, id, progress) : null;
    // An effect that went up a level keeps the rule it had for the cards that wear it by
    // that rule (`was`). The app offers it by the new one alone (R-PSV.5).
    const { was } = list.find((x) => x.id === id) ?? {};
    if (shut && !(was && isUnlocked(was, progress))) return shut;
  }
  return null;
}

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
  // R-OSL.3: what the editor offers. Patterns stay in the code on both sides.
  social_platforms: SOCIAL_PLATFORMS.map(({ id, label }) => ({ id, label })),
  frames: (CARD_CATALOG.frames ?? []).map(({ id }) => ({ id })),
  perk_tiers: PERK_TIERS,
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
    // A title that is worn as it is has no words (polyvox-vrc R-PRQ.3).
    if (!Array.isArray(c.words) || c.words.length > CARD_CATALOG.limits.words) return null;
    if (!c.words.every((w) => typeof w === "string" && CATALOG_ID.test(w))) return null;
    out.clauses.push({ pattern: c.pattern, words: [...c.words] });
  }
  for (const k of ["join", "agree"]) {
    const v = raw[k];
    if (v === undefined || v === null || v === "") continue;
    if (typeof v !== "string" || !CATALOG_ID.test(v)) return null;
    out[k] = v;
  }
  // The language it is worn in (polyvox-vrc R-PRQ.5), one the app is written in.
  if (raw.lang !== undefined && raw.lang !== null && raw.lang !== "") {
    if (!CARD_CATALOG.locales.includes(raw.lang)) return null;
    out.lang = raw.lang;
  }
  return out;
}

/** The look fields of a request: `{ look }` with only the fields it set, or
 *  `{ error: "invalid_field", field }` for a wrong shape. */
export function lookShape(body = {}) {
  const look = {};
  // R-OXB.5: a motif and a frame are ids from their own catalog lists. Empty
  // means none (the card's default).
  for (const [f, ids] of [
    ["motif", MOTIF_IDS],
    ["frame", FRAME_IDS],
  ]) {
    const raw = body?.[f];
    if (raw === undefined || raw === null || raw === "") continue;
    if (typeof raw !== "string" || !ids.has(raw)) return { error: "invalid_field", field: f };
    look[f] = raw;
  }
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
  const stats = body?.stats;
  if (stats !== undefined && stats !== null) {
    const st = statsShape(stats);
    if (!st) return { error: "invalid_field", field: "stats" };
    if (Object.keys(st).length) look.stats = st;
  }
  for (const [f, read] of [
    ["turn", (v) => (TURN_IDS.has(v) ? v : null)],
    ["hover", hoverShape],
    ["study", (v) => (typeof v === "string" && STUDY_CODE.test(v) ? v : null)],
  ]) {
    const raw = body?.[f];
    if (raw === undefined || raw === null || raw === "") continue;
    const v = read(raw);
    if (v === null) return { error: "invalid_field", field: f };
    look[f] = v;
  }
  return { look };
}

const STATS_KEYS = new Set(["langs", "heard_h", "spoken_h", "streak"]);
const STATS_BAND = new RegExp(CARD_CATALOG.stats?.band ?? "^$");
const STATS_LANG = new RegExp(CARD_CATALOG.stats?.lang ?? "^$");

/** R-OXB.5: the stats strip as a request carried it, or null when the shape
 *  is wrong. Every key is optional: `langs` (at most `stats.langs_max` of
 *  `{ code, band }`), `heard_h` and `spoken_h` (whole hours up to
 *  `stats.hours_max`) and `streak` (whole days up to `stats.streak_max`).
 *  No other key, anywhere. The numbers are the owner's own app's word
 *  (OQ-1212-p1i), so only the shape is checked. An empty `langs` is left out. */
export function statsShape(raw) {
  const lim = CARD_CATALOG.stats;
  if (!lim || !raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const out = {};
  const int = (v, max) => Number.isInteger(v) && v >= 0 && v <= max;
  for (const [k, v] of Object.entries(raw)) {
    if (!STATS_KEYS.has(k)) return null;
    if (k === "langs") {
      if (!Array.isArray(v) || v.length > lim.langs_max) return null;
      const langs = [];
      for (const l of v) {
        if (!l || typeof l !== "object" || Array.isArray(l)) return null;
        if (Object.keys(l).some((x) => x !== "code" && x !== "band")) return null;
        if (typeof l.code !== "string" || !STATS_LANG.test(l.code)) return null;
        if (typeof l.band !== "string" || !STATS_BAND.test(l.band)) return null;
        langs.push({ code: l.code, band: l.band });
      }
      if (langs.length) out.langs = langs;
    } else if (!int(v, k === "streak" ? lim.streak_max : lim.hours_max)) {
      return null;
    } else {
      out[k] = v;
    }
  }
  return out;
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
  // R-OSL.3 (D1001): up to three links, one per platform, handles only, and
  // only with the 18+ box ticked. An empty list is how a supporter removes
  // them, so it is accepted without the box.
  const socials = () => {
    const raw = body?.socials;
    if (raw === undefined || raw === null) return null;
    if (!Array.isArray(raw)) return { error: "invalid_field", field: "socials" };
    if (raw.length > CARD_LIMITS.socials) return { error: "too_many", field: "socials" };
    const out = [];
    const seen = new Set();
    for (const item of raw) {
      const platform = item?.platform;
      if (typeof platform !== "string" || !PLATFORMS.has(platform) || seen.has(platform)) {
        return { error: "invalid_field", field: "socials" };
      }
      const handle = normalizeHandle(platform, item?.handle);
      if (handle === null) return { error: "invalid_handle", field: platform };
      seen.add(platform);
      out.push({ platform, handle });
    }
    if (out.length && body?.adult !== true) return { error: "adult_required", field: "adult" };
    if (out.length) {
      edit.socials = out;
      edit.adult = true;
    }
    return null;
  };
  const accentHex = () => {
    const raw = body?.accent_hex;
    if (raw === undefined || raw === null || raw === "") return null;
    if (typeof raw !== "string" || !ACCENT_HEX.test(raw.toLowerCase())) {
      return { error: "invalid_field", field: "accent_hex" };
    }
    edit.accent_hex = raw.toLowerCase();
    return null;
  };
  const err =
    text("name", CARD_LIMITS.name) ??
    text("tagline", CARD_LIMITS.tagline) ??
    pick("accent", ACCENT_IDS) ??
    pick("background", BACKGROUND_IDS) ??
    avatar() ??
    socials() ??
    accentHex() ??
    // R-PKT.3: the band a developer's card wears. Only a code in
    // overrides.json -> `developers` may set it: the doorman refuses it from
    // anybody else, and a supporter's band is never read from an edit.
    pick("band", BAND_IDS);
  if (err) return err;
  const shaped = lookShape(body);
  if (shaped.error) return shaped;
  // A refusal names the item and why, in the codes the app turns into words
  // (`title_refused:locked:w.patient`, `title_refused:too_long:de`).
  // The color's and the background's own unlocks are checked with the rest of
  // the look (R-OXB.5, R-POZ.14).
  const { accent, background } = edit;
  const refused = lookRefused({ accent, background, ...shaped.look }, progress);
  if (refused) return { error: "title_refused", field: refused };
  Object.assign(edit, shaped.look);
  return { edit };
}

/** R-PIY.8: the fields of an edit that a card of `band` wears only because of
 *  a pass that opens `pass`'s band. The app keeps the list, so a card it draws
 *  itself (its editor, the Polyvox world) loses them when the pass ends, as the
 *  wall does. A Founder or trophy unlock is shut under both and is not listed:
 *  no pass opens it. A sticker is looked at by itself, since a Founder's own
 *  may stand beside the pass's. What comes with one of the owner's `themes`
 *  stays theirs without a pass (R-PQT.5). */
export function openedByPass(edit, band, pass, themes = []) {
  const own = cardProgress({ band }, { themes });
  const held = cardProgress({ band: pass }, { pass: true, themes });
  const opens = (look) => lookRefused(look, own) && !lookRefused(look, held);
  const look = ["accent", "background", "motif", "frame", "plate", "emblem", "stamps", "title", "turn", "hover"]
    .filter((f) => edit?.[f] !== undefined)
    .filter((f) => (f === "stamps" ? edit.stamps.some((s) => opens({ stamps: [s] })) : opens({ [f]: edit[f] })));
  return [...new Set([...perksBeyond(edit, band).map((p) => p.field), ...look])].sort();
}

/** The perks an edit asks for that `ladder` does not reach, in field order.
 *  `reaches(ladder, need)` is ladder.mjs's `ladderReaches`. A still frame
 *  needs no band, so only a moving one counts. */
export function perksBeyond(edit, ladder, reaches = ladderReaches) {
  return Object.entries(PERK_TIERS)
    .filter(([field]) => edit?.[field] !== undefined)
    .filter(([field]) => field !== "frame" || MOVING_FRAMES.has(edit.frame))
    .filter(([, need]) => !reaches(ladder, need))
    .map(([field, need]) => ({ field, need }));
}
