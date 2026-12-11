/**
 * The `.omc` manifest model, specification 1.0.0 (spec §2).
 *
 * All geometry is in the page's image space (spec §3): origin at the top-left of the stored
 * image, x to the right, y downwards, one unit per pixel of `width` × `height`.
 */

/** BCP 47 language tag, such as `ja`, `en`, `pt-BR` or `zh-Hans` (spec §2.3). */
export type LanguageCode = string;

/** Page order and panel flow: right to left (manga) or left to right. */
export type ReadingDirection = "rtl" | "ltr";
/** Whether the first page stands alone in a two-page view (spec §2.4). */
export type SpreadStart = "alone" | "paired";
/** What a bubble is; it picks the default font style (spec §5.2). */
export type BubbleRole = "dialogue" | "thought" | "narration" | "shout" | "sfx";
/** The bubbles a font is meant for; `general` means any role. */
export type FontRole = BubbleRole | "general";
/** Mask shape (spec §2). */
export type BubbleShape = "ellipse" | "rect" | "polygon";
/** How the mask is painted before lettering: a fill colour, a patch image, or not at all (spec §4). */
export type MaskMode = "fill" | "patch" | "none";
/** Horizontal alignment of lines in the text box. */
export type TextAlign = "left" | "center" | "right";
/** Horizontal or vertical text; `auto` decides by language and shape (spec §5.4). */
export type WritingMode = "auto" | "horizontal" | "vertical";
/** Editorial state of one bubble in one track; readers may mark drafts. */
export type ReviewState = "draft" | "translated" | "proofread";
/** Embedded font formats (spec §1). */
export type FontFormat = "ttf" | "otf" | "woff2";

/** Names for {@link OmcManifest.requires} (spec §7.3). */
export type OmcFeature =
  | "polygon"
  | "patch"
  | "rotation"
  | "stroke"
  | "fontIds"
  | "textColor"
  | "writingMode"
  | "richText"
  | "textBox"
  | "ruby";

/** Who did what (spec §6). Unknown roles read as `other`. */
export type CreditRole =
  | "author"
  | "artist"
  | "translator"
  | "proofreader"
  | "editor"
  | "letterer"
  | "typesetter"
  | "cleaner"
  | "redrawer"
  | "qualityChecker"
  | "publisher"
  | "other";

/** The series a chapter belongs to (spec §2). */
export interface OmcSeries {
  /** Stable, URL-safe id shared by every chapter of the series. */
  id: string;
  title: string;
  originalTitle: string;
  author: string;
  artist: string;
  publisher: string;
  genres: string[];
  synopsis: string;
  readingDirection: ReadingDirection;
  coverPath: string | null;
}

/** The chapter itself and its language tracks (spec §2). */
export interface OmcChapter {
  /** Fractional numbers (10.5) are allowed. */
  number: number;
  volume: number | null;
  title: string;
  /** ISO-8601 date or "". */
  releaseDate: string;
  coverPath: string | null;
  /** Must appear in `availableLanguages`. */
  defaultLanguage: LanguageCode;
  /** The typeset language tracks. */
  availableLanguages: LanguageCode[];
  /** Language of the original lettering (spec §2.2). */
  sourceLanguage?: LanguageCode | null;
  /** Whether the first page stands alone in a two-page view (spec §2.4). Default `alone`. */
  spreadStart?: SpreadStart;
}

/** An embedded font (spec §2, §5.2). */
export interface OmcFont {
  id: string;
  name: string;
  role: FontRole;
  /** Empty means any language; `pt` covers `pt-BR` (spec §5.2). */
  langCodes: LanguageCode[];
  filePath: string;
  format: FontFormat;
}

/** An outline drawn behind the glyphs; `width` is in image pixels. */
export interface TextStroke {
  color: string;
  width: number;
}

/** An axis-aligned rectangle in image space. */
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A balloon, caption or sound effect: its mask, its lettering per track, and its notes (spec §2). */
export interface OmcBubble {
  id: string;
  /** 1-based reading order within the page. */
  order: number;
  role: BubbleRole;
  shape: BubbleShape;
  /** Mask box in image space. For polygons, the bounding box of `points`. */
  x: number;
  y: number;
  w: number;
  h: number;
  /** `#RRGGBB` or `#RRGGBBAA`. */
  fillColor: string;
  fontId: string | null;
  /** Em size in image pixels: the largest size layout may use (spec §5.5). */
  fontSize: number;
  align: TextAlign;
  /** Typeset text per language track. */
  translations: Record<LanguageCode, string>;
  /** Translator notes per language track. */
  notes: Record<LanguageCode, string>;
  /** Transcription of the original lettering; never drawn in a track (spec §2.2). */
  sourceText?: string;
  feather?: number;
  /** Polygon outline, absolute image-space points (at least three). */
  points?: [number, number][];
  maskMode?: MaskMode;
  patchPath?: string;
  /** Degrees, clockwise, about the centre of the text box. */
  rotation?: number;
  stroke?: TextStroke;
  fontIds?: Record<LanguageCode, string>;
  /** Absent means `translated`. */
  review?: Record<LanguageCode, ReviewState>;
  writingMode?: WritingMode;
  /** `#RRGGBB`; absent means black or white by contrast with `fillColor`. */
  textColor?: string;
  /** Explicit text area in image space (spec §5.1). */
  textBox?: Rect;
}

/** One page image and its bubbles (spec §2, §3). */
export interface OmcPage {
  /** 1-based position in `pages`. Readers order by the array, not by this. */
  index: number;
  imagePath: string;
  width: number;
  height: number;
  isSpread: boolean;
  grayscale: boolean;
  bubbles: OmcBubble[];
}

/** A named lettering preset for editors. Readers ignore it. */
export interface OmcStyle {
  id: string;
  name: string;
  role: BubbleRole;
  fontId: string | null;
  fontSize: number;
  align: TextAlign;
  fillColor: string;
  maskMode?: MaskMode;
  feather?: number;
  stroke?: TextStroke;
}

/** One credit line (spec §6). */
export interface OmcCredit {
  role: CreditRole;
  name: string;
  /** The track the work applies to; null or absent means the whole chapter. */
  language?: LanguageCode | null;
}

/** Who holds the rights to something, and under which licence (spec §6). */
export interface OmcRightsEntry {
  holder: string;
  /** SPDX expression or short free text; null means none stated. */
  license: string | null;
}

/** Rights to the artwork and to each translation (spec §6). */
export interface OmcRights {
  artwork?: OmcRightsEntry;
  translations?: Record<LanguageCode, OmcRightsEntry>;
}

/** The whole `manifest.json` (spec §2). */
export interface OmcManifest {
  specVersion: string;
  series: OmcSeries;
  chapter: OmcChapter;
  fonts: OmcFont[];
  pages: OmcPage[];
  styles?: OmcStyle[];
  requires?: OmcFeature[];
  credits?: OmcCredit[];
  rights?: OmcRights;
}
