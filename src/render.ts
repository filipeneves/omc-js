/** Drawing pages to a 2D canvas, following the rendering model (spec §4). Browser and worker only. */
import { LEARNER_VIEW, RAW_TRACK } from "./constants.js";
import type { OmcFile } from "./file.js";
import { layoutBubbleText, type TextLayout, type TextMeasurer } from "./layout.js";
import { rubyForLevel } from "./furigana.js";
import { layoutLanguage, letteringFor, luminance, maskPath, sortedBubbles, textColorOf } from "./manifest.js";
import type { OmcBubble } from "./types.js";

type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** Options of {@link renderPage} and {@link renderPageToCanvas}. */
export interface RenderOptions {
  /** A language from `availableLanguages`, `"raw"`, or `"learner"` for the learner view. */
  track: string;
  /** Output pixels per image-space pixel (default 1). */
  scale?: number;
  /** Lay out ruby readings (default true). */
  ruby?: boolean;
  /** Black-and-white text colours (spec §5.2), without the rest of {@link RenderOptions.eink}. */
  blackAndWhite?: boolean;
  /**
   * E-Ink mode, as in the desktop reader: the page goes to grey with a contrast curve that sends
   * paper to white and ink to black, masks and text become black or white, feathering and the
   * SFX halo are left out, and patches are drawn in grey.
   */
  eink?: boolean;
  /**
   * Hides the ruby readings a reader at this level doesn't need ({@link rubyForLevel}); 0 or
   * absent shows them all. Applies to every track, the learner view included.
   */
  furiganaLevel?: number;
  /**
   * Replaces the lettering of a bubble before layout, for example with readings from
   * {@link addReadings} in the learner view. Return the text unchanged to keep it.
   * Runs before `furiganaLevel`.
   */
  transformText?: (text: string, bubble: OmcBubble, track: string) => string;
  /**
   * A soft halo in the opposite colour behind SFX lettering that has no stroke, so it stays
   * legible over art (default true; never in E-Ink mode). Not part of the spec: a reader choice.
   */
  sfxHalo?: boolean;
  /** Text measurer; defaults to the target context itself. */
  measurer?: TextMeasurer;
}

/** One bubble of a rendered page, in reading order, for hit-testing, notes and overlays. */
export interface RenderedBubble {
  id: string;
  order: number;
  /** Mask outline as SVG path data, in image space. */
  path: string;
  /** Whether the bubble was masked and lettered in this track. */
  lettered: boolean;
  /** The text box and fitted size, when lettered. */
  layout?: TextLayout;
  /** The translator note for this track, if any (never in the learner view). */
  note?: string;
  /** The text is marked draft in this track. */
  draft: boolean;
}

/** What {@link renderPage} returns. */
export interface RenderResult {
  width: number;
  height: number;
  bubbles: RenderedBubble[];
  /** Lettered bubbles whose text overflowed even at 6 px. */
  overflow: string[];
}

const bitmaps = new WeakMap<OmcFile, Map<string, Promise<ImageBitmap>>>();

/** Decodes an image of the file once and caches it (headers were checked when the file was opened). */
export function imageBitmap(file: OmcFile, path: string): Promise<ImageBitmap> {
  let cache = bitmaps.get(file);
  if (!cache) bitmaps.set(file, (cache = new Map()));
  let p = cache.get(path);
  if (!p) {
    p = createImageBitmap(file.blob(path));
    cache.set(path, p);
  }
  return p;
}

let fileSeq = 0;

/**
 * Loads the chapter's embedded fonts through `FontFace`, which runs them through the browser's
 * font sanitiser (spec §8.4). Families get names unique to this file, so they never leak into
 * other documents. Sets `file.families`; returns a function that removes the fonts again.
 */
export async function loadFonts(file: OmcFile, target: FontFaceSet | undefined = globalThis.document?.fonts): Promise<() => void> {
  if (!target || typeof FontFace === "undefined") return () => {};
  const seq = ++fileSeq;
  const faces: FontFace[] = [];
  await Promise.all(
    file.manifest.fonts.map(async (f) => {
      const family = `omc${seq}-${f.id.replace(/[^A-Za-z0-9_-]/g, "_")}`;
      try {
        const data = file.read(f.filePath);
        const face = await new FontFace(family, data.slice().buffer).load();
        target.add(face);
        faces.push(face);
        file.families[f.id] = family;
      } catch {
        file.warnings.push(`Font "${f.id}" could not be loaded; a system font is used.`);
      }
    }),
  );
  return () => {
    for (const face of faces) target.delete(face);
    for (const f of file.manifest.fonts) delete file.families[f.id];
  };
}

