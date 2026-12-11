/**
 * The text layout profile (spec §5): fitting, line breaking, vertical layout and ruby, so that
 * every reader produces the same lines, sizes and positions given the same advance widths.
 * Ported from the reference implementation (`layoutBubbleText` in `packages/core` of github.com/filipeneves/openmangachapter).
 */
import { fallbackFonts, isCjk, resolveFontId, textBoxOf } from "./manifest.js";
import { parseRich, textChars, type TextRun } from "./rich.js";
import type { BubbleRole, OmcBubble, OmcFont, Rect } from "./types.js";

/** Shrink-to-fit stops at this em size, in image pixels (spec §5.5). */
export const MIN_FONT_SIZE = 6;
/** Ruby is set at this fraction of the em size (spec §5.6). */
export const RUBY_SCALE = 0.5;
const RUBY_PITCH = 0.5;

/** Measures advance widths. `font` is a CSS font shorthand, as for `CanvasRenderingContext2D.font`. */
export interface TextMeasurer {
  measure(text: string, font: string): number;
}

type Ctx2D = Pick<CanvasRenderingContext2D, "font" | "measureText">;

/** A measurer backed by a 2D canvas context (a scratch one is created when none is given). */
export function canvasMeasurer(ctx?: Ctx2D): TextMeasurer {
  let c: Ctx2D | null = ctx ?? null;
  const get = (): Ctx2D => {
    if (c) return c;
    if (typeof OffscreenCanvas !== "undefined") c = new OffscreenCanvas(4, 4).getContext("2d") as unknown as Ctx2D;
    else if (typeof document !== "undefined") c = document.createElement("canvas").getContext("2d")!;
    if (!c) throw new Error("No canvas available to measure text: pass a TextMeasurer in options.measurer.");
    return c;
  };
  return {
    measure(text, font) {
      const ctx2 = get();
      ctx2.font = font;
      return ctx2.measureText(text).width;
    },
  };
}

let defaultMeasurer: TextMeasurer | null = null;

/** One glyph run placed by the layout, in image space. `y` is the vertical centre of the em box. */
export interface Piece {
  text: string;
  x: number;
  y: number;
  /** CSS font shorthand. */
  font: string;
  /** Drawn rotated 90° clockwise about (x, y) (sideways Latin and rotated punctuation in vertical text). */
  sideways: boolean;
  /** Tate-chu-yoko: squeeze the glyphs to this width. */
  maxWidth?: number;
  /** A ruby reading. */
  ruby?: boolean;
}

/** A bubble's fitted text: everything needed to draw it, in image space. */
export interface TextLayout {
  /** Em size after fitting (spec §5.5). */
  size: number;
  /** Glyph runs with their positions, in drawing order. */
  pieces: Piece[];
  /** False when the text overflows even at 6 px (it is still drawn in full). */
  fits: boolean;
  /** Laid out in columns, top to bottom, right to left (spec §5.4). */
  vertical: boolean;
  /** The text box the layout fits in (spec §5.1). */
  box: Rect;
  /** Letter spacing in pixels (sfx). */
  letterSpacing: number;
}

/** Options of {@link layoutBubbleText}. */
export interface LayoutOptions {
  /** Embedded fonts of the chapter (for font resolution, spec §5.2). */
  fonts?: OmcFont[];
  /** CSS family name per font id, from `loadFonts`. Fonts without one use the system fallback. */
  families?: Record<string, string>;
  /** Text measurer; defaults to a scratch canvas. */
  measurer?: TextMeasurer;
  /** Lay out ruby readings (default true). False lays out as if there were none (spec §5.6 rule 6). */
  ruby?: boolean;
}

/** Vertical layout (spec §5.4): forced by `writingMode`, or automatic for tall ja/zh bubbles. */
export function isVertical(b: Pick<OmcBubble, "w" | "h" | "writingMode">, lang: string): boolean {
  if (b.writingMode === "vertical") return true;
  if (b.writingMode === "horizontal") return false;
  const base = lang.split("-")[0].toLowerCase();
  return (base === "ja" || base === "zh") && b.h > b.w * 1.15;
}

