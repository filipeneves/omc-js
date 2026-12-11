# @openmangachapter/omc

Read, validate, write, lay out and render **Open Manga Chapter** (`.omc`) files in JavaScript.
Follows specification 1.0.0. No dependencies, no framework, ES modules, TypeScript types included.

It handles a chapter the way the OMC Reader desktop app does, so an app built on it shows the
chapter the same way. That covers the checks on open, the warnings, text layout, language
tracks, the learner view with furigana levels, translator notes, two-page spreads, E-Ink mode
and reading-progress keys.

| Runs in | Reading, validating, writing | Text layout | Rendering, fonts |
| --- | --- | --- | --- |
| Browser | yes | yes | yes |
| Web worker | yes | yes | yes (`OffscreenCanvas`) |
| Node 20+ | yes | with your own measurer | no |

```sh
npm install @openmangachapter/omc
```

- [Open a chapter and draw a page](#open-a-chapter-and-draw-a-page)
- [Errors and warnings](#errors-and-warnings)
- [Language tracks and the rendering model](#language-tracks-and-the-rendering-model)
- [Building a reader](#building-a-reader): notes, tapping bubbles, spreads, progress, E-Ink
- [Learner view and furigana](#learner-view-and-furigana)
- [Text layout without a DOM](#text-layout-without-a-dom)
- [Write a chapter](#write-a-chapter)
- [API reference](#api-reference)

## Open a chapter and draw a page

```js
import { readOmc, loadFonts, renderPageToCanvas, tracksOf } from "@openmangachapter/omc";

const file = await readOmc(input.files[0]);   // File, Blob, ArrayBuffer or Uint8Array
await loadFonts(file);                          // embedded fonts, scoped to this file

tracksOf(file.manifest);                        // ["raw", "en", "pt-BR", ...]
const { result } = await renderPageToCanvas(file, 0, {
  canvas: document.querySelector("canvas"),
  track: "en",                                  // a language, "raw", or "learner"
  scale: 0.5,                                   // output pixels per image pixel
});
result.bubbles;                                 // outlines, notes and fitted text, in reading order
result.overflow;                                // ids of bubbles whose text did not fit even at 6 px
```

Page indices are 0-based everywhere in the API. For sharp output on high-density screens,
multiply `scale` by `devicePixelRatio` and set the canvas's display size with CSS.

In Node, or anywhere the bytes are already in memory, `readOmcSync(bytes)` does the same
without a promise.

## Errors and warnings

Before anything is decoded, `readOmc` applies every rule the spec says a reader must reject a
file for (§7.1, §8), and throws an `OmcError` when one fails. Its `code` is stable, so you can
show your own message:

| `code` | Meaning |
| --- | --- |
| `not-zip`, `corrupt` | The file is not a ZIP archive, or its structure is damaged. |
| `zip64` | The archive uses ZIP64. |
| `compressed`, `encrypted`, `data-descriptor`, `symlink` | An entry is not plain STORE. |
| `entry-name` | An entry name, or a page image path, is unsafe, invalid or a duplicate. |
| `mimetype` | The `mimetype` entry is missing or wrong. |
| `manifest` | `manifest.json` is missing, is not valid JSON, or lacks `series`, `chapter` or `pages`. |
| `version` | `specVersion` is not 1.x. |
| `limit` | A limit of §8.1 is exceeded: size, entries, pages, bubbles, image pixels or JSON depth. |
| `missing-image`, `image` | A page image is missing, or is not WebP, PNG or JPEG. |
| `invalid` | The writer found errors in the manifest or a missing file, or `file.read()` was given a path that isn't in the archive. |

```js
import { OmcError, readOmc } from "@openmangachapter/omc";

try {
  const file = await readOmc(blob);
  for (const w of file.warnings) console.warn(w);
} catch (e) {
  if (e instanceof OmcError) showError(e.code, e.message);
  else throw e;
}
```

Problems a reader should tolerate go into `file.warnings` instead, as sentences you can show
as they are. The chapter still opens. They include:

- a missing cover, font or patch;
- a font that does not match its declared format;
- an image whose aspect ratio differs from the manifest;
- an animated image;
- a feature in `requires` that this library does not know;
- every finding of `validateManifest`, written as, for example,
  `manifest/pages/0/bubbles/1/order: repeats the reading order 1`.

These are the warnings the desktop reader shows in its chapter info panel.

Entries are read in place: `file.read(path)` returns a view into the archive, not a copy.
`file.blob(path)` returns a typed Blob for `<img>`, `createImageBitmap` or `FontFace`.

## Language tracks and the rendering model

A chapter has these tracks:

- `raw`: the page images as they are;
- one track per language in `chapter.availableLanguages`;
- `learner`, when bubbles carry `sourceText`.

`renderPage` draws the page image first. Then, in reading order, it draws the mask (`fill`,
`patch` or `none`, with `feather`) and the lettering of every bubble that has text in the
selected track. A bubble without text in that track is left exactly as the image shows it.
Another language is never used in its place (§4).

`letteringFor(bubble, track)` returns the text a bubble shows in a track, or `null` when the
bubble is left alone. Use it to outline untranslated bubbles, as the reader does.

## Building a reader

Beyond drawing pages, the desktop reader is built from these pieces.

**Translator notes.** `result.bubbles[i].note` holds the bubble's note in the current track. It
is never set in `raw` or `learner`. The reader shows a small marker at the bubble's top corner
that opens the note:

```js
for (const b of result.bubbles.filter((b) => b.note)) {
  const bubble = page.bubbles.find((x) => x.id === b.id);
  addMarker(bubble.x + bubble.w, bubble.y, () => showNote(b.note));  // image-space position
}
```

**Tapping a bubble.** Map the pointer to image space and ask which bubble is on top there:

```js
import { bubbleAt, toImageSpace } from "@openmangachapter/omc";

canvas.addEventListener("click", (e) => {
  const r = canvas.getBoundingClientRect();
  const { x, y } = toImageSpace(e.clientX - r.left, e.clientY - r.top, r.width / page.width);
  const bubble = bubbleAt(page.bubbles, x, y);   // null when the tap missed every bubble
  if (bubble) showBubble(bubble.sourceText, bubble.translations, bubble.notes);
});
```

**Two-page spreads.** `spreadsOf(manifest)` groups pages for a two-page view:

- the first page stands alone, unless `chapter.spreadStart` is `"paired"`;
- pages stored as spreads stand alone;
- `left` and `right` follow the reading direction.

**Chapter info.** `creditsFor(manifest, track)` lists the credits that apply to a track.
`manifest.rights` holds the licences of the artwork and of each translation.

**Reading progress.** `chapterKey(manifest)` returns the key the desktop reader saves progress
under: series id, volume and number. A web reader can use it to store progress in the same form.

**E-Ink.** With `eink: true`, pages render the way they do in the reader's E-Ink mode:

- the page goes to grey, with a contrast curve that sends paper to white and ink to black;
- masks and lettering become black or white;
- feathering is skipped;
- patches turn grey.

`blackAndWhite: true` changes only the text colours. Pages flagged `grayscale` are already
8-bit grey.

**SFX legibility.** As in the desktop reader, sound effects without a `stroke` get a soft halo
in the opposite colour. Pass `sfxHalo: false` to draw them without it.

## Learner view and furigana

The `learner` track letters each bubble's `sourceText` back into its balloon, in the source
language (§4.1). `sourceText` is the transcription of the original lettering, and it keeps any
ruby the author wrote. `hasLearnerView(manifest)` tells you whether a chapter has a learner
view.

**Furigana levels.** `furiganaLevel` hides the readings a reader already knows, in any track:

- `0` shows every reading;
- `1` to `6` hide readings of kanji taught up to that school grade;
- `7` hides readings for every jōyō kanji.

A word keeps its reading while any of its kanji is above the level. Glosses, such as 本気 read
as マジ, always stay. `FURIGANA_LEVELS` has labels for a menu.

```js
await renderPageToCanvas(file, 0, { canvas, track: "learner", furiganaLevel: 3 });
rubyForLevel("{先輩|せんぱい}と{一|いち}", 1);   // "{先輩|せんぱい}と一"
```

`ruby: false` lays the text out with no readings at all (§5.6), like the reader's furigana
switch.

**Automatic readings.** The desktop reader can add readings to source text that has none,
using the kuromoji morphological analyser. This library does not bundle an analyser, because
kuromoji's dictionary is about 18 MB. Instead, you pass one in: any object whose
`tokenize(text)` returns kuromoji-style tokens (`surface_form`, `reading`) works.

```js
import kuromoji from "kuromoji";
import { addReadings, needsReadings, renderPageToCanvas } from "@openmangachapter/omc";

const tokenizer = await new Promise((ok, fail) =>
  kuromoji.builder({ dicPath: "/kuromoji-dict/" }).build((err, t) => (err ? fail(err) : ok(t))),
);
await renderPageToCanvas(file, 0, {
  canvas,
  track: "learner",
  transformText: (text) => (needsReadings(text) ? addReadings(text, tokenizer) : text),
});
```

Readings the author wrote are never replaced; only the rest of the text is analysed.

## Text layout without a DOM

`layoutBubbleText` implements the text layout profile (§5):

- the text box and font resolution;
- greedy line breaking, without hyphenation;
- the CJK line-start rule;
- vertical layout, with rotated and raised punctuation and tate-chu-yoko;
- shrink-to-fit in 7% steps, down to 6 px;
- ruby.

In a browser it measures text with a canvas. Anywhere else, pass a measurer:

```js
import { layoutBubbleText } from "@openmangachapter/omc";

const layout = layoutBubbleText(bubble, "Senpai... is it really here?", "en", {
  measurer: { measure: (text, cssFont) => myFont.advance(text, cssFont) },
});
layout.size;    // fitted em size
layout.pieces;  // glyph runs with positions, in image space
layout.fits;    // false if it overflowed even at 6 px
```

If you composite pages yourself, `drawTextLayout(ctx, bubble, layout, color)` draws a layout
onto any 2D context whose transform maps image space.

## Write a chapter

```js
import { writeOmc, validateManifest } from "@openmangachapter/omc";

validateManifest(manifest);          // [{ level: "error" | "warning", path, message }]
const { bytes, issues } = writeOmc(manifest, {
  "pages/001.webp": page1Bytes,
  "fonts/anime-ace.woff2": fontBytes,
});
```

The writer:

- puts `mimetype` first, with its data at byte 38;
- stores every entry uncompressed, with its CRC and sizes in the local header;
- uses no data descriptors and no ZIP64;
- fills `requires` from what the tracks use;
- writes files the manifest doesn't reference after the ones it does;
- always gives the same bytes for the same input.

It refuses manifests with errors or missing files. Pass `force: true` to write anyway, or
`autoRequires: false` to keep your own `requires`.

## API reference

Every export has TypeScript types and a doc comment. These tables give an overview.

### Files

| Export | Description |
| --- | --- |
| `readOmc(input)` | Opens a File, Blob, ArrayBuffer or Uint8Array. Returns a promise of an `OmcFile`; throws `OmcError`. |
| `readOmcSync(bytes)` | The same, for bytes already in memory. |
| `OmcFile` | Properties: `manifest` (normalised), `warnings`, `entries`, `images` (header sizes by path), `bytes`, `families` (set by `loadFonts`). Methods: `has(path)`, `read(path)`, `blob(path)`. |
| `writeOmc(manifest, files, options?)` | Packs a conforming archive. Returns `{ bytes, issues }`. Options: `autoRequires`, `force`. |
| `OmcError` | Has a `code` (see [Errors and warnings](#errors-and-warnings)) and a `message`. |

### Rendering (browsers and workers)

| Export | Description |
| --- | --- |
| `renderPage(ctx, file, pageIndex, options)` | Draws a page into a 2D context sized `width × scale` by `height × scale`. Returns `{ width, height, bubbles, overflow }`. |
| `renderPageToCanvas(file, pageIndex, options)` | Sizes the given canvas, or a new `OffscreenCanvas`, then renders. Returns `{ canvas, result }`. |
| `RenderOptions` | `track`, `scale`, `ruby`, `furiganaLevel`, `transformText`, `eink`, `blackAndWhite`, `sfxHalo`, `measurer`. |
| `RenderedBubble` | `id`, `order`, `path` (SVG path of the mask), `lettered`, `layout`, `note`, `draft`. |
| `loadFonts(file, fontSet?)` | Loads embedded fonts through `FontFace`, under names unique to the file. Returns a function that removes them. |
| `drawTextLayout(ctx, bubble, layout, color, options?)` | Draws one laid-out text. Options: `strokeColor`, `halo`. |
| `imageBitmap(file, path)` | Decodes an image from the file once and caches it. |
| `toImageSpace(x, y, scale)` | Converts output pixels back to image space. |
| `einkTone(luma)` | The E-Ink tone curve, for one value from 0 to 255. |

### Manifest

| Export | Description |
| --- | --- |
| `validateManifest(manifest)` | Checks the writer rules. Returns `Issue`s: `{ level, path, message }`. |
| `normalizeManifest(manifest)` | Fills defaults and applies the forward-compatibility rules of §7.2. `readOmc` already does this. |
| `requiredFeatures(manifest)` | The §7.3 feature names the language tracks use. |
| `referencedPaths(manifest)` | Every archive path the manifest references. |
| `tracksOf(manifest)` | `raw`, then every language track. Add `learner` when `hasLearnerView(manifest)` is true. |
| `letteringFor(bubble, track)` | The text a bubble shows in a track, or `null`. Never a substitute language. |
| `layoutLanguage(manifest, track)` | The language a track's text is laid out in (the source language for `learner`). |
| `sortedBubbles(page)` | A page's bubbles in reading order. |
| `spreadsOf(manifest)` | Two-page views: `{ pages, left, right }`. |
| `creditsFor(manifest, track)` | Chapter-wide credits, plus those for that track. |
| `chapterKey(manifest)` | A stable key for progress and bookmarks, the same as the desktop reader's. |

### Bubbles, fonts and colour

| Export | Description |
| --- | --- |
| `bubbleAt(bubbles, x, y)` | The bubble on top at a point in image space, or `null`. |
| `bubbleContains(bubble, x, y)` | Whether a point is inside a bubble's mask. |
| `maskPath(bubble, grow?)` | SVG path data of the mask, usable with `new Path2D()`. |
| `textBoxOf(bubble)` | The rectangle text is laid out in (§5.1). |
| `textColorOf(bubble, blackAndWhite?)` | `textColor`, or else black or white depending on the fill's luminance (§5.2). |
| `luminance(hex)` | WCAG 2 relative luminance. |
| `resolveFontId(bubble, lang, fonts)` | The embedded font a bubble uses in a language (§5.2), or `null`. |
| `fontCovers(font, lang)` | Whether a font declares a language (`pt` covers `pt-BR`). |
| `fallbackFonts(lang)` | A system font stack for a language. |
| `fontFamilyFor(bubble, lang, options)` | The CSS `font-family` a bubble uses. |
| `isCjk(lang)` | Whether a language is Chinese, Japanese or Korean. |

### Text layout

| Export | Description |
| --- | --- |
| `layoutBubbleText(bubble, text, lang, options?)` | The §5 layout. Returns `{ size, pieces, fits, vertical, box, letterSpacing }`. Options: `fonts`, `families`, `measurer`, `ruby`. |
| `TextMeasurer` | The measurer interface: `{ measure(text, cssFont): number }`. |
| `canvasMeasurer(ctx?)` | A measurer backed by a 2D context. |
| `isVertical(bubble, lang)` | Whether a bubble is laid out in columns (§5.4). |
| `roleStyle(role, lang)` | Weight, style, case and spacing for a role (§5.2). |
| `MIN_FONT_SIZE`, `RUBY_SCALE`, `LINE_START_FORBIDDEN` | Layout constants. |

### Rich text (§2.1)

| Export | Description |
| --- | --- |
| `parseRich(text)`, `serializeRich(runs)` | Convert markup to `TextRun`s (`text`, `bold`, `italic`, `ruby`) and back. |
| `plainText(text)` | The text without markup or readings. |
| `textChars(text)` | Characters as the spec counts them, each with its combining marks. |
| `hasRuby`, `hasMarkup`, `hasText` | Quick tests on a text. |

### Furigana

| Export | Description |
| --- | --- |
| `rubyForLevel(text, level)` | Drops the readings a reader at that level already knows. |
| `FURIGANA_LEVELS` | `{ value, label }` for levels 0 to 7. |
| `kanjiGrade(char)` | School grade 1 to 6, 8 for other jōyō kanji, or `undefined`. |
| `addReadings(text, tokenizer)` | Adds readings using a kuromoji-compatible tokenizer. |
| `needsReadings(text)` | Whether the text has kanji without readings. |
| `alignReading(word, reading)` | Splits a reading over the kanji parts of a word. |
| `isKanji(char)`, `toHiragana(text)` | Helpers. |

### Low level

| Export | Description |
| --- | --- |
| `readZipEntries(bytes)` | The archive's entries, checked against §8.2. |
| `writeZip(entries)` | A deterministic, STORE-only ZIP with `mimetype` first. |
| `isValidEntryName(name)` | Checks the entry-name rules of §1. |
| `crc32(bytes)` | CRC-32 checksum. |
| `imageInfo(bytes)`, `sniffImage(bytes)` | An image's type, size and animation flag, from its header alone. |
| `fontMagicMatches(format, bytes)`, `FONT_MIME` | Font signature check, and media types by font format. |

### Constants and types

Constants: `OMC_SPEC_VERSION`, `OMC_MIMETYPE`, `OMC_EXTENSION`, `OMC_LIMITS`, `OMC_FEATURES`,
`BUBBLE_ROLES`, `CREDIT_ROLES`, `RAW_TRACK` (`"raw"`) and `LEARNER_VIEW` (`"learner"`).

Manifest types: `OmcManifest`, `OmcSeries`, `OmcChapter`, `OmcPage`, `OmcBubble`, `OmcFont`,
`OmcCredit`, `OmcRights` and the rest.

## Develop

```sh
npm install
npm run build       # tsc → dist/
npm test            # build, then node --test
npm run typecheck
```

## Licence

MIT, see [LICENSE](LICENSE).

The kanji grade table behind `furiganaLevel` and `kanjiGrade` is derived from
[KANJIDIC2](https://www.edrdg.org/wiki/index.php/KANJIDIC_Project), the property of the
[Electronic Dictionary Research and Development Group](https://www.edrdg.org/), and is used in
conformance with the Group's [licence](https://www.edrdg.org/edrdg/licence.html)
([CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/)). See [NOTICE](NOTICE).
