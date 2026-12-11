/** Reading and writing whole `.omc` files. */
import { OMC_LIMITS, OMC_MIMETYPE, OMC_SPEC_VERSION } from "./constants.js";
import { OmcError } from "./errors.js";
import { normalizeManifest, referencedPaths, requiredFeatures, validateManifest, type Issue } from "./manifest.js";
import { FONT_MIME, fontMagicMatches, imageInfo, type ImageInfo } from "./sniff.js";
import type { OmcManifest } from "./types.js";
import { isValidEntryName, readZipEntries, writeZip, type ZipEntry } from "./zip.js";

/** What {@link readOmc} accepts: a File or Blob, or bytes already in memory. */
export type OmcInput = ArrayBuffer | Uint8Array | Blob;

/** An opened chapter. Entries are read in place: nothing is extracted or decompressed. */
export class OmcFile {
  /** The normalised manifest (spec §7.2 fallbacks applied, missing optional assets removed). */
  readonly manifest: OmcManifest;
  /** Things a reader should tolerate and may report (spec §7.1). */
  readonly warnings: string[];
  /** Archive entries in central-directory order, with their data offsets. */
  readonly entries: readonly ZipEntry[];
  /** Header info of every page, cover and patch image, by path. */
  readonly images: ReadonlyMap<string, ImageInfo>;
  /** The raw archive. */
  readonly bytes: Uint8Array;
  /** Set by `loadFonts`: CSS family name per font id. */
  families: Record<string, string> = {};
  private readonly byName: Map<string, ZipEntry>;

  /** @internal Use {@link readOmc}. */
  constructor(bytes: Uint8Array, manifest: OmcManifest, entries: ZipEntry[], images: Map<string, ImageInfo>, warnings: string[]) {
    this.bytes = bytes;
    this.manifest = manifest;
    this.entries = entries;
    this.images = images;
    this.warnings = warnings;
    this.byName = new Map(entries.map((e) => [e.name, e]));
  }

  has(path: string): boolean {
    return this.byName.has(path);
  }

  /** The bytes of an entry, as a view into the archive (no copy). */
  read(path: string): Uint8Array {
    const e = this.byName.get(path);
    if (!e) throw new OmcError("invalid", `No entry "${path}" in the archive.`);
    return this.bytes.subarray(e.offset, e.offset + e.size);
  }

  /** An entry as a Blob with its content type, for `<img>`, `createImageBitmap` or `FontFace`. */
  blob(path: string): Blob {
    const font = this.manifest.fonts.find((f) => f.filePath === path);
    const type = this.images.get(path)?.type ?? (font ? FONT_MIME[font.format] : "application/octet-stream");
    return new Blob([this.read(path) as BlobPart], { type });
  }
}

function jsonDepth(text: string): number {
  let depth = 0;
  let max = 0;
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (inString) {
      if (c === 0x5c) i++;
      else if (c === 0x22) inString = false;
    } else if (c === 0x22) inString = true;
    else if (c === 0x7b || c === 0x5b) max = Math.max(max, ++depth);
    else if (c === 0x7d || c === 0x5d) depth--;
  }
  return max;
}

/** Duplicate keys in one JSON object are not allowed (spec §2). Returns the first one found. */
function duplicateKey(text: string): string | null {
  const stack: Set<string>[] = [];
  const re = /"((?:[^"\\]|\\.)*)"\s*(:)?|[{}[\]]/g;
  const kinds: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const t = m[0];
    if (t === "{") {
      stack.push(new Set());
      kinds.push("{");
    } else if (t === "[") kinds.push("[");
    else if (t === "}") {
      stack.pop();
      kinds.pop();
    } else if (t === "]") kinds.pop();
    else if (m[2] && kinds[kinds.length - 1] === "{") {
      const set = stack[stack.length - 1];
      const key = JSON.parse(`"${m[1]}"`) as string;
      if (set.has(key)) return key;
      set.add(key);
    }
  }
  return null;
}

/**
 * Opens an `.omc` file and applies every check of spec §7.1 and §8 before anything is decoded.
 * Throws {@link OmcError} for files a reader must reject; everything recoverable becomes a
 * warning. Accepts an ArrayBuffer, a Uint8Array or a Blob/File.
 */
export async function readOmc(input: OmcInput): Promise<OmcFile> {
  if (typeof Blob !== "undefined" && input instanceof Blob) {
    if (input.size > OMC_LIMITS.archiveBytes) throw new OmcError("limit", "The file is larger than the 2 GiB limit.");
    return readOmcSync(new Uint8Array(await input.arrayBuffer()));
  }
  return readOmcSync(input as ArrayBuffer | Uint8Array);
}