/** Characters that must not start a line or column (spec §5.3 step 4). */
export const LINE_START_FORBIDDEN = new Set(
  Array.from(
    "、。，．・：；？！‼⁇⁈⁉）〕］｝〉》」』】〙〗〟’”｠»ゝゞーァィゥェォッャュョヮヵヶぁぃぅぇぉっゃゅょゎゕゖㇰㇱㇲㇳㇴㇵㇶㇷㇸㇹㇺㇻㇼㇽㇾㇿ々〻‐゠–〜～…‥,.!?:;)]}",
  ),
);
const ROTATED = new Set(Array.from("ー－～〜…‥—―（）「」『』【】〔〕〈〉《》［］｛｝〘〙〖〗"));
const RAISED = new Set(Array.from("、。，．"));
const TCY_MARKS = new Set(["!!", "!?", "?!", "??"]);

/** Role styles (spec §5.2). */
export function roleStyle(role: BubbleRole, lang: string) {
  return {
    weight: role === "shout" || role === "sfx" ? 800 : 600,
    italic: role === "thought" && !isCjk(lang),
    upper: role === "shout" || role === "sfx",
    letterSpacing: role === "sfx" ? 0.04 : 0,
  };
}
type Style = ReturnType<typeof roleStyle>;

function fontOf(size: number, run: Pick<TextRun, "bold" | "italic">, base: Style, family: string) {
  const weight = run.bold ? Math.max(base.weight, 800) : base.weight;
  const italic = run.italic !== base.italic;
  return `${italic ? "italic " : ""}${weight} ${size.toFixed(2)}px ${family}`;
}

const isUpright = (ch: string) => (ch.codePointAt(0) ?? 0) >= 0x2e80;

interface Seg {
  text: string;
  run: TextRun;
  ruby?: string;
}
interface Token {
  segs: Seg[];
  space: boolean;
  newline: boolean;
}

const firstChar = (t: Token) => textChars(t.segs[0]?.text ?? "")[0];

function tokenize(runs: TextRun[], breakAll: boolean, showRuby: boolean): Token[] {
  const out: Token[] = [];
  let word: Seg[] = [];
  const flushWord = () => {
    if (word.length) out.push({ segs: word, space: false, newline: false });
    word = [];
  };
  for (const run of runs) {
    if (run.ruby && showRuby) {
      const chars = textChars(run.text);
      const units: Seg[] =
        run.ruby.length > 1 && run.ruby.length === chars.length
          ? chars.map((ch, k) => ({ text: ch, run, ruby: run.ruby![k] }))
          : [{ text: run.text, run, ruby: run.ruby.join("") }];
      if (breakAll) for (const u of units) out.push({ segs: [u], space: false, newline: false });
      else word.push(...units);
      continue;
    }
    for (const part of run.text.split(/(\n)/)) {
      if (part === "\n") {
        flushWord();
        out.push({ segs: [], space: false, newline: true });
        continue;
      }
      if (breakAll) {
        for (const ch of textChars(part)) {
          if (/\s/.test(ch)) flushWord();
          out.push({ segs: [{ text: ch, run }], space: /\s/.test(ch), newline: false });
        }
        continue;
      }
      for (const p of part.split(/(\s+)/).filter(Boolean)) {
        if (/^\s+$/.test(p)) {
          flushWord();
          out.push({ segs: [{ text: p, run }], space: true, newline: false });
        } else word.push({ text: p, run });
      }
    }
  }
  flushWord();
  return out;
}

const hasRubySegs = (tokens: Token[]) => tokens.some((t) => t.segs.some((s) => s.ruby));

