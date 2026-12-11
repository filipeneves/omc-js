/** Content checks done before anything is decoded (spec §1, §8.1, §8.4). */
import type { FontFormat } from "./types.js";

/** The image formats the spec allows (spec §1). */
export type ImageType = "image/webp" | "image/png" | "image/jpeg";

const startsWith = (data: Uint8Array, sig: readonly number[], at = 0) => sig.every((b, i) => data[at + i] === b);
const ascii = (s: string) => Array.from(s, (c) => c.charCodeAt(0));

/** The image type from its signature, or null when it is not WebP, PNG or JPEG. */
export function sniffImage(data: Uint8Array): ImageType | null {
  if (data.length >= 12 && startsWith(data, ascii("RIFF")) && startsWith(data, ascii("WEBP"), 8)) return "image/webp";
  if (startsWith(data, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (data.length >= 3 && startsWith(data, [0xff, 0xd8, 0xff])) return "image/jpeg";
  return null;
}

/** What an image header tells, read without decoding the image. */
export interface ImageInfo {
  type: ImageType;
  width: number;
  height: number;
  /** An animated WebP or APNG; only allowed to be shown as its first frame (spec §1). */
  animated: boolean;
}

/**
 * Type, pixel size and animation flag from the image header alone. Null when the header is not
 * a supported image or gives no size.
 */
export function imageInfo(data: Uint8Array): ImageInfo | null {
  const type = sniffImage(data);
  if (!type) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const has = (i: number, n: number) => i + n <= data.length;
  const u24 = (i: number) => data[i] | (data[i + 1] << 8) | (data[i + 2] << 16);
  if (type === "image/webp") {
    if (!has(12, 18)) return null;
    const chunk = String.fromCharCode(...data.subarray(12, 16));
    if (chunk === "VP8 ") return { type, width: view.getUint16(26, true) & 0x3fff, height: view.getUint16(28, true) & 0x3fff, animated: false };
    if (chunk === "VP8L") {
      if (!has(21, 4)) return null;
      const bits = view.getUint32(21, true);
      return { type, width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1, animated: false };
    }
    if (chunk === "VP8X") return { type, width: u24(24) + 1, height: u24(27) + 1, animated: (data[20] & 0x02) !== 0 };
    return null;
  }
  if (type === "image/png") {
    if (!has(16, 8)) return null;
    // APNG: an acTL chunk before the first IDAT.
    let animated = false;
    for (let p = 8; p + 8 <= data.length; ) {
      const n = view.getUint32(p);
      const name = String.fromCharCode(...data.subarray(p + 4, p + 8));
      if (name === "acTL") animated = true;
      if (name === "IDAT" || name === "IEND") break;
      p += 12 + n;
    }
    return { type, width: view.getUint32(16), height: view.getUint32(20), animated };
  }
  let i = 2;
  while (i + 9 < data.length) {
    if (data[i] !== 0xff) {
      i++;
      continue;
    }
    const m = data[i + 1];
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
      return { type, width: (data[i + 7] << 8) | data[i + 8], height: (data[i + 5] << 8) | data[i + 6], animated: false };
    }
    i += m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7) ? 2 : 2 + ((data[i + 2] << 8) | data[i + 3]);
  }
  return null;
}

/** A font's leading bytes must match its declared format (spec §8.4). */
export function fontMagicMatches(format: FontFormat, data: Uint8Array): boolean {
  switch (format) {
    case "woff2":
      return startsWith(data, ascii("wOF2"));
    case "ttf":
      return startsWith(data, [0, 1, 0, 0]) || startsWith(data, ascii("true"));
    case "otf":
      return startsWith(data, ascii("OTTO"));
    default:
      return false;
  }
}

/** Media type per font format. */
export const FONT_MIME: Record<FontFormat, string> = { woff2: "font/woff2", ttf: "font/ttf", otf: "font/otf" };
