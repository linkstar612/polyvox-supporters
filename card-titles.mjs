// R-OXB.4, R-OXB.6, R-OXB.7: the guild card's look and chained titles, as
// the doorman and the aggregator check them.
//
// A port of polyvox-vrc's `src/components/supporters/cardTitles.ts` (itself
// the twin of `native/app/src/card_titles.rs`), built with esbuild and then
// given the two server-only switches below. `test/card-titles.test.mjs`
// holds it to the app's golden hashes, so a word that renders one way in the
// app renders the same way here. No Node-only imports: the Worker bundles it.
//
// What the server can and cannot see. It knows the catalog, so it refuses an
// unknown id, a bad shape, a refused word pair and a title that runs past the
// length limit in any language. The aggregator also knows the card, so it
// enforces tier, founder, pass and badge unlocks there. Play progress (level,
// totals, languages, quests, Study words, season goals) lives on the
// player's machine and is not sent anywhere yet, so both trust the editor's
// own check for those (`trustPlay`). That is cosmetic only: every word is
// still one this catalog wrote. Binding a play ledger makes it strict.
//
// R-PMR.7: the hours a PC lent are the exception. Our own lending server counts
// them, so the doorman asks it (worker/card-route.js) and takes no app's word;
// the aggregator trusts a card the doorman let through (`trustLend`).

/// Unlock kinds that only the player's machine can see today.
export const PLAY_KINDS = new Set(["level", "total", "season_total", "langs", "quest", "season"]);
/// Unlock kinds that need the card: its step, its trophies, a pass that runs
/// now (R-POZ.14), a theme from the Store (R-PQT.5), and `pack`, the developers'
/// own words, which nobody else wears.
export const CARD_KINDS = new Set(["tier", "badge", "pass", "theme", "pack"]);