function layoutHorizontal(m: TextMeasurer, tokens: Token[], size: number, b: OmcBubble, family: string, style: Style, box: Rect, breakAll: boolean) {
  const rubySize = size * RUBY_SCALE;
  const spacing = style.letterSpacing * size;
  type Item = { seg: Seg; w: number; bw: number; rw: number; space: boolean };
  const measure = (seg: Seg, space: boolean): Item => {
    const bw = m.measure(seg.text, fontOf(size, seg.run, style, family)) + textChars(seg.text).length * spacing;
    if (!seg.ruby) return { seg, w: bw, bw, rw: 0, space };
    const rw = m.measure(seg.ruby, fontOf(rubySize, seg.run, style, family)) + textChars(seg.ruby).length * spacing;
    return { seg, w: Math.max(bw, rw), bw, rw, space };
  };
  const lines: Item[][] = [[]];
  let lineW = 0;
  let splitWord = false;
  const cur = () => lines[lines.length - 1];
  const push = (item: Item) => {
    cur().push(item);
    lineW += item.w;
  };
  const breakLine = () => {
    const line = cur();
    while (line.length && line[line.length - 1].space) line.pop();
    lines.push([]);
    lineW = 0;
  };
  for (const t of tokens) {
    if (t.newline) {
      breakLine();
      continue;
    }
    if (t.space && cur().length === 0) continue;
    const items = t.segs.map((s) => measure(s, t.space));
    const w = items.reduce((s, i) => s + i.w, 0);
    if (lineW + w > box.w + 0.5 && cur().length && !t.space) {
      if (breakAll && LINE_START_FORBIDDEN.has(firstChar(t))) {
        items.forEach(push); // hang at the end of the line
        continue;
      }
      breakLine();
    }
    if (lineW + w <= box.w + 0.5 || cur().length === 0) {
      const atoms =
        w > box.w + 0.5 && !t.space
          ? items.flatMap((i) => (i.seg.ruby ? [i] : textChars(i.seg.text).map((ch) => measure({ text: ch, run: i.seg.run }, false))))
          : null;
      if (atoms && atoms.length > 1) {
        splitWord = true;
        for (const a of atoms) {
          if (lineW + a.w > box.w + 0.5 && cur().length) breakLine();
          push(a);
        }
        continue;
      }
      items.forEach(push);
    } else {
      breakLine();
    }
  }
  const last = cur();
  while (last.length && last[last.length - 1].space) last.pop();
  if (!last.length && lines.length > 1) lines.pop();

  const ruby = hasRubySegs(tokens);
  const lh = size * (1.18 + (ruby ? RUBY_PITCH : 0));
  const totalH = lines.length * lh;
  const fits = totalH <= box.h + 1 && !splitWord;
  const pieces: Piece[] = [];
  let y = box.y + (box.h - totalH) / 2 + lh / 2 + (ruby ? size * 0.25 : 0);
  for (const line of lines) {
    const w = line.reduce((s, i) => s + i.w, 0);
    let x = b.align === "left" ? box.x : b.align === "right" ? box.x + box.w - w : box.x + (box.w - w) / 2;
    for (const item of line) {
      if (!item.space) {
        const { seg } = item;
        pieces.push({ text: seg.text, x: x + (item.w - item.bw) / 2, y, font: fontOf(size, seg.run, style, family), sideways: false });
        if (seg.ruby) {
          pieces.push({ text: seg.ruby, x: x + (item.w - item.rw) / 2, y: y - size * 0.75, font: fontOf(rubySize, seg.run, style, family), sideways: false, ruby: true });
        }
      }
      x += item.w;
    }
    y += lh;
  }
  return { pieces, fits };
}

type CellKind = "upright" | "sideways" | "rotated" | "raised" | "tcy";

function cellKind(ch: string): CellKind {
  if (RAISED.has(ch)) return "raised";
  if (ROTATED.has(ch)) return "rotated";
  return isUpright(ch) || /\s/.test(ch) ? "upright" : "sideways";
}

type VCell = { text: string; run: TextRun; kind: CellKind; ruby?: string };

