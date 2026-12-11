/** Manifest helpers: normalising, validating, tracks, spreads, fonts and geometry. */
import { BUBBLE_ROLES, CREDIT_ROLES, LEARNER_VIEW, OMC_FEATURES, OMC_LIMITS, RAW_TRACK } from "./constants.js";
import { hasMarkup, hasRuby, hasText } from "./rich.js";
import { isValidEntryName } from "./zip.js";
import type { OmcBubble, OmcFeature, OmcFont, OmcManifest, OmcPage, Rect } from "./types.js";

/**
 * Fills defaults so code never meets `undefined` collections, and applies the forward
 * compatibility rules of spec §7.2 (unknown shape → ellipse, maskMode → fill, writingMode → auto,
 * credit role → other). Unknown members are kept. Returns a new object.
 */
export function normalizeManifest(input: OmcManifest): OmcManifest {
  const m = structuredClone(input);
  m.fonts = Array.isArray(m.fonts) ? m.fonts.map((f) => ({ ...f, langCodes: f.langCodes ?? [] })) : [];
  m.chapter = { ...m.chapter, availableLanguages: m.chapter?.availableLanguages ?? [] };
  m.series = { ...m.series, genres: m.series?.genres ?? [], coverPath: m.series?.coverPath ?? null };
  m.pages = (m.pages ?? []).map((p) => ({
    ...p,
    isSpread: !!p.isSpread,
    grayscale: !!p.grayscale,
    bubbles: (p.bubbles ?? []).map((b) => {
      const out: OmcBubble = { ...b, translations: b.translations ?? {}, notes: b.notes ?? {} };
      if (!["ellipse", "rect", "polygon"].includes(out.shape)) out.shape = "ellipse";
      if (out.shape === "polygon" && !(out.points && out.points.length >= 3)) out.shape = "ellipse";
      if (out.maskMode !== undefined && !["fill", "patch", "none"].includes(out.maskMode)) out.maskMode = "fill";
      if (out.writingMode !== undefined && !["auto", "horizontal", "vertical"].includes(out.writingMode)) out.writingMode = "auto";
      if (!BUBBLE_ROLES.includes(out.role)) out.role = "dialogue";
      if (!["left", "center", "right"].includes(out.align)) out.align = "center";
      return out;
    }),
  }));
  if (m.credits) m.credits = m.credits.map((c) => ({ ...c, role: CREDIT_ROLES.includes(c.role) ? c.role : "other" }));
  return m;
}

/** A finding of {@link validateManifest}. `path` is a JSON-pointer-like location. */
export interface Issue {
  /** Errors break a rule writers must follow; warnings break a recommendation. */
  level: "error" | "warning";
  /** Where in the manifest, as a JSON pointer (`/pages/0/bubbles/2/fontSize`). */
  path: string;
  message: string;
}

const HEX = /^#([0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const HEX6 = /^#[0-9a-fA-F]{6}$/;
const TAG = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$/;
const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/**
 * Checks a manifest against the writer rules of the spec. Errors are what a conforming
 * writer must not produce; warnings are SHOULDs and things readers tolerate. Does not look at
 * archive contents (see `readOmc`, which does).
 */
