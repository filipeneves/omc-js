/**
 * Furigana for the learner view (spec §4.1): readings added to Japanese text with a
 * morphological analyser you supply, and a filter that keeps only the readings a reader at a
 * given level needs. Works on lettering markup (spec §2.1); authored ruby is never replaced.
 */
import { KANJI_BY_GRADE } from "./kanjiGrades.js";
import { hasRuby, parseRich, serializeRich, textChars, type TextRun } from "./rich.js";

const KANJI_CLASS = "㐀-䶿一-鿿豈-﫿\\u{20000}-\\u{3134F}々〆〇ヶ";
const KANJI = new RegExp(`[${KANJI_CLASS}]`, "u");
const KANJI_RUNS = new RegExp(`[${KANJI_CLASS}]+|[^${KANJI_CLASS}]+`, "gu");

/** Whether a character is a kanji (CJK ideograph, or one of 々 〆 〇 ヶ). */
export const isKanji = (ch: string): boolean => KANJI.test(ch);

/** Katakana to hiragana (ァ–ヶ); every other character is kept. */
export function toHiragana(s: string): string {
  return s.replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
}

/** One token of a Japanese morphological analyser, shaped like kuromoji's output. */
export interface ReadingToken {
  /** The text as it appears. */
  surface_form: string;
  /** Its reading in katakana or hiragana; absent or `"*"` when unknown. */
  reading?: string;
}

/** Anything that splits Japanese text into tokens with readings, such as a kuromoji tokenizer. */
export interface ReadingTokenizer {
  tokenize(text: string): ReadingToken[];
}

/**
 * Splits a word into kanji and kana parts and gives each kanji part its share of the reading:
 * 食べる + タベル gives 食(た)べる. Falls back to one reading over the whole word.
 */
export function alignReading(surface: string, reading: string | undefined): { text: string; ruby?: string }[] {
  if (!reading || reading === "*" || !KANJI.test(surface)) return [{ text: surface }];
  const hira = toHiragana(reading);
  const parts = surface.match(KANJI_RUNS) ?? [surface];
  const pattern = parts.map((p) => (KANJI.test(p) ? "(.+?)" : `(${toHiragana(p).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})`)).join("");
  const m = new RegExp(`^${pattern}$`, "u").exec(hira);
  if (!m) return hira === toHiragana(surface) ? [{ text: surface }] : [{ text: surface, ruby: hira }];
  return parts.map((p, i) => (KANJI.test(p) ? { text: p, ruby: m[i + 1] } : { text: p }));
}

/**
 * Adds readings to every kanji word of lettering markup, using `tokenizer`. Runs that already
 * have ruby keep it; bold and italic are kept. Text without kanji is returned unchanged.
 */
export function addReadings(text: string, tokenizer: ReadingTokenizer): string {
  if (!KANJI.test(text)) return text;
  const out: TextRun[] = [];
  for (const run of parseRich(text)) {
    if (run.ruby || !KANJI.test(run.text)) {
      out.push(run);
      continue;
    }
    for (const token of tokenizer.tokenize(run.text)) {
      for (const part of alignReading(token.surface_form, token.reading)) {
        out.push({ text: part.text, bold: run.bold, italic: run.italic, ...(part.ruby ? { ruby: [part.ruby] } : {}) });
      }
    }
  }
  return serializeRich(out);
}

/** Whether the text has kanji outside its ruby, which {@link addReadings} would cover. */
export function needsReadings(text: string): boolean {
  return KANJI.test(text) && parseRich(text).some((r) => !r.ruby && KANJI.test(r.text));
}

/**
 * Reading levels for {@link rubyForLevel}: 0 shows every reading; 1–6 hide the readings of
 * kanji taught up to that school grade; 7 hides them for every jōyō kanji.
 */
export const FURIGANA_LEVELS: readonly { value: number; label: string }[] = [
  { value: 0, label: "Every kanji" },
  { value: 1, label: "Kanji beyond grade 1 (80 known)" },
  { value: 2, label: "Kanji beyond grade 2 (240 known)" },
  { value: 3, label: "Kanji beyond grade 3 (440 known)" },
  { value: 4, label: "Kanji beyond grade 4 (642 known)" },
  { value: 5, label: "Kanji beyond grade 5 (835 known)" },
  { value: 6, label: "Kanji beyond primary school (1,026 known)" },
  { value: 7, label: "Kanji beyond the jōyō list (2,136 known)" },
];

let gradeMap: Map<string, number> | null = null;

/** The school grade a kanji is taught in (1–6), 8 for the rest of the jōyō kanji, or undefined. */
export function kanjiGrade(ch: string): number | undefined {
  if (!gradeMap) {
    gradeMap = new Map();
    for (const [grade, chars] of Object.entries(KANJI_BY_GRADE)) for (const c of chars) gradeMap.set(c, Number(grade));
  }
  return gradeMap.get(ch.replace(/\p{M}/gu, "")); // 葛 + a variation selector is still 葛
}

function unknownKanji(ch: string, level: number): boolean {
  // Iteration and abbreviation marks (人々, 一ヶ月) are read with their neighbours.
  if (!isKanji(ch) || "々〆〇ヶ".includes(ch)) return false;
  const grade = kanjiGrade(ch);
  return grade === undefined || grade > (level >= 7 ? 8 : level);
}

/** A reading with anything but hiragana is a gloss (本気 read as マジ), not a pronunciation. */
const GLOSS = /[^ぁ-ゟー]/u;

/**
 * Drops the readings a reader at `level` (see {@link FURIGANA_LEVELS}) doesn't need. A word keeps
 * its reading while any of its kanji is above the level; mono ruby is decided per character.
 * Glosses, and ruby over kana or Latin text, are always kept. Level 0 returns the text as is.
 */
export function rubyForLevel(text: string, level: number): string {
  if (level <= 0 || !hasRuby(text)) return text;
  const out: TextRun[] = [];
  for (const run of parseRich(text)) {
    if (!run.ruby) {
      out.push(run);
      continue;
    }
    const chars = textChars(run.text);
    if (run.ruby.length > 1) {
      chars.forEach((ch, i) => out.push({ text: ch, bold: run.bold, italic: run.italic, ...(unknownKanji(ch, level) ? { ruby: [run.ruby![i]] } : {}) }));
    } else if (!chars.some(isKanji) || GLOSS.test(run.ruby[0]) || chars.some((ch) => unknownKanji(ch, level))) {
      out.push(run);
    } else {
      out.push({ text: run.text, bold: run.bold, italic: run.italic });
    }
  }
  return serializeRich(out);
}