function verticalCells(tokens: Token[]): (VCell | null)[] {
  const chars: ({ ch: string; run: TextRun } | { seg: Seg } | null)[] = [];
  for (const t of tokens) {
    if (t.newline) chars.push(null);
    else
      for (const s of t.segs) {
        if (s.ruby) chars.push({ seg: s });
        else for (const ch of textChars(s.text)) chars.push({ ch, run: s.run });
      }
  }
  const chAt = (i: number) => {
    const c = chars[i];
    return c && "ch" in c ? c.ch : "";
  };
  const digit = (i: number) => /^[0-9]$/.test(chAt(i));
  const mark = (i: number) => /^[!?]$/.test(chAt(i));
  const out: (VCell | null)[] = [];
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i];
    if (!c) {
      out.push(null);
      continue;
    }
    if ("seg" in c) {
      out.push({ text: c.seg.text, run: c.seg.run, kind: "upright", ruby: c.seg.ruby });
      continue;
    }
    if (digit(i) && !digit(i - 1)) {
      let n = 1;
      while (digit(i + n)) n++;
      if (n <= 2) {
        out.push({ text: Array.from({ length: n }, (_, k) => chAt(i + k)).join(""), run: c.run, kind: "tcy" });
        i += n - 1;
        continue;
      }
    }
    if (mark(i) && mark(i + 1) && !mark(i - 1) && !mark(i + 2) && TCY_MARKS.has(c.ch + chAt(i + 1))) {
      out.push({ text: c.ch + chAt(i + 1), run: c.run, kind: "tcy" });
      i++;
      continue;
    }
    out.push({ text: c.ch, run: c.run, kind: cellKind(c.ch) });
  }
  return out;
}

function placeVertical(text: string, kind: CellKind, w: number, font: string, cx: number, y: number, em: number): Piece {
  const p: Piece = { text, x: cx - w / 2, y: y + em / 2, font, sideways: false };
  if (kind === "sideways") Object.assign(p, { x: cx, y, sideways: true });
  else if (kind === "rotated") Object.assign(p, { x: cx, y: y + (em - w) / 2, sideways: true });
  else if (kind === "raised") Object.assign(p, { x: p.x + em / 2, y: p.y - em / 2 });
  else if (kind === "tcy" && w > em) Object.assign(p, { x: cx - em / 2, maxWidth: em });
  return p;
}

