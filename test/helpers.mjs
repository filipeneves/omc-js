// Shared fixtures: a tiny valid PNG header, a manifest, and a measurer with known widths.
import { crc32 } from "../dist/index.js";

/** A PNG with the given size (signature + IHDR + IEND; enough for header checks, not decodable). */
export function png(width, height) {
  const chunk = (type, body) => {
    const out = new Uint8Array(12 + body.length);
    const v = new DataView(out.buffer);
    v.setUint32(0, body.length);
    out.set(new TextEncoder().encode(type), 4);
    out.set(body, 8);
    v.setUint32(8 + body.length, crc32(out.subarray(4, 8 + body.length)));
    return out;
  };
  const ihdr = new Uint8Array(13);
  const v = new DataView(ihdr.buffer);
  v.setUint32(0, width);
  v.setUint32(4, height);
  ihdr.set([8, 0, 0, 0, 0], 8);
  const parts = [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IEND", new Uint8Array())];
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

export function bubble(extra = {}) {
  return {
    id: "b1",
    order: 1,
    role: "dialogue",
    shape: "ellipse",
    x: 100,
    y: 100,
    w: 200,
    h: 300,
    fillColor: "#FFFFFF",
    fontId: null,
    fontSize: 20,
    align: "center",
    translations: { en: "Senpai... is it really here?", "pt-BR": "Senpai... é mesmo aqui?" },
    notes: { en: "Senpai: an upperclassman." },
    sourceText: "{先輩|せんぱい}…本当にここですか？",
    ...extra,
  };
}

export function manifest(extra = {}) {
  return {
    specVersion: "1.0.0",
    series: {
      id: "lanterns",
      title: "Lanterns of the Night Ward",
      originalTitle: "夜回りの灯",
      author: "",
      artist: "",
      publisher: "",
      genres: [],
      synopsis: "",
      readingDirection: "rtl",
      coverPath: null,
    },
    chapter: {
      number: 1,
      volume: 1,
      title: "The Lanterns Light Themselves",
      releaseDate: "2026-12-02",
      coverPath: null,
      defaultLanguage: "en",
      availableLanguages: ["en", "pt-BR"],
      sourceLanguage: "ja",
    },
    fonts: [],
    pages: [
      { index: 1, imagePath: "pages/001.png", width: 600, height: 850, isSpread: false, grayscale: true, bubbles: [bubble()] },
      { index: 2, imagePath: "pages/002.png", width: 600, height: 850, isSpread: false, grayscale: true, bubbles: [] },
    ],
    ...extra,
  };
}

export const files = () => ({ "pages/001.png": png(600, 850), "pages/002.png": png(600, 850) });

/** Every character is 0.5 em wide; CJK characters (U+2E80 and up) are 1 em. */
export const measurer = {
  measure(text, font) {
    const size = Number(/([\d.]+)px/.exec(font)[1]);
    return [...text].reduce((s, ch) => s + ((ch.codePointAt(0) ?? 0) >= 0x2e80 ? 1 : 0.5) * size, 0);
  },
};