export function validateManifest(m: OmcManifest): Issue[] {
  const issues: Issue[] = [];
  const err = (path: string, message: string) => issues.push({ level: "error", path, message });
  const warn = (path: string, message: string) => issues.push({ level: "warning", path, message });
  const path = (p: string, v: unknown, required: boolean) => {
    if (v === null || v === undefined) {
      if (required) err(p, "is required");
      return;
    }
    if (typeof v !== "string" || !isValidEntryName(v)) err(p, `"${String(v)}" is not a valid archive path`);
  };

  if (!m || typeof m !== "object") return [{ level: "error", path: "", message: "manifest is not an object" }];
  if (typeof m.specVersion !== "string" || !/^1\.\d+\.\d+$/.test(m.specVersion)) err("/specVersion", "must be a 1.x.y version");
  if (!m.series) err("/series", "is required");
  else {
    if (!String(m.series.title ?? "").trim()) warn("/series/title", "is empty");
    if (!m.series.id || !/^[A-Za-z0-9._-]+$/.test(m.series.id)) warn("/series/id", "should be a stable, URL-safe id");
    if (!["rtl", "ltr"].includes(m.series.readingDirection)) err("/series/readingDirection", 'must be "rtl" or "ltr"');
    path("/series/coverPath", m.series.coverPath, false);
  }
  const ch = m.chapter;
  if (!ch) err("/chapter", "is required");
  else {
    if (!num(ch.number)) err("/chapter/number", "must be a number");
    if (ch.releaseDate && !/^\d{4}-\d{2}-\d{2}$/.test(ch.releaseDate)) err("/chapter/releaseDate", 'must be an ISO-8601 date or ""');
    path("/chapter/coverPath", ch.coverPath, false);
    const langs = ch.availableLanguages ?? [];
    langs.forEach((l, i) => TAG.test(l) || err(`/chapter/availableLanguages/${i}`, `"${l}" is not a BCP 47 tag`));
    const lower = langs.map((l) => l.toLowerCase());
    if (new Set(lower).size !== lower.length) err("/chapter/availableLanguages", "lists a language twice");
    if (langs.length && !lower.includes(String(ch.defaultLanguage).toLowerCase())) err("/chapter/defaultLanguage", "must appear in availableLanguages");
    if (ch.sourceLanguage && !TAG.test(ch.sourceLanguage)) err("/chapter/sourceLanguage", "is not a BCP 47 tag");
    if (ch.spreadStart !== undefined && !["alone", "paired"].includes(ch.spreadStart)) warn("/chapter/spreadStart", 'should be "alone" or "paired"');
  }

  const fontIds = new Set<string>();
  (m.fonts ?? []).forEach((f, i) => {
    const p = `/fonts/${i}`;
    if (!f.id) err(`${p}/id`, "is required");
    else if (fontIds.has(f.id)) err(`${p}/id`, `duplicate font id "${f.id}"`);
    fontIds.add(f.id);
    if (!["ttf", "otf", "woff2"].includes(f.format)) err(`${p}/format`, 'must be "ttf", "otf" or "woff2"');
    path(`${p}/filePath`, f.filePath, true);
  });

  if (!Array.isArray(m.pages) || m.pages.length === 0) err("/pages", "needs at least one page");
  if ((m.pages?.length ?? 0) > OMC_LIMITS.pages) err("/pages", `has more than ${OMC_LIMITS.pages} pages`);
  const known = new Set((ch?.availableLanguages ?? []).map((l) => l.toLowerCase()));
  const images = new Set<string>();
  (m.pages ?? []).forEach((pg, i) => {
    const p = `/pages/${i}`;
    path(`${p}/imagePath`, pg.imagePath, true);
    if (images.has(pg.imagePath)) warn(`${p}/imagePath`, `reuses the image of an earlier page`);
    images.add(pg.imagePath);
    const orders = new Set<number>();
    if (pg.index !== i + 1) warn(`${p}/index`, `should be ${i + 1}, its position in pages`);
    if (!(num(pg.width) && pg.width > 0 && num(pg.height) && pg.height > 0)) err(p, "width and height must be positive numbers");
    if ((pg.bubbles?.length ?? 0) > OMC_LIMITS.bubblesPerPage) err(`${p}/bubbles`, `has more than ${OMC_LIMITS.bubblesPerPage} bubbles`);
    const ids = new Set<string>();
    (pg.bubbles ?? []).forEach((b, j) => {
      const q = `${p}/bubbles/${j}`;
      if (ids.has(b.id)) warn(`${q}/id`, `duplicate bubble id "${b.id}"`);
      ids.add(b.id);
      if (orders.has(b.order)) warn(`${q}/order`, `repeats the reading order ${b.order}`);
      orders.add(b.order);
      if (![b.x, b.y, b.w, b.h].every(num)) err(q, "x, y, w and h must be numbers");
      else if (b.w <= 0 || b.h <= 0) warn(q, "has a non-positive size");
      else if (b.x < -1 || b.y < -1 || b.x + b.w > pg.width + 1 || b.y + b.h > pg.height + 1) warn(q, "extends past the page edge");
      if (!num(b.fontSize) || b.fontSize <= 0) err(`${q}/fontSize`, "must be a positive number");
      if (!HEX.test(b.fillColor ?? "")) err(`${q}/fillColor`, "must be #RRGGBB or #RRGGBBAA");
      if (b.textColor !== undefined && !HEX6.test(b.textColor)) err(`${q}/textColor`, "must be #RRGGBB");
      if (b.stroke && (!HEX.test(b.stroke.color ?? "") || !num(b.stroke.width))) err(`${q}/stroke`, "needs a colour and a numeric width");
      if (b.fontId && !fontIds.has(b.fontId)) warn(`${q}/fontId`, `names no font "${b.fontId}"`);
      for (const [l, id] of Object.entries(b.fontIds ?? {})) if (!fontIds.has(id)) warn(`${q}/fontIds/${l}`, `names no font "${id}"`);
      if (b.shape === "polygon") {
        if (!b.points || b.points.length < 3) err(`${q}/points`, "a polygon needs at least three points");
        else {
          const xs = b.points.map((pt) => pt[0]);
          const ys = b.points.map((pt) => pt[1]);
          const near = (a: number, z: number) => Math.abs(a - z) <= 0.5;
          if (!(near(b.x, Math.min(...xs)) && near(b.y, Math.min(...ys)) && near(b.x + b.w, Math.max(...xs)) && near(b.y + b.h, Math.max(...ys)))) {
            err(q, "x/y/w/h must be the bounding box of points");
          }
          if (!b.textBox) warn(`${q}/textBox`, "polygon bubbles should set textBox (spec §5.1)");
        }
      }
      if (b.maskMode === "patch") path(`${q}/patchPath`, b.patchPath, true);
      else if (b.patchPath) path(`${q}/patchPath`, b.patchPath, false);
      if (b.textBox && !([b.textBox.x, b.textBox.y, b.textBox.w, b.textBox.h].every(num) && b.textBox.w > 0 && b.textBox.h > 0)) {
        err(`${q}/textBox`, "needs finite x, y and positive w, h");
      }
      for (const [l, t] of Object.entries(b.translations ?? {})) {
        if (!TAG.test(l)) err(`${q}/translations/${l}`, "key is not a BCP 47 tag");
        else if (hasText(t) && !known.has(l.toLowerCase())) warn(`${q}/translations/${l}`, "language is not in availableLanguages");
        if (t.includes("\r")) err(`${q}/translations/${l}`, "must not contain U+000D");
      }
      if (b.sourceText?.includes("\r")) err(`${q}/sourceText`, "must not contain U+000D");
    });
  });

  const used = requiredFeatures(m);
  for (const f of m.requires ?? []) {
    if (!OMC_FEATURES.includes(f)) warn("/requires", `needs "${f}", a feature this library does not know; the chapter may not display as intended`);
    else if (!used.includes(f)) err("/requires", `lists "${f}", which the file does not use`);
  }
  for (const f of used) if (!(m.requires ?? []).includes(f)) warn("/requires", `should list "${f}"`);
  (m.credits ?? []).forEach((c, i) => {
    if (!c.name) err(`/credits/${i}/name`, "is required");
    if (!CREDIT_ROLES.includes(c.role)) warn(`/credits/${i}/role`, `unknown role "${c.role}" is read as "other"`);
  });
  return issues;
}

