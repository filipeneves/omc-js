/** Lettering markup (spec §2.1) and character counting (spec §5). */

export interface TextRun {
  text: string;
  bold: boolean;
  italic: boolean;
  /** Ruby readings: one for the whole base (group ruby) or one per base character (mono ruby). */
  ruby?: string[];
}

/**
 * Characters as the spec counts them: a code point with the combining marks after it, so 𠮟
 * (outside the BMP) or 葛 + U+E0100 is one character.
 */
export function textChars(s: string): string[] {
  return s.match(/\P{M}\p{M}*|\p{M}+/gu) ?? [];
}

const ESCAPABLE = new Set(["*", "\\", "{", "}", "|"]);

function readRubyGroup(input: string, start: number): { base: string; ruby: string[]; end: number } | null {
  const parts: string[] = [""];
  for (let i = start + 1; i < input.length; i++) {
    const c = input[i];
    if (c === "\\" && ESCAPABLE.has(input[i + 1])) {
      parts[parts.length - 1] += input[++i];
    } else if (c === "|") {
      parts.push("");
    } else if (c === "}") {
      const [base, ...readings] = parts;
      if (!base || !readings.length || readings.some((r) => !r)) return null;
      const mono = readings.length > 1 && readings.length === textChars(base).length;
      return { base, ruby: mono ? readings : [readings.join("")], end: i };
    } else if (c === "{" || c === "\n" || c === "\r") {
      return null;
    } else {
      parts[parts.length - 1] += c;
    }
  }
  return null;
}

/**
 * Parses `**bold**`, `*italic*`, `***both***`, ruby `{漢字|かんじ}` / `{漢字|かん|じ}` and the
 * escapes `\* \\ \{ \} \|`. Everything else is plain text; U+000A is a hard break.
 */
export function parseRich(input: string): TextRun[] {
  const runs: TextRun[] = [];
  let bold = false;
  let italic = false;
  let buf = "";
  const flush = () => {
    if (buf) runs.push({ text: buf, bold, italic });
    buf = "";
  };
  for (let i = 0; i < input.length; i++) {
    const c = input[i];
    if (c === "\\" && ESCAPABLE.has(input[i + 1])) {
      buf += input[++i];
      continue;
    }
    if (c === "{") {
      const group = readRubyGroup(input, i);
      if (group) {
        flush();
        runs.push({ text: group.base, bold, italic, ruby: group.ruby });
        i = group.end;
        continue;
      }
    }
    if (c === "*") {
      let n = 1;
      while (input[i + n] === "*" && n < 3) n++;
      flush();
      if (n >= 2) bold = !bold;
      if (n !== 2) italic = !italic;
      i += n - 1;
      continue;
    }
    buf += c;
  }
  flush();
  return runs;
}

const escapeRich = (s: string) => s.replace(/[*\\{}|]/g, (c) => `\\${c}`);

/** The inverse of {@link parseRich}: markup for runs, escaping what needs it. */
export function serializeRich(runs: TextRun[]): string {
  let out = "";
  let bold = false;
  let italic = false;
  const style = (b: boolean, i: boolean) => {
    const tb = b !== bold;
    const ti = i !== italic;
    out += tb && ti ? "***" : tb ? "**" : ti ? "*" : "";
    bold = b;
    italic = i;
  };
  for (const r of runs) {
    if (!r.text) continue;
    style(r.bold, r.italic);
    out += r.ruby ? `{${escapeRich(r.text)}|${r.ruby.map(escapeRich).join("|")}}` : escapeRich(r.text);
  }
  style(false, false);
  return out;
}

/** The text without markup: what a reader without markup support draws (ruby keeps its base). */
export function plainText(input: string): string {
  return parseRich(input)
    .map((r) => r.text)
    .join("");
}

/** Whether the text uses ruby (feature `ruby`). */
export function hasRuby(input: string): boolean {
  return input.includes("{") && parseRich(input).some((r) => r.ruby);
}

/** Whether the text uses bold or italic markup (feature `richText`). */
export function hasMarkup(input: string): boolean {
  return input.includes("*") && parseRich(input).some((r) => r.bold || r.italic);
}

/** True when the text has at least one character that is not white space (spec §4). */
export function hasText(input: string | undefined | null): input is string {
  return !!input && /\S/u.test(input);
}