/** Synchronous {@link readOmc} for bytes already in memory. */
export function readOmcSync(input: ArrayBuffer | Uint8Array): OmcFile {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const entries = readZipEntries(bytes);
  const warnings: string[] = [];
  const byName = new Map(entries.map((e) => [e.name, e]));
  const data = (e: ZipEntry) => bytes.subarray(e.offset, e.offset + e.size);

  const mimeEntry = byName.get("mimetype");
  if (!mimeEntry) throw new OmcError("mimetype", "Not an .omc file: the mimetype entry is missing.");
  const mime = new TextDecoder().decode(data(mimeEntry));
  if (mime !== OMC_MIMETYPE) throw new OmcError("mimetype", `Not an .omc file: unexpected mimetype "${mime}".`);
  if (entries[0] !== mimeEntry || mimeEntry.offset !== 38) warnings.push("The mimetype entry is not first or has an extra field.");

  const manifestEntry = byName.get("manifest.json");
  if (!manifestEntry) throw new OmcError("manifest", "manifest.json is missing.");
  if (manifestEntry.size > OMC_LIMITS.manifestBytes) throw new OmcError("limit", "manifest.json is larger than 16 MiB.");
  const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(data(manifestEntry));
  if (text.charCodeAt(0) === 0xfeff) warnings.push("manifest.json starts with a byte-order mark.");
  if (jsonDepth(text) > OMC_LIMITS.jsonDepth) throw new OmcError("limit", `manifest.json nests deeper than ${OMC_LIMITS.jsonDepth} levels.`);
  let raw: OmcManifest;
  try {
    raw = JSON.parse(text.replace(/^﻿/, "")) as OmcManifest;
  } catch {
    throw new OmcError("manifest", "manifest.json is not valid JSON.");
  }
  const dup = duplicateKey(text);
  if (dup) warnings.push(`manifest.json repeats the key "${dup}" in one object.`);
  if (!raw || typeof raw !== "object" || !raw.series || !raw.chapter || !Array.isArray(raw.pages)) throw new OmcError("manifest", "manifest.json is incomplete.");
  const major = Number(String(raw.specVersion ?? "").split(".")[0]);
  if (major !== 1) throw new OmcError("version", `Format version ${raw.specVersion ?? "(none)"} is not supported; this library reads 1.x.`);
  if (raw.pages.length > OMC_LIMITS.pages) throw new OmcError("limit", `${raw.pages.length} pages; the limit is ${OMC_LIMITS.pages}.`);
  raw.pages.forEach((p, i) => {
    if ((p.bubbles?.length ?? 0) > OMC_LIMITS.bubblesPerPage) throw new OmcError("limit", `Page ${i + 1} has more than ${OMC_LIMITS.bubblesPerPage} bubbles.`);
  });
  const manifest = normalizeManifest(raw);

  const present = (p: string | null | undefined): p is string => !!p && isValidEntryName(p) && byName.has(p);

  const images = new Map<string, ImageInfo>();
  const checkImage = (path: string, what: string) => {
    const info = imageInfo(data(byName.get(path)!));
    if (!info) throw new OmcError("image", `${what} ${path} is not a WebP, PNG or JPEG image.`);
    if (info.width > OMC_LIMITS.imageSide || info.height > OMC_LIMITS.imageSide || info.width * info.height > OMC_LIMITS.imagePixels) {
      throw new OmcError("limit", `${what} ${path} is ${info.width}×${info.height} px, over the image limit.`);
    }
    if (info.animated) warnings.push(`${path} is animated; only its first frame is shown.`);
    images.set(path, info);
    return info;
  };

  manifest.pages.forEach((p, i) => {
    if (!isValidEntryName(p.imagePath)) throw new OmcError("entry-name", `Page ${i + 1} has an invalid image path "${p.imagePath}".`);
    if (!byName.has(p.imagePath)) throw new OmcError("missing-image", `Page ${i + 1}: ${p.imagePath} is missing from the archive.`);
    const info = images.get(p.imagePath) ?? checkImage(p.imagePath, `Page ${i + 1}`);
    if (p.width > 0 && p.height > 0 && Math.abs(p.width / p.height - info.width / info.height) / (p.width / p.height) > 0.01) {
      warnings.push(`Page ${i + 1}: the image is ${info.width}×${info.height} but the manifest says ${p.width}×${p.height}; the aspect ratios differ.`);
    }
  });
  for (const [slot, label] of [[manifest.series, "Series cover"], [manifest.chapter, "Chapter cover"]] as const) {
    if (!slot.coverPath) continue;
    if (!present(slot.coverPath)) {
      warnings.push(`${label} ${slot.coverPath} is missing.`);
      slot.coverPath = null;
    } else checkImage(slot.coverPath, label);
  }
  for (const page of manifest.pages) {
    for (const b of page.bubbles) {
      if (!b.patchPath) continue;
      if (!present(b.patchPath)) {
        warnings.push(`Patch ${b.patchPath} is missing; that mask falls back to a fill.`);
        delete b.patchPath;
        if (b.maskMode === "patch") b.maskMode = "fill";
      } else checkImage(b.patchPath, "Patch");
    }
  }
  manifest.fonts = manifest.fonts.filter((f) => {
    if (!present(f.filePath)) {
      warnings.push(`Font "${f.id}" (${f.filePath}) is missing; a system font is used.`);
      return false;
    }
    const e = byName.get(f.filePath)!;
    if (e.size > OMC_LIMITS.fontBytes) {
      warnings.push(`Font "${f.id}" is larger than 32 MiB; dropped.`);
      return false;
    }
    if (!fontMagicMatches(f.format, data(e))) {
      warnings.push(`Font "${f.id}" does not match its declared format; dropped.`);
      return false;
    }
    return true;
  });
  // Problems a writer must not make but a reader tolerates (spec §7.1): reported, never fatal.
  for (const issue of validateManifest(manifest)) warnings.push(`manifest${issue.path}: ${issue.message}`);
  return new OmcFile(bytes, manifest, entries, images, warnings);
}

