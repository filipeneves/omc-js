import assert from "node:assert/strict";
import { test } from "node:test";
import {
  bubbleAt,
  isVertical,
  layoutBubbleText,
  letteringFor,
  parseRich,
  plainText,
  resolveFontId,
  serializeRich,
  spreadsOf,
  textBoxOf,
  textChars,
  textColorOf,
  validateManifest,
} from "../dist/index.js";
import { bubble, manifest, measurer } from "./helpers.mjs";

const lines = (layout) => {
  const byY = new Map();
  for (const p of layout.pieces.filter((p) => !p.ruby)) byY.set(p.y, (byY.get(p.y) ?? "") + p.text);
  return [...byY.values()];
};

test("rich text: emphasis, ruby and escapes", () => {
  assert.deepEqual(parseRich("a **b** *c*"), [
    { text: "a ", bold: false, italic: false },
    { text: "b", bold: true, italic: false },
    { text: " ", bold: false, italic: false },
    { text: "c", bold: false, italic: true },
  ]);
  assert.deepEqual(parseRich("{漢字|かん|じ}")[0].ruby, ["かん", "じ"]);
  assert.deepEqual(parseRich("{漢字|かんじ}")[0].ruby, ["かんじ"]);
  assert.equal(plainText("\\*not\\* {a|} {b|c}"), "*not* {a|} b");
  const runs = parseRich("x **y** {z|w} \\{");
  assert.deepEqual(parseRich(serializeRich(runs)), runs);
});

test("a character is a code point with its combining marks", () => {
  assert.deepEqual(textChars("𠮟葛\u{E0100}é"), ["𠮟", "葛\u{E0100}", "é"]);
});

test("text box insets ellipses by 14.6% and rects by up to 24 px", () => {
  assert.deepEqual(textBoxOf({ x: 0, y: 0, w: 100, h: 200, shape: "ellipse" }), { x: 14.6, y: 29.2, w: 70.8, h: 141.6 });
  assert.deepEqual(textBoxOf({ x: 0, y: 0, w: 1000, h: 100, shape: "rect" }), { x: 24, y: 6, w: 952, h: 88 });
  const tb = { x: 5, y: 6, w: 7, h: 8 };
  assert.deepEqual(textBoxOf({ x: 0, y: 0, w: 1000, h: 100, shape: "polygon", textBox: tb }), tb);
});

test("horizontal text breaks only at spaces and shrinks before splitting a word", () => {
  const b = bubble({ x: 0, y: 0, w: 141.24, h: 400, fontSize: 20 }); // text box 100 px wide
  const layout = layoutBubbleText(b, "aaaa bbbb cccc", "en", { measurer });
  assert.deepEqual(lines(layout), ["aaaabbbb", "cccc"]); // spaces are not drawn as pieces
  assert.equal(layout.size, 20);
  // A 12-letter word is 120 px at 20 px; it must shrink (7% steps) until it fits, not split.
  const long = layoutBubbleText(b, "abcdefghijkl", "en", { measurer });
  assert.equal(lines(long).length, 1);
  assert.ok(long.size < 20 && long.size * 6 <= 100.5);
  assert.ok(Math.abs(long.size - 20 * 0.93 ** Math.round(Math.log(long.size / 20) / Math.log(0.93))) < 1e-9);
});

test("text never goes below 6 px and is never truncated", () => {
  const b = bubble({ x: 0, y: 0, w: 20, h: 20, fontSize: 20 });
  const layout = layoutBubbleText(b, "this text is far too long to ever fit here", "en", { measurer });
  assert.equal(layout.size, 6);
  assert.equal(layout.fits, false);
  assert.equal(layout.pieces.map((p) => p.text).join(""), "thistextisfartoolongtoeverfithere");
});

test("CJK breaks anywhere and hangs line-start punctuation", () => {
  const b = bubble({ x: 0, y: 0, w: 141.24, h: 600, fontSize: 20, writingMode: "horizontal" }); // 5 CJK cells per line
  const layout = layoutBubbleText(b, "あいうえお。かきく", "ja", { measurer });
  assert.deepEqual(lines(layout), ["あいうえお。", "かきく"]);
});

