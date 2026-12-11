// Features that match the desktop reader: furigana for learners, reading progress keys, and
// the manifest warnings it shows when a chapter is opened.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  addReadings,
  alignReading,
  chapterKey,
  einkTone,
  FURIGANA_LEVELS,
  kanjiGrade,
  needsReadings,
  readOmcSync,
  rubyForLevel,
  toHiragana,
  validateManifest,
  writeOmc,
} from "../dist/index.js";
import { bubble, files, manifest } from "./helpers.mjs";

/** A stand-in for kuromoji with a fixed dictionary. */
const tokenizer = {
  dict: { 先輩: "センパイ", 本当: "ホントウ", 食べる: "タベル", 夜回り: "ヨマワリ" },
  tokenize(text) {
    const out = [];
    let i = 0;
    while (i < text.length) {
      const word = Object.keys(this.dict).find((w) => text.startsWith(w, i));
      if (word) {
        out.push({ surface_form: word, reading: this.dict[word] });
        i += word.length;
      } else {
        out.push({ surface_form: text[i], reading: "*" });
        i++;
      }
    }
    return out;
  },
};

test("alignReading gives each kanji run its share of the reading", () => {
  assert.deepEqual(alignReading("食べる", "タベル"), [{ text: "食", ruby: "た" }, { text: "べる" }]);
  assert.deepEqual(alignReading("夜回り", "ヨマワリ"), [{ text: "夜回", ruby: "よまわ" }, { text: "り" }]);
  assert.deepEqual(alignReading("です", "デス"), [{ text: "です" }]);
  assert.equal(toHiragana("センパイ"), "せんぱい");
});

test("addReadings covers kanji and keeps authored ruby and markup", () => {
  assert.equal(addReadings("先輩…本当に？", tokenizer), "{先輩|せんぱい}…{本当|ほんとう}に？");
  assert.equal(addReadings("{先輩|せんぱい}と**本当**", tokenizer), "{先輩|せんぱい}と**{本当|ほんとう}**");
  assert.equal(addReadings("ひらがな", tokenizer), "ひらがな");
  assert.equal(needsReadings("{先輩|せんぱい}…本当"), true);
  assert.equal(needsReadings("{先輩|せんぱい}…"), false);
});

test("rubyForLevel hides readings of kanji the reader knows", () => {
  assert.equal(kanjiGrade("一"), 1);
  assert.equal(kanjiGrade("輩"), 8);
  assert.equal(FURIGANA_LEVELS.length, 8);
  const text = "{先輩|せんぱい}と{一|いち}";
  assert.equal(rubyForLevel(text, 0), text);
  // 一 is grade 1; 輩 is secondary school, so 先輩 keeps its reading until level 7.
  assert.equal(rubyForLevel(text, 1), "{先輩|せんぱい}と一");
  assert.equal(rubyForLevel(text, 7), "先輩と一");
  // Glosses are always kept.
  assert.equal(rubyForLevel("{本気|マジ}", 7), "{本気|マジ}");
});

test("chapterKey matches the desktop reader's progress key", () => {
  assert.equal(chapterKey(manifest()), "lanterns#1#1");
  const m = manifest();
  m.series.id = "";
  m.chapter.volume = null;
  m.chapter.number = 10.5;
  assert.equal(chapterKey(m), "Lanterns of the Night Ward##10.5");
});

test("einkTone sends paper to white and ink to black", () => {
  assert.equal(einkTone(240), 255);
  assert.equal(einkTone(10), 0);
  assert.equal(einkTone(128), 128);
});

test("the manifest warnings the desktop reader shows are reported", () => {
  const m = manifest();
  m.series.title = "";
  m.pages[1].imagePath = "pages/001.png";
  m.pages[0].bubbles = [bubble(), bubble({ id: "b2", x: 500, w: 200 }), bubble({ id: "b3", order: 2, w: 0 })];
  const messages = validateManifest(m).map((i) => `${i.level} ${i.path} ${i.message}`);
  assert.ok(messages.includes("warning /series/title is empty"));
  assert.ok(messages.includes("warning /pages/1/imagePath reuses the image of an earlier page"));
  assert.ok(messages.includes("warning /pages/0/bubbles/1/order repeats the reading order 1"));
  assert.ok(messages.includes("warning /pages/0/bubbles/1 extends past the page edge"));
  assert.ok(messages.includes("warning /pages/0/bubbles/2 has a non-positive size"));
});

test("opening a file reports manifest warnings without rejecting it", () => {
  const m = manifest();
  m.pages[0].bubbles.push(bubble({ id: "b2" }));
  const file = readOmcSync(writeOmc(m, files()).bytes);
  assert.deepEqual(file.warnings, ["manifest/pages/0/bubbles/1/order: repeats the reading order 1"]);
});