function bandRank(band) {
  const b = band.trim().toUpperCase().slice(0, 2);
  return ["A1", "A2", "B1", "B2", "C1", "C2"].indexOf(b) + 1;
}
// `patron` is the Gold step's id from before 2026-12-23 (polyvox-vrc D1316),
// and still the `tier` older app versions read on a card.
const TIER_RANK = { supporter: 1, gold: 2, patron: 2 };
function isUnlocked(u, p) {
  if (p.trustPlay && PLAY_KINDS.has(u.kind)) return true;
  if (p.trustCard && CARD_KINDS.has(u.kind)) return true;
  switch (u.kind) {
    case "free":
      return true;
    case "level":
      return (p.level ?? 0) >= u.at;
    case "badge":
      return (p.badges ?? []).includes(u.id);
    case "tier":
      if (u.tier === "founder") return Boolean(p.founder || p.founderPlus);
      if (u.tier === "founder_plus") return Boolean(p.founderPlus);
      return (TIER_RANK[p.tier ?? ""] ?? 0) >= Math.max(1, TIER_RANK[u.tier] ?? 0);
    case "pass":
      return Boolean(p.pass);
    case "theme":
      return Boolean(p.pass) || (p.themes ?? []).includes(u.theme);
    case "total":
      return (p.totals?.[u.key] ?? 0) >= u.at;
    // R-POZ.13: counted only while the season ran.
    case "season_total":
      return (p.seasonTotals?.[u.season]?.[u.key] ?? 0) >= u.at;
    case "langs": {
      const need = bandRank(u.band);
      return Object.values(p.langs ?? {}).filter((b) => bandRank(b) >= need).length >= u.count;
    }
    case "quest":
      return (p.quests ?? []).includes(u.id);
    case "lend":
      return p.trustLend === true || (p.lentHours ?? 0) >= u.at;
    default:
      return false;
  }
}
function findWord(cat, id) {
  const w = cat.words.find((x) => x.id === id);
  if (w) return { study: false, w };
  const s = (cat.study_words ?? []).find((x) => x.id === id);
  return s ? { study: true, w: s } : null;
}
function wordOpen(any, p) {
  // R-PRQ.4: using the language opens its words, which is play like any count.
  if (any.study && (p.trustPlay || (any.w.unlock && isUnlocked(any.w.unlock, p)))) return true;
  if (!any.study && any.w.unlock.kind === "season" && p.trustPlay) return true;
  if (!any.study) {
    if (any.w.unlock.kind === "season") return (p.seasonWords ?? []).includes(any.w.id);
    return isUnlocked(any.w.unlock, p);
  }
  const band = p.langs?.[any.w.lang];
  return (p.knownWords ?? []).includes(any.w.id) && band !== void 0 && bandRank(band) >= bandRank(any.w.band);
}
function wordsForSlot(cat, slot) {
  const cls = slot.split(".")[0];
  return [
    ...cat.words.filter((w) => w.class === cls).map((w) => ({ study: false, w })),
    ...(cat.study_words ?? []).filter((w) => w.class === cls).map((w) => ({ study: true, w }))
  ];
}
function pick(v, keys) {
  if (typeof v === "string") return v;
  if (v && typeof v === "object") {
    for (const k of keys) {
      const x = v[k];
      if (typeof x === "string") return x;
    }
  }
  return null;
}
function nounGender(v) {
  if (v && typeof v === "object" && typeof v.g === "string") return v.g;
  return null;
}
function fill(template, n, form) {
  let out = "";
  let rest = template;
  for (; ; ) {
    const open = rest.indexOf("{");
    if (open < 0) break;
    out += rest.slice(0, open);
    const close = rest.indexOf("}", open);
    if (close < 0) return null;
    const inner = rest.slice(open + 1, close);
    const colon = inner.indexOf(":");
    const idx = colon < 0 ? inner : inner.slice(0, colon);
    const key = colon < 0 ? null : inner.slice(colon + 1);
    if (!/^\d+$/.test(idx)) return null;
    const i = Number(idx);
    if (i >= n) return null;
    const f = form(i, key);
    if (f === null) return null;
    out += f;
    rest = rest.slice(close + 1);
  }
  return out + rest;
}
function renderClause(cat, lf, clause, agree, reader, notes) {
  const pat = cat.patterns.find((p) => p.id === clause.pattern);
  if (!pat || clause.words.length !== pat.slots.length) return null;
  const person = agree && (lf.agree ?? []).includes(agree) ? agree : null;
  const defaultG = lf.default_g ?? "m";
  let headG = person ?? defaultG;
  // A title that is worn as it is has no word, and goes by the person.
  if (pat.slots.length > 0) {
    const headId = clause.words[pat.head];
    const head = headId === void 0 ? null : findWord(cat, headId);
    if (!head) return null;
    if (head.study) {
      headG = lf.foreign?.g ?? defaultG;
    } else {
      const v = lf.words[head.w.id];
      if (v === void 0) return null;
      headG = nounGender(v) ?? person ?? defaultG;
    }
  }
  const template = pick(lf.patterns[pat.id], [headG, "t", "m"]);
  if (template === null) return null;
  const local = [];
  const text = fill(template, clause.words.length, (i, key) => {
    const id = clause.words[i];
    const slot = pat.slots[i];
    const dot = slot.indexOf(".");
    const kase = key ?? (dot < 0 ? null : slot.slice(dot + 1));
    const any = findWord(cat, id);
    if (!any) return null;
    if (any.study) {
      local.push({
        text: any.w.text,
        reading: any.w.reading ?? null,
        gloss: any.w.gloss?.[reader] ?? any.w.gloss?.en ?? null
      });
      if (kase === "gen") return (lf.foreign?.gen ?? "{x}").replaceAll("{x}", any.w.text);
      return any.w.text;
    }
    const v = lf.words[any.w.id];
    if (v === void 0) return null;
    const g = i === pat.head && nounGender(v) === null ? person ?? defaultG : headG;
    return kase !== null ? pick(v, [kase, g, "t", "m"]) : pick(v, [g, "t", "m"]);
  });
  if (text === null) return null;
  notes.push(...local);
  return text;
}
function capFirst(s) {
  const cps = Array.from(s);
  if (cps.length === 0) return s;
  return cps[0].toUpperCase() + cps.slice(1).join("");
}
function renderIn(cat, lf, title, reader) {
  const notes = [];
  const parts = [];
  for (const c of title.clauses) {
    const r = renderClause(cat, lf, c, title.agree ?? null, reader, notes);
    if (r === null) return null;
    parts.push(r);
  }
  let text;
  if (parts.length === 1) {
    text = parts[0];
  } else if (parts.length === 2) {
    if (!title.join) return null;
    const jv = lf.joins[title.join];
    let template = null;
    if (typeof jv === "string") {
      template = jv;
    } else if (jv && typeof jv === "object") {
      const altIf = Array.isArray(jv.alt_if) ? jv.alt_if : null;
      const useAlt = altIf ? altIf.some((s) => typeof s === "string" && parts[1].startsWith(s)) : false;
      const t = jv[useAlt ? "alt" : "t"];
      template = typeof t === "string" ? t : null;
    }
    if (template === null) return null;
    text = template.replaceAll("{a}", parts[0]).replaceAll("{b}", parts[1]);
  } else {
    return null;
  }
  if (lf.cap_first !== false) text = capFirst(text);
  return { text, locale: lf.locale, notes };
}
/** A title for a reader of `locale`. One that is worn in another language (R-PRQ.5) stands in that one, and what it
 *  says in the reader's is the first note. */
