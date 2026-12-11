/**
 * Open Manga Chapter (.omc) for JavaScript: read, validate, write, lay out and render
 * chapters that follow specification 1.0.0. No dependencies, no framework.
 *
 * Reading, validating, writing and layout (with your own measurer) run anywhere, Node included.
 * Rendering and font loading need a browser or worker (canvas, `createImageBitmap`, `FontFace`).
 */
export * from "./types.js";
export * from "./constants.js";
export { OmcError, type OmcErrorCode } from "./errors.js";
export { OmcFile, readOmc, readOmcSync, writeOmc, type OmcInput, type WriteOptions, type WriteResult } from "./file.js";
export {
  normalizeManifest,
  validateManifest,
  requiredFeatures,
  referencedPaths,
  tracksOf,
  hasLearnerView,
  letteringFor,
  layoutLanguage,
  sortedBubbles,
  creditsFor,
  spreadsOf,
  chapterKey,
  isCjk,
  fontCovers,
  resolveFontId,
  fallbackFonts,
  luminance,
  textColorOf,
  textBoxOf,
  maskPath,
  bubbleContains,
  bubbleAt,
  type Issue,
  type Spread,
} from "./manifest.js";
export { parseRich, serializeRich, plainText, textChars, hasRuby, hasMarkup, hasText, type TextRun } from "./rich.js";
export {
  layoutBubbleText,
  isVertical,
  roleStyle,
  fontFamilyFor,
  canvasMeasurer,
  LINE_START_FORBIDDEN,
  MIN_FONT_SIZE,
  RUBY_SCALE,
  type LayoutOptions,
  type Piece,
  type TextLayout,
  type TextMeasurer,
} from "./layout.js";
export {
  renderPage,
  renderPageToCanvas,
  drawTextLayout,
  einkTone,
  loadFonts,
  imageBitmap,
  toImageSpace,
  type RenderOptions,
  type RenderResult,
  type RenderedBubble,
  type DrawTextOptions,
} from "./render.js";
export {
  addReadings,
  alignReading,
  needsReadings,
  rubyForLevel,
  kanjiGrade,
  isKanji,
  toHiragana,
  FURIGANA_LEVELS,
  type ReadingToken,
  type ReadingTokenizer,
} from "./furigana.js";
export { imageInfo, sniffImage, fontMagicMatches, type ImageInfo, type ImageType } from "./sniff.js";
export { isValidEntryName, crc32, readZipEntries, writeZip, type ZipEntry } from "./zip.js";