test("vertical layout: automatic for tall ja bubbles, never for Korean", () => {
  assert.equal(isVertical({ w: 100, h: 200 }, "ja"), true);
  assert.equal(isVertical({ w: 100, h: 110 }, "ja"), false);
  assert.equal(isVertical({ w: 100, h: 200 }, "ko"), false);
  assert.equal(isVertical({ w: 100, h: 200, writingMode: "horizontal" }, "zh-Hant"), false);
  const b = bubble({ x: 0, y: 0, w: 100, h: 300 });
  const layout = layoutBubbleText(b, "先輩…本当", "ja", { measurer });
  assert.equal(layout.vertical, true);
  const xs = new Set(layout.pieces.map((p) => Math.round(p.x)));
  assert.ok(xs.size >= 1);
  const ellipsis = layout.pieces.find((p) => p.text === "…");
  assert.equal(ellipsis.sideways, true);
});

test("ruby readings are laid out at half size and can be hidden", () => {
  const b = bubble({ x: 0, y: 0, w: 400, h: 200, writingMode: "horizontal", fontSize: 20 });
  const withRuby = layoutBubbleText(b, "{漢字|かんじ}", "ja", { measurer });
  const reading = withRuby.pieces.find((p) => p.ruby);
  assert.equal(reading.text, "かんじ");
  assert.match(reading.font, /10\.00px/);
  const hidden = layoutBubbleText(b, "{漢字|かんじ}", "ja", { measurer, ruby: false });
  assert.equal(hidden.pieces.some((p) => p.ruby), false);
});

test("no substitution between languages; the learner view uses sourceText", () => {
  const b = bubble({ translations: { en: "Hi", fr: "   " } });
  assert.equal(letteringFor(b, "en"), "Hi");
  assert.equal(letteringFor(b, "EN"), "Hi");
  assert.equal(letteringFor(b, "fr"), null);
  assert.equal(letteringFor(b, "pt-PT"), null);
  assert.equal(letteringFor(b, "raw"), null);
  assert.equal(letteringFor(b, "learner"), b.sourceText);
});

test("font resolution order and language coverage", () => {
  const fonts = [
    { id: "gen", role: "general", langCodes: [] },
    { id: "pt", role: "dialogue", langCodes: ["pt"] },
    { id: "ja", role: "general", langCodes: ["ja"] },
  ];
  assert.equal(resolveFontId({ role: "dialogue", fontId: null }, "pt-BR", fonts), "pt");
  assert.equal(resolveFontId({ role: "dialogue", fontId: null }, "en", fonts), "gen");
  assert.equal(resolveFontId({ role: "dialogue", fontId: "missing", fontIds: { ja: "ja" } }, "ja", fonts), "ja");
});

test("text colour follows fill luminance unless textColor is set", () => {
  assert.equal(textColorOf({ fillColor: "#FFFFFF" }), "#000000");
  assert.equal(textColorOf({ fillColor: "#202020" }), "#FFFFFF");
  assert.equal(textColorOf({ fillColor: "#FFFFFF", textColor: "#FF0000" }), "#FF0000");
});

test("spreads: first page alone, spreads alone, rtl puts the earlier page on the right", () => {
  const m = manifest();
  m.pages = [1, 2, 3, 4, 5].map((i) => ({ index: i, imagePath: `p/${i}.png`, width: 1, height: 1, isSpread: i === 4, grayscale: false, bubbles: [] }));
  assert.deepEqual(
    spreadsOf(m).map((s) => s.pages),
    [[0], [1, 2], [3], [4]],
  );
  assert.deepEqual(spreadsOf(m)[1], { pages: [1, 2], left: 2, right: 1 });
  m.chapter.spreadStart = "paired";
  assert.deepEqual(
    spreadsOf(m).map((s) => s.pages),
    [[0, 1], [2], [3], [4]],
  );
});

test("validation flags polygon boxes and unused requires", () => {
  const m = manifest();
  m.pages[0].bubbles[0] = bubble({ shape: "polygon", points: [[0, 0], [10, 0], [5, 9]], x: 0, y: 0, w: 99, h: 9 });
  m.requires = ["ruby"];
  const errs = validateManifest(m).filter((i) => i.level === "error").map((i) => i.message);
  assert.ok(errs.some((e) => e.includes("bounding box")));
  assert.ok(errs.some((e) => e.includes('"ruby"')));
});

test("hit-testing follows the mask shape and picks the top bubble", () => {
  const a = bubble({ id: "a", order: 1, x: 0, y: 0, w: 100, h: 100 });
  const b = bubble({ id: "b", order: 2, shape: "rect", x: 50, y: 50, w: 100, h: 100 });
  assert.equal(bubbleAt([a, b], 5, 5), null); // outside the ellipse, inside its box
  assert.equal(bubbleAt([a, b], 50, 20).id, "a");
  assert.equal(bubbleAt([a, b], 70, 70).id, "b");
});