function renderTitle(cat, forms, title, locale) {
  const lf = forms[locale] ?? forms.en;
  const own = renderIn(cat, lf, title, lf.locale) ?? renderIn(cat, forms.en, title, lf.locale);
  if (!own || !title.lang || title.lang === locale || !cat.locales.includes(title.lang) || !forms[title.lang]) return own;
  const there = renderIn(cat, forms[title.lang], title, locale);
  if (!there) return own;
  if (there.text !== own.text) there.notes.unshift({ text: "", reading: null, gloss: own.text });
  return there;
}
function checkTitle(cat, forms, title, p) {
  const n = title.clauses?.length ?? 0;
  if (n === 0 || n > cat.limits.clauses) return "bad_title";
  if (p.young && (n > 1 || title.join)) return "young_no_join";
  if (n > 1) {
    if (!title.join) return "bad_title";
    const j = cat.joins.find((x) => x.id === title.join);
    if (!j) return `unknown:${title.join}`;
    if (!isUnlocked(j.unlock, p)) return `locked:${j.id}`;
  } else if (title.join) {
    return "bad_title";
  }
  if (title.agree && !["m", "f", "n"].includes(title.agree)) return "bad_agree";
  if (title.lang) {
    if (!cat.locales.includes(title.lang)) return "bad_lang";
    const l = (cat.title_langs ?? []).find((x) => x.id === title.lang);
    if (!l || !isUnlocked(l.unlock, p)) return `locked:${title.lang}`;
  }
  let count = 0;
  for (const c of title.clauses) {
    const pat = cat.patterns.find((x) => x.id === c.pattern);
    if (!pat) return `unknown:${c.pattern}`;
    if (p.young && pat.id !== "p.quality_role") return "young_two_part";
    if (!isUnlocked(pat.unlock, p)) return `locked:${pat.id}`;
    if (c.words.length !== pat.slots.length) return `slot:${Math.min(c.words.length, pat.slots.length)}`;
    for (let i = 0; i < c.words.length; i++) {
      const id = c.words[i];
      const any = findWord(cat, id);
      if (!any) return `unknown:${id}`;
      if (any.w.class !== pat.slots[i].split(".")[0]) return `slot:${i}`;
      if (!wordOpen(any, p)) return `locked:${id}`;
      count++;
    }
  }
  if (count > cat.limits.words) return "too_many_words";
  const ids = title.clauses.flatMap((c) => c.words);
  for (const pairs of Object.values(cat.refused ?? {})) {
    for (const pair of pairs) {
      if (pair.length === 2 && ids.includes(pair[0]) && ids.includes(pair[1])) return `refused_pair:${pair[0]}+${pair[1]}`;
    }
  }
  for (const loc of cat.locales) {
    const r = renderTitle(cat, forms, { ...title, lang: null }, loc);
    if (!r) return "bad_title";
    if (Array.from(r.text).length > cat.limits.title_chars) return `too_long:${loc}`;
  }
  return null;
}
function fnv64(s) {
  let h = 0xcbf29ce484222325n;
  for (const b of new TextEncoder().encode(s)) {
    h ^= BigInt(b);
    h = h * 0x100000001b3n & 0xffffffffffffffffn;
  }
  return h.toString(16).padStart(16, "0");
}
/** The word lists the golden hashes go over: each word of each place three times, beside three others of the other
 *  places. A word's form comes from its pattern, its case and the head's gender and from nothing else, so that is
 *  every form there is. */