function layoutVertical(m: TextMeasurer, tokens: Token[], size: number, b: OmcBubble, family: string, style: Style, box: Rect) {
  const rubySize = size * RUBY_SCALE;
  type Sub = { text: string; kind: CellKind; w: number; adv: number };
  type Cell = VCell & { adv: number; w: number; base?: Sub[]; reading?: Sub[]; baseLen?: number; rubyLen?: number };
  const cols: Cell[][] = [[]];
  let colH = 0;
  for (const c of verticalCells(tokens)) {
    if (!c) {
      cols.push([]);
      colH = 0;
      continue;
    }
    let cell: Cell;
    const font = fontOf(size, c.run, style, family);
    if (c.ruby) {
      const base = textChars(c.text).map((ch): Sub => {
        const kind = cellKind(ch);
        const w = m.measure(ch, font);
        return { text: ch, kind, w, adv: kind === "sideways" ? w : size };
      });
      const rFont = fontOf(rubySize, c.run, style, family);
      const reading = textChars(c.ruby).map((ch): Sub => ({ text: ch, kind: ROTATED.has(ch) ? "rotated" : "upright", w: m.measure(ch, rFont), adv: rubySize }));
      const baseLen = base.reduce((s, x) => s + x.adv, 0);
      const rubyLen = reading.length * rubySize;
      cell = { ...c, w: 0, adv: Math.max(baseLen, rubyLen), base, reading, baseLen, rubyLen };
    } else {
      const w = m.measure(c.text, font);
      cell = { ...c, w, adv: c.kind === "sideways" ? w : size };
    }
    const col = cols[cols.length - 1];
    if (colH + cell.adv > box.h + 0.5 && col.length && !LINE_START_FORBIDDEN.has(textChars(c.text)[0])) {
      cols.push([]);
      colH = 0;
    }
    cols[cols.length - 1].push(cell);
    colH += cell.adv;
  }
  const ruby = hasRubySegs(tokens);
  const colW = size * (1.35 + (ruby ? RUBY_PITCH : 0));
  const totalW = cols.length * colW;
  const fits = totalW <= box.w + 1;
  const pieces: Piece[] = [];
  let cx = box.x + (box.w + totalW) / 2 - colW / 2;
  for (const col of cols) {
    const bx = cx - (ruby ? size * 0.25 : 0);
    const h = col.reduce((s, c) => s + c.adv, 0);
    let y = b.align === "left" ? box.y : b.align === "right" ? box.y + box.h - h : box.y + (box.h - h) / 2;
    for (const cell of col) {
      const font = fontOf(size, cell.run, style, family);
      if (cell.base && cell.reading) {
        let by = y + (cell.adv - cell.baseLen!) / 2;
        for (const s of cell.base) {
          if (s.text.trim()) pieces.push(placeVertical(s.text, s.kind, s.w, font, bx, by, size));
          by += s.adv;
        }
        const rubyFont = fontOf(rubySize, cell.run, style, family);
        let ry = y + (cell.adv - cell.rubyLen!) / 2;
        for (const s of cell.reading) {
          if (s.text.trim()) pieces.push({ ...placeVertical(s.text, s.kind, s.w, rubyFont, bx + size * 0.75, ry, rubySize), ruby: true });
          ry += s.adv;
        }
      } else if (cell.text.trim()) {
        pieces.push(placeVertical(cell.text, cell.kind, cell.w, font, bx, y, size));
      }
      y += cell.adv;
    }
    cx -= colW;
  }
  return { pieces, fits };
}

function safeLocale(lang: string): string | undefined {
  try {
    return Intl.getCanonicalLocales(lang)[0];
  } catch {
    return undefined;
  }
}

/** The CSS font-family for a bubble in a language: the embedded font if loaded, then a system stack. */
export function fontFamilyFor(b: OmcBubble, lang: string, options: LayoutOptions = {}): string {
  const id = resolveFontId(b, lang, options.fonts ?? []);
  const family = id ? options.families?.[id] : undefined;
  return family ? `"${family}", ${fallbackFonts(lang)}` : fallbackFonts(lang);
}

/** Lays out one bubble's text in one language, shrinking it by 7% steps until it fits (spec §5.5). */
export function layoutBubbleText(b: OmcBubble, text: string, lang: string, options: LayoutOptions = {}): TextLayout {
  const measurer = options.measurer ?? (defaultMeasurer ??= canvasMeasurer());
  const style = roleStyle(b.role, lang);
  const family = fontFamilyFor(b, lang, options);
  const locale = safeLocale(lang);
  const upper = (s: string) => (style.upper ? s.toLocaleUpperCase(locale) : s);
  const runs = parseRich(text.replace(/\r\n?/g, "\n")).map((r) => ({ ...r, text: upper(r.text), ruby: r.ruby?.map(upper) }));
  const vertical = isVertical(b, lang);
  const box = textBoxOf(b);
  const breakAll = vertical || isCjk(lang);
  const tokens = tokenize(runs, breakAll, options.ruby !== false);
  for (let k = 0; ; k++) {
    const size = Math.max(MIN_FONT_SIZE, b.fontSize * 0.93 ** k);
    const r = vertical ? layoutVertical(measurer, tokens, size, b, family, style, box) : layoutHorizontal(measurer, tokens, size, b, family, style, box, breakAll);
    if (r.fits || size <= MIN_FONT_SIZE || k > 200) {
      return { size, pieces: r.pieces, fits: r.fits, vertical, box, letterSpacing: style.letterSpacing * size };
    }
  }
}