/** Options of {@link drawTextLayout}. */
export interface DrawTextOptions {
  /** Outline colour; defaults to `bubble.stroke.color`. */
  strokeColor?: string;
  /** Soft glow in this colour behind the glyphs (used for SFX without a stroke). */
  halo?: string;
}

/** Black behind white text, white behind anything else (outlines in E-Ink mode, SFX halos). */
const inverseOf = (color: string) => (color.toUpperCase() === "#FFFFFF" ? "#000000" : "#FFFFFF");

/** The desktop reader's E-Ink tone curve for one luma value (0–255). */
export function einkTone(y: number): number {
  return y > 235 ? 255 : y < 24 ? 0 : Math.max(0, Math.min(255, (y - 128) * 1.18 + 128));
}

/**
 * Draws laid-out text, rotated about the text box centre, with its outline behind the glyphs.
 * The context's transform must map image space (as {@link renderPage} sets it up).
 */
export function drawTextLayout(ctx: Ctx, b: OmcBubble, layout: TextLayout, color: string, options: DrawTextOptions = {}): void {
  ctx.save();
  if (options.halo) {
    // shadowBlur ignores the transform, so convert the halo size to output pixels.
    const t = ctx.getTransform();
    ctx.shadowColor = options.halo;
    ctx.shadowBlur = Math.max(1, layout.size * 0.04) * 2 * Math.hypot(t.a, t.b);
  }
  const { box } = layout;
  if (b.rotation) {
    const cx = box.x + box.w / 2;
    const cy = box.y + box.h / 2;
    ctx.translate(cx, cy);
    ctx.rotate((b.rotation * Math.PI) / 180);
    ctx.translate(-cx, -cy);
  }
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  ctx.lineJoin = "round";
  ctx.miterLimit = 2;
  if ("letterSpacing" in ctx) (ctx as { letterSpacing: string }).letterSpacing = `${layout.letterSpacing}px`;
  for (const p of layout.pieces) {
    ctx.font = p.font;
    ctx.save();
    if (p.sideways) {
      ctx.translate(p.x, p.y);
      ctx.rotate(Math.PI / 2);
      ctx.translate(-p.x, -p.y);
    }
    if (b.stroke && b.stroke.width > 0) {
      ctx.strokeStyle = options.strokeColor ?? b.stroke.color;
      ctx.lineWidth = b.stroke.width * 2;
      ctx.strokeText(p.text, p.x, p.y, p.maxWidth);
    }
    ctx.fillStyle = color;
    ctx.fillText(p.text, p.x, p.y, p.maxWidth);
    ctx.restore();
  }
  ctx.restore();
}

const ctxMeasurer = (ctx: Ctx): TextMeasurer => ({
  measure(text, font) {
    ctx.font = font;
    return ctx.measureText(text).width;
  },
});

/**
 * Renders one page (0-based `pageIndex`) into a context whose canvas is
 * `page.width × scale` by `page.height × scale`: the page image, then masks and lettering for
 * every bubble that has text in the track, in reading order. Bubbles without text in the track
 * are left exactly as the image shows them.
 */