function combos(cat, pat) {
  const lists = pat.slots.map((slot) => wordsForSlot(cat, slot).map((w) => w.w.id));
  if (lists.length === 0) return [[]];
  const out = [];
  for (let shift = 0; shift < (lists.length === 1 ? 1 : 3); shift++) {
    lists.forEach((own, i) => own.forEach((word, k) => {
      out.push(lists.map((l, j) => (i === j ? word : l[(k + shift * 7) % l.length])));
    }));
  }
  return out;
}
/** Every pattern with `combos`, for agreement none, m and f, then every joining word, then the first title worn in
 *  every language: what the app's golden hashes are made from. */
function allRenders(cat, forms, locale) {
  const out = [];
  const say = (t) => {
    const r = renderTitle(cat, forms, t, locale);
    out.push(r ? [r.locale, r.text, ...r.notes.filter((n) => !n.text).map((n) => n.gloss ?? "")].join("\t") : "-\t-");
  };
  for (const pat of cat.patterns) {
    for (const words of combos(cat, pat)) {
      for (const agree of [null, "m", "f"]) say({ clauses: [{ pattern: pat.id, words }], agree });
    }
  }
  const first = cat.default_title.clauses[0];
  for (const j of cat.joins) say({ clauses: [first, first], join: j.id });
  for (const l of cat.title_langs ?? []) say({ ...cat.default_title, lang: l.id });
  return out.map((line) => `${line}\n`).join("");
}
export {
  allRenders,
  bandRank,
  checkTitle,
  combos,
  findWord,
  fnv64,
  isUnlocked,
  renderTitle,
  wordOpen,
  wordsForSlot
};

/** One catalog item (plate, emblem, stamp) checked against `p`: null when it
 *  may be worn, `unknown:<id>` or `locked:<id>` when not. */
export function itemOpen(list, id, p) {
  const item = (list ?? []).find((x) => x.id === id);
  if (!item) return `unknown:${id}`;
  return isUnlocked(item.unlock, p) ? null : `locked:${id}`;
}

/** A whole card look: `{ accent?, background?, motif?, frame?, plate?, emblem?,
 *  stamps?, title? }`. Null when it may be saved, or the first refusal code
 *  (the same codes the app shows). `stats` carries no unlock. A background is a
 *  picture or one of the plain backdrops from before them (R-POZ.5). */
export function checkLook(cat, forms, look, p) {
  for (const [f, list] of [
    ["accent", cat.colors],
    ["background", [...cat.backdrops, ...cat.pictures]],
    ["motif", cat.motifs],
    ["frame", cat.frames],
  ]) {
    if (!look[f]) continue;
    const e = itemOpen(list, look[f], p);
    if (e) return e;
  }
  if (look.plate) {
    const e = itemOpen(cat.plates, look.plate, p);
    if (e) return e;
  }
  if (look.emblem) {
    const e = itemOpen(cat.emblems, look.emblem, p);
    if (e) return e;
  }
  const stamps = look.stamps ?? [];
  if (stamps.length > cat.limits.stamps) return "too_many_stamps";
  const seen = new Set();
  for (const s of stamps) {
    if (seen.has(s)) return `dup:${s}`;
    seen.add(s);
    const e = itemOpen(cat.stamps, s, p);
    if (e) return e;
  }
  return look.title ? checkTitle(cat, forms, look.title, p) : null;
}