/** Features the language tracks use (spec §7.3), in spec order. `sourceText` does not count. */
export function requiredFeatures(m: Pick<OmcManifest, "pages">): OmcFeature[] {
  const used = new Set<OmcFeature>();
  for (const p of m.pages ?? []) {
    for (const b of p.bubbles ?? []) {
      if (b.shape === "polygon") used.add("polygon");
      if (b.maskMode === "patch") used.add("patch");
      if (b.rotation) used.add("rotation");
      if (b.stroke && b.stroke.width > 0) used.add("stroke");
      if (b.fontIds && Object.keys(b.fontIds).length) used.add("fontIds");
      if (b.textColor) used.add("textColor");
      if (b.textBox) used.add("textBox");
      if (b.writingMode && b.writingMode !== "auto") used.add("writingMode");
      const texts = Object.values(b.translations ?? {});
      if (texts.some(hasMarkup)) used.add("richText");
      if (texts.some(hasRuby)) used.add("ruby");
    }
  }
  return OMC_FEATURES.filter((f) => used.has(f));
}

/** Every archive path the manifest references. */
export function referencedPaths(m: OmcManifest): string[] {
  const out = new Set<string>();
  if (m.series?.coverPath) out.add(m.series.coverPath);
  if (m.chapter?.coverPath) out.add(m.chapter.coverPath);
  for (const f of m.fonts ?? []) out.add(f.filePath);
  for (const p of m.pages ?? []) {
    out.add(p.imagePath);
    for (const b of p.bubbles ?? []) if (b.patchPath) out.add(b.patchPath);
  }
  return [...out];
}