/** Options of {@link writeOmc}. */
export interface WriteOptions {
  /** Fill `requires` from what the tracks use (default true). */
  autoRequires?: boolean;
  /** Write even when validation reports errors (default false). */
  force?: boolean;
}

/** What {@link writeOmc} returns. */
export interface WriteResult {
  bytes: Uint8Array;
  /** Validation warnings (and errors, when `force` was set). */
  issues: Issue[];
}

/**
 * Packs a chapter into a conforming `.omc` archive: `mimetype` first, every entry STORE, then
 * `manifest.json`, then the files in the order the manifest references them. Throws
 * {@link OmcError} with code `invalid` when the manifest has errors or a referenced file is missing.
 */
export function writeOmc(manifest: OmcManifest, files: Record<string, Uint8Array | ArrayBuffer>, options: WriteOptions = {}): WriteResult {
  const m: OmcManifest = structuredClone(manifest);
  m.specVersion ||= OMC_SPEC_VERSION;
  if (options.autoRequires !== false) {
    const used = requiredFeatures(m);
    if (used.length) m.requires = used;
    else delete m.requires;
  }
  const issues = validateManifest(m);
  const bin = (v: Uint8Array | ArrayBuffer) => (v instanceof Uint8Array ? v : new Uint8Array(v));
  const order = referencedPaths(m);
  for (const p of order) {
    if (!files[p]) issues.push({ level: "error", path: p, message: "is referenced by the manifest but was not given" });
  }
  for (const page of m.pages) {
    const f = files[page.imagePath];
    if (!f) continue;
    const info = imageInfo(bin(f));
    if (!info) issues.push({ level: "error", path: page.imagePath, message: "is not a WebP, PNG or JPEG image" });
    else if (info.animated) issues.push({ level: "error", path: page.imagePath, message: "is animated" });
    else if (info.width > OMC_LIMITS.imageSide || info.height > OMC_LIMITS.imageSide || info.width * info.height > OMC_LIMITS.imagePixels) {
      issues.push({ level: "error", path: page.imagePath, message: "is over the image size limit" });
    }
  }
  for (const font of m.fonts) {
    const f = files[font.filePath];
    if (f && !fontMagicMatches(font.format, bin(f))) issues.push({ level: "error", path: font.filePath, message: `does not look like a ${font.format} font` });
  }
  const errors = issues.filter((i) => i.level === "error");
  if (errors.length && !options.force) {
    throw new OmcError("invalid", `The chapter is not valid:\n${errors.map((e) => `${e.path} ${e.message}`).join("\n")}`);
  }
  const json = new TextEncoder().encode(JSON.stringify(m, null, 2));
  if (json.byteLength > OMC_LIMITS.manifestBytes) throw new OmcError("limit", "manifest.json would be larger than 16 MiB.");
  const extra = Object.keys(files).filter((p) => !order.includes(p) && p !== "manifest.json" && p !== "mimetype");
  const entries = [
    { name: "manifest.json", data: json },
    ...[...order, ...extra].filter((p) => files[p]).map((p) => ({ name: p, data: bin(files[p]) })),
  ];
  return { bytes: writeZip(entries), issues };
}
