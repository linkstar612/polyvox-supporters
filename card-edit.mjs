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

/// Field limits, in Unicode code points after trimming. `socials` is a count.
export const CARD_LIMITS = { name: 32, tagline: 60, avatar_url: 512, socials: 3 };

// --- R-OSL.3 (D1001): social links, frames and a custom accent ---------------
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

/// Animated card frames, Patron and up (D1001). Ids are permanent.
export const CARD_FRAMES = [{ id: "shimmer" }, { id: "aurora" }, { id: "lantern" }];
const FRAME_IDS = new Set(CARD_FRAMES.map((f) => f.id));

/// A custom accent, Patron and up: one opaque sRGB color, `#rrggbb`.
const ACCENT_HEX = /^#[0-9a-f]{6}$/;

/// Which ladder step each perk needs (ladder.mjs). The doorman refuses an edit
/// that asks for more than the card's step; the aggregator drops it again.
export const PERK_TIERS = { socials: "supporter", frame: "patron", accent_hex: "patron" };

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

/// How long a code waits between two accepted edits.
export const CARD_EDIT_INTERVAL_S = 600;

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
  // R-OSL.3: what the editor offers. Patterns stay in the code on both sides.
  social_platforms: SOCIAL_PLATFORMS.map(({ id, label }) => ({ id, label })),
  frames: CARD_FRAMES,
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
export function checkEdit(body = {}) {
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
  const frame = () => {
    const raw = body?.frame;
    if (raw === undefined || raw === null || raw === "") return null;
    if (typeof raw !== "string" || !FRAME_IDS.has(raw)) return { error: "invalid_field", field: "frame" };
    edit.frame = raw;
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
    frame() ??
    accentHex();
  return err ?? { edit };
}

/** The perks an edit asks for that `ladder` does not reach, in field order.
 *  `reaches(ladder, need)` is ladder.mjs's `ladderReaches`, passed in so this
 *  file stays free of the ladder's thresholds. */
export function perksBeyond(edit, ladder, reaches) {
  return Object.entries(PERK_TIERS)
    .filter(([field]) => edit?.[field] !== undefined)
    .filter(([, need]) => !reaches(ladder, need))
    .map(([field, need]) => ({ field, need }));
}