// ---------------------------------------------------------------------------
// Tracks (spec §4)
// ---------------------------------------------------------------------------

/** The tracks a reader offers: `raw` first, then every typeset language. */
export function tracksOf(m: OmcManifest): string[] {
  return [RAW_TRACK, ...m.chapter.availableLanguages];
}

/** Whether the learner view (spec §4.1) has anything to show. */
export function hasLearnerView(m: OmcManifest): boolean {
  return m.pages.some((p) => p.bubbles.some((b) => hasText(b.sourceText)));
}

/**
 * The text a bubble shows in a track, or null when it is left as the page image shows it.
 * Only that language: never a substitute (spec §4). `learner` gives `sourceText` (spec §4.1).
 */
export function letteringFor(b: OmcBubble, track: string): string | null {
  if (track === RAW_TRACK) return null;
  if (track === LEARNER_VIEW) return hasText(b.sourceText) ? b.sourceText! : null;
  const exact = b.translations[track];
  if (exact !== undefined) return hasText(exact) ? exact : null;
  // Tags compare case-insensitively (spec §2.3).
  const key = Object.keys(b.translations).find((k) => k.toLowerCase() === track.toLowerCase());
  return key && hasText(b.translations[key]) ? b.translations[key] : null;
}

/** The language used to lay out a track's text (the source language, or `und`, for the learner view). */
export function layoutLanguage(m: OmcManifest, track: string): string {
  return track === LEARNER_VIEW ? m.chapter.sourceLanguage || "und" : track;
}

/** Bubbles in ascending reading order. */
export function sortedBubbles(page: OmcPage): OmcBubble[] {
  return [...page.bubbles].sort((a, z) => a.order - z.order);
}

/** Credits that apply to a track: chapter-wide ones and those for that language (spec §6). */
export function creditsFor(m: OmcManifest, track: string) {
  return (m.credits ?? []).filter((c) => !c.language || c.language.toLowerCase() === track.toLowerCase());
}

// ---------------------------------------------------------------------------
// Spreads (spec §2.4)
// ---------------------------------------------------------------------------

/** One view of a two-page layout (spec §2.4); see {@link spreadsOf}. */
export interface Spread {
  /** Page indices (0-based) in reading order: one page, or two. */
  pages: number[];
  /** Page index shown on the left and on the right; null for a single page. */
  left: number | null;
  right: number | null;
}

/**
 * A stable key for a chapter, for saving reading progress or bookmarks: series id (or title),
 * volume and number. The same key the desktop reader uses, so they stay comparable.
 */
