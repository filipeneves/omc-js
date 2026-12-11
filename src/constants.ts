import type { BubbleRole, CreditRole, OmcFeature } from "./types.js";

/** The specification version this library implements and writes into new manifests. */
export const OMC_SPEC_VERSION = "1.0.0";
/** Contents of the `mimetype` entry, and the media type of `.omc` files. */
export const OMC_MIMETYPE = "application/vnd.open-manga-chapter+zip";
/** File extension, without the dot. */
export const OMC_EXTENSION = "omc";

/** Resource limits (spec §8.1). Readers accept everything within them; writers stay within them. */
export const OMC_LIMITS = {
  archiveBytes: 2 * 1024 * 1024 * 1024,
  entries: 10_000,
  entryBytes: 256 * 1024 * 1024,
  manifestBytes: 16 * 1024 * 1024,
  pages: 2_000,
  bubblesPerPage: 1_000,
  imageSide: 16_384,
  imagePixels: 100_000_000,
  fontBytes: 32 * 1024 * 1024,
  nameBytes: 255,
  jsonDepth: 64,
} as const;

/** Feature names defined for `requires` (spec §7.3). */
export const OMC_FEATURES: readonly OmcFeature[] = [
  "polygon",
  "patch",
  "rotation",
  "stroke",
  "fontIds",
  "textColor",
  "writingMode",
  "richText",
  "textBox",
  "ruby",
];

/** Bubble roles (spec §2). */
export const BUBBLE_ROLES: readonly BubbleRole[] = ["dialogue", "thought", "narration", "shout", "sfx"];

/** Credit roles (spec §6). */
export const CREDIT_ROLES: readonly CreditRole[] = [
  "author",
  "artist",
  "translator",
  "proofreader",
  "editor",
  "letterer",
  "typesetter",
  "cleaner",
  "redrawer",
  "qualityChecker",
  "publisher",
  "other",
];

/** The pseudo-track that shows the page images alone (spec §4). */
export const RAW_TRACK = "raw";
/** The learner view (spec §4.1). It is not a language track. */
export const LEARNER_VIEW = "learner";