export async function renderPage(ctx: Ctx, file: OmcFile, pageIndex: number, options: RenderOptions): Promise<RenderResult> {
  const m = file.manifest;
  const page = m.pages[pageIndex];
  if (!page) throw new RangeError(`No page ${pageIndex}.`);
  const scale = options.scale ?? 1;
  const track = options.track;
  const lang = layoutLanguage(m, track);
  const [img, patches] = await Promise.all([
    imageBitmap(file, page.imagePath),
    Promise.all(
      page.bubbles.map((b) =>
        b.maskMode === "patch" && b.patchPath && letteringFor(b, track) !== null ? imageBitmap(file, b.patchPath).catch(() => null) : Promise.resolve(null),
      ),
    ),
  ]);
  const patchOf = new Map(page.bubbles.map((b, i) => [b.id, patches[i]]));

  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = "#FFFFFF";
  ctx.fillRect(0, 0, page.width * scale, page.height * scale);
  ctx.imageSmoothingQuality = "high";
  // Spec §3: image space maps onto the stored image by scaling, whatever its pixel size.
  ctx.drawImage(img, 0, 0, page.width * scale, page.height * scale);
  const eink = !!options.eink;
  if (eink) einkPixels(ctx, Math.round(page.width * scale), Math.round(page.height * scale));
  ctx.scale(scale, scale);

  const bubbles = sortedBubbles(page);
  const out: RenderedBubble[] = [];
  const overflow: string[] = [];
  const lettered = track === RAW_TRACK ? [] : bubbles.filter((b) => letteringFor(b, track) !== null);

  for (const b of lettered) {
    const mode = b.maskMode ?? "fill";
    if (mode === "none") continue;
    const path = new Path2D(maskPath(b));
    const patch = mode === "patch" ? patchOf.get(b.id) : null;
    if (patch) {
      ctx.save();
      ctx.clip(path);
      if (eink && "filter" in ctx) ctx.filter = "grayscale(1) contrast(1.18)";
      ctx.drawImage(patch, b.x, b.y, b.w, b.h);
      ctx.restore();
      continue;
    }
    const feather = eink ? 0 : (b.feather ?? 0);
    ctx.save();
    if (feather > 0 && "filter" in ctx) ctx.filter = `blur(${(feather / 2) * scale}px)`;
    ctx.fillStyle = eink ? (luminance(b.fillColor) > 0.4 ? "#FFFFFF" : "#000000") : b.fillColor;
    ctx.fill(feather > 0 ? new Path2D(maskPath(b, feather / 2)) : path);
    ctx.restore();
  }

  const measurer = options.measurer ?? ctxMeasurer(ctx);
  for (const b of bubbles) {
    let text = letteringFor(b, track);
    const isLettered = text !== null && track !== RAW_TRACK;
    let layout: TextLayout | undefined;
    if (isLettered) {
      if (options.transformText) text = options.transformText(text!, b, track);
      if (options.furiganaLevel) text = rubyForLevel(text!, options.furiganaLevel);
      layout = layoutBubbleText(b, text!, lang, { fonts: m.fonts, families: file.families, measurer, ruby: options.ruby });
      const color = textColorOf(b, eink || options.blackAndWhite);
      const hasStroke = !!b.stroke && b.stroke.width > 0;
      drawTextLayout(ctx, b, layout, color, {
        strokeColor: eink && hasStroke ? inverseOf(color) : undefined,
        halo: !eink && !hasStroke && b.role === "sfx" && options.sfxHalo !== false ? inverseOf(color) : undefined,
      });
      if (!layout.fits) overflow.push(b.id);
    }
    const note = track !== LEARNER_VIEW && track !== RAW_TRACK ? b.notes[track] : undefined;
    out.push({
      id: b.id,
      order: b.order,
      path: maskPath(b),
      lettered: isLettered,
      layout,
      note: note && note.trim() ? note : undefined,
      draft: b.review?.[track] === "draft",
    });
  }
  ctx.restore();
  return { width: page.width * scale, height: page.height * scale, bubbles: out, overflow };
}

/** Applies the E-Ink tone curve to the luma of every pixel drawn so far. */
function einkPixels(ctx: Ctx, w: number, h: number): void {
  if (w < 1 || h < 1) return;
  const data = ctx.getImageData(0, 0, w, h);
  const px = data.data;
  for (let i = 0; i < px.length; i += 4) {
    px[i] = px[i + 1] = px[i + 2] = einkTone(0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2]);
  }
  ctx.putImageData(data, 0, 0);
}

/** Sizes a canvas for a page and renders into it. Creates an OffscreenCanvas when none is given. */
export async function renderPageToCanvas<C extends HTMLCanvasElement | OffscreenCanvas>(
  file: OmcFile,
  pageIndex: number,
  options: RenderOptions & { canvas?: C },
): Promise<{ canvas: C; result: RenderResult }> {
  const page = file.manifest.pages[pageIndex];
  if (!page) throw new RangeError(`No page ${pageIndex}.`);
  const scale = options.scale ?? 1;
  const canvas = (options.canvas ?? new OffscreenCanvas(1, 1)) as C;
  canvas.width = Math.max(1, Math.round(page.width * scale));
  canvas.height = Math.max(1, Math.round(page.height * scale));
  const ctx = canvas.getContext("2d") as Ctx | null;
  if (!ctx) throw new Error("Could not get a 2D context.");
  const result = await renderPage(ctx, file, pageIndex, options);
  return { canvas, result };
}

/** Maps a point on a rendered page (in output pixels) back to image space. */
export function toImageSpace(x: number, y: number, scale = 1): { x: number; y: number } {
  return { x: x / scale, y: y / scale };
}