export function chapterKey(m: Pick<OmcManifest, "series" | "chapter">): string {
  const series = m.series.id || m.series.title || "untitled";
  return `${series}#${m.chapter.volume ?? ""}#${m.chapter.number}`;
}

/**
 * Groups pages for a two-page view: spread pages stand alone, the first page stands alone
 * unless `spreadStart` is `paired`, the rest pair in order. `readingDirection` decides sides.
 */
export function spreadsOf(m: OmcManifest): Spread[] {
  const rtl = m.series.readingDirection === "rtl";
  const out: Spread[] = [];
  const single = (i: number) => out.push({ pages: [i], left: null, right: null });
  let i = 0;
  const n = m.pages.length;
  if (n && m.chapter.spreadStart !== "paired") single(i++);
  while (i < n) {
    if (m.pages[i].isSpread || i + 1 >= n || m.pages[i + 1].isSpread) {
      single(i++);
      continue;
    }
    out.push({ pages: [i, i + 1], left: rtl ? i + 1 : i, right: rtl ? i : i + 1 });
    i += 2;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Fonts (spec §5.2)
// ---------------------------------------------------------------------------

/** Whether a language tag is Chinese, Japanese or Korean (spec §5.3 line breaking). */
export const isCjk = (lang: string) => ["ja", "zh", "ko"].includes(lang.split("-")[0].toLowerCase());

/** True when the font declares no languages, the exact tag, or the tag's primary subtag. */
export function fontCovers(f: Pick<OmcFont, "langCodes">, lang: string): boolean {
  if (!f.langCodes?.length) return true;
  const want = lang.toLowerCase();
  const base = want.split("-")[0];
  return f.langCodes.some((c) => {
    const have = c.toLowerCase();
    return have === want || have === base;
  });
}

/** `fontIds[L]` → `fontId` → a font of the bubble's role covering L → a `general` font covering L → null. */
export function resolveFontId(b: Pick<OmcBubble, "fontId" | "fontIds" | "role">, lang: string, fonts: OmcFont[]): string | null {
  const known = (id: string | null | undefined) => (id && fonts.some((f) => f.id === id) ? id : null);
  const exactKey = b.fontIds && Object.keys(b.fontIds).find((k) => k.toLowerCase() === lang.toLowerCase());
  return (
    known(exactKey ? b.fontIds![exactKey] : null) ??
    known(b.fontId) ??
    fonts.find((f) => f.role === b.role && fontCovers(f, lang))?.id ??
    fonts.find((f) => f.role === "general" && fontCovers(f, lang))?.id ??
    null
  );
}

const FALLBACK: Record<string, string> = {
  ja: '"Hiragino Sans", "Yu Gothic", "Noto Sans JP", "Noto Sans CJK JP", Meiryo, sans-serif',
  zh: '"PingFang SC", "Microsoft YaHei", "Noto Sans SC", "Noto Sans CJK SC", sans-serif',
  ko: '"Apple SD Gothic Neo", "Malgun Gothic", "Noto Sans KR", "Noto Sans CJK KR", sans-serif',
  latin: '"Comic Neue", "Comic Sans MS", "Segoe UI", Roboto, "Helvetica Neue", sans-serif',
};

/** A system font stack suitable for a language. */
export function fallbackFonts(lang: string): string {
  return FALLBACK[lang.split("-")[0].toLowerCase()] ?? FALLBACK.latin;
}

// ---------------------------------------------------------------------------
// Colour and geometry
// ---------------------------------------------------------------------------

/** WCAG 2 relative luminance of `#RRGGBB[AA]` (alpha ignored). */
export function luminance(hex: string): number {
  const v = /^#?([0-9a-f]{6})/i.exec(hex.trim())?.[1] ?? "ffffff";
  const lin = (i: number) => {
    const c = parseInt(v.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(0) + 0.7152 * lin(2) + 0.0722 * lin(4);
}

/**
 * Text colour (spec §5.2): `textColor`, else black when the fill's luminance is above 0.4 and
 * white otherwise. `blackAndWhite` thresholds the result for E-Ink.
 */
export function textColorOf(b: Pick<OmcBubble, "fillColor" | "textColor">, blackAndWhite = false): string {
  const c = b.textColor ?? (luminance(b.fillColor) > 0.4 ? "#000000" : "#FFFFFF");
  return blackAndWhite ? (luminance(c) > 0.4 ? "#FFFFFF" : "#000000") : c;
}

/** The rectangle text is laid out in (spec §5.1). */
export function textBoxOf(b: Pick<OmcBubble, "x" | "y" | "w" | "h" | "shape" | "textBox">): Rect {
  const t = b.textBox;
  if (t && [t.x, t.y, t.w, t.h].every(Number.isFinite) && t.w > 0 && t.h > 0) return { x: t.x, y: t.y, w: Math.max(4, t.w), h: Math.max(4, t.h) };
  const curved = b.shape !== "rect";
  const ix = curved ? b.w * 0.146 : Math.min(b.w * 0.06, 24);
  const iy = curved ? b.h * 0.146 : Math.min(b.h * 0.06, 24);
  return { x: b.x + ix, y: b.y + iy, w: Math.max(4, b.w - ix * 2), h: Math.max(4, b.h - iy * 2) };
}

/** SVG path data of the mask outline (also usable with `new Path2D(d)`). `grow` offsets it outwards. */
export function maskPath(b: Pick<OmcBubble, "x" | "y" | "w" | "h" | "shape" | "points">, grow = 0): string {
  const r = (n: number) => Math.round(n * 100) / 100;
  if (b.shape === "polygon" && b.points && b.points.length >= 3) {
    const cx = b.points.reduce((s, p) => s + p[0], 0) / b.points.length;
    const cy = b.points.reduce((s, p) => s + p[1], 0) / b.points.length;
    const pts = grow
      ? b.points.map(([x, y]) => {
          const d = Math.hypot(x - cx, y - cy) || 1;
          return [x + ((x - cx) / d) * grow, y + ((y - cy) / d) * grow];
        })
      : b.points;
    return `M${pts.map(([x, y]) => `${r(x)} ${r(y)}`).join("L")}Z`;
  }
  const x = b.x - grow;
  const y = b.y - grow;
  const w = b.w + grow * 2;
  const h = b.h + grow * 2;
  if (b.shape === "rect") return `M${r(x)} ${r(y)}H${r(x + w)}V${r(y + h)}H${r(x)}Z`;
  const rx = w / 2;
  const ry = h / 2;
  return `M${r(x)} ${r(y + ry)}A${r(rx)} ${r(ry)} 0 1 0 ${r(x + w)} ${r(y + ry)}A${r(rx)} ${r(ry)} 0 1 0 ${r(x)} ${r(y + ry)}Z`;
}

/** Whether a point in image space lies inside a bubble's mask. */
export function bubbleContains(b: Pick<OmcBubble, "x" | "y" | "w" | "h" | "shape" | "points">, px: number, py: number): boolean {
  if (px < b.x || py < b.y || px > b.x + b.w || py > b.y + b.h) return false;
  if (b.shape === "rect") return true;
  if (b.shape === "polygon" && b.points && b.points.length >= 3) {
    let inside = false;
    const pts = b.points;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const [xi, yi] = pts[i];
      const [xj, yj] = pts[j];
      if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }
  const nx = (px - (b.x + b.w / 2)) / (b.w / 2);
  const ny = (py - (b.y + b.h / 2)) / (b.h / 2);
  return nx * nx + ny * ny <= 1;
}

/** The bubble drawn on top at a point in image space (the highest reading order wins), or null. */
export function bubbleAt<B extends Pick<OmcBubble, "x" | "y" | "w" | "h" | "shape" | "points" | "order">>(bubbles: B[], x: number, y: number): B | null {
  let hit: B | null = null;
  for (const b of bubbles) if (bubbleContains(b, x, y) && (!hit || b.order >= hit.order)) hit = b;
  return hit;
}
