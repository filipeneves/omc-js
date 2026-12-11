/**
 * The `.omc` container: a ZIP archive whose entries are all STORE (spec §1, §8.2).
 * Every entry is a plain byte range of the file, so reading needs no decompression.
 */
import { OMC_LIMITS, OMC_MIMETYPE } from "./constants.js";
import { OmcError } from "./errors.js";

/** One archive entry from the central directory, checked against spec §8.2. */
export interface ZipEntry {
  name: string;
  /** Byte offset of the entry's data in the archive. */
  offset: number;
  /** Size in bytes (stored, so the same compressed and uncompressed). */
  size: number;
}

const EOCD_SIG = 0x06054b50;
const CEN_SIG = 0x02014b50;
const LOC_SIG = 0x04034b50;
const ENTRY_NAME = /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/;
const MIB = 1024 * 1024;

/** The entry-name rules of spec §1. Also applies to every path a manifest references. */
export function isValidEntryName(name: string): boolean {
  return (
    name.length > 0 &&
    name.length <= OMC_LIMITS.nameBytes &&
    ENTRY_NAME.test(name) &&
    !name.split("/").some((s) => s === "." || s === "..")
  );
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/**
 * Lists the archive's file entries through the central directory and applies every
 * structural rule of spec §8.2. Directory entries are skipped. Throws {@link OmcError}.
 */
export function readZipEntries(bytes: Uint8Array): ZipEntry[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const len = bytes.byteLength;
  if (len > OMC_LIMITS.archiveBytes) throw new OmcError("limit", "The file is larger than the 2 GiB limit.");
  if (len < 22) throw new OmcError("not-zip", "The file is too small to be an .omc archive.");

  // End of central directory: the last 22 bytes, plus a comment of up to 64 KiB.
  let eocd = -1;
  for (let i = len - 22; i >= Math.max(0, len - 22 - 0xffff); i--) {
    if (view.getUint32(i, true) === EOCD_SIG) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new OmcError("not-zip", "Not a ZIP archive (no central directory).");
  const count = view.getUint16(eocd + 10, true);
  const cdOffset = view.getUint32(eocd + 16, true);
  if (count === 0xffff || cdOffset === 0xffffffff) throw new OmcError("zip64", "ZIP64 archives are not allowed.");
  if (count > OMC_LIMITS.entries) throw new OmcError("limit", `The archive has ${count} entries; the limit is ${OMC_LIMITS.entries}.`);

  const decoder = new TextDecoder();
  const entries: ZipEntry[] = [];
  const seen = new Set<string>();
  let p = cdOffset;
  for (let i = 0; i < count; i++) {
    if (p + 46 > len || view.getUint32(p, true) !== CEN_SIG) throw new OmcError("corrupt", "Corrupt central directory.");
    const madeByHost = view.getUint8(p + 5);
    const flags = view.getUint16(p + 8, true);
    const method = view.getUint16(p + 10, true);
    const compSize = view.getUint32(p + 20, true);
    const size = view.getUint32(p + 24, true);
    const nameLen = view.getUint16(p + 28, true);
    const extraLen = view.getUint16(p + 30, true);
    const commentLen = view.getUint16(p + 32, true);
    const externalAttrs = view.getUint32(p + 38, true);
    const localOffset = view.getUint32(p + 42, true);
    if (p + 46 + nameLen > len) throw new OmcError("corrupt", "Corrupt central directory.");
    const nameBytes = bytes.subarray(p + 46, p + 46 + nameLen);
    const name = decoder.decode(nameBytes);
    p += 46 + nameLen + extraLen + commentLen;

    const isDir = name.endsWith("/");
    if (!isValidEntryName(isDir ? name.slice(0, -1) : name)) throw new OmcError("entry-name", `Unsafe or invalid entry name "${name}".`);
    const key = name.toLowerCase();
    if (seen.has(key)) throw new OmcError("entry-name", `Duplicate entry "${name}".`);
    seen.add(key);
    if (flags & 0x0001) throw new OmcError("encrypted", `${name} is encrypted.`);
    if (madeByHost === 3 && ((externalAttrs >>> 16) & 0o170000) === 0o120000) throw new OmcError("symlink", `${name} is a symbolic link.`);
    if (method !== 0 || compSize !== size) throw new OmcError("compressed", `${name} is compressed; .omc entries must use STORE.`);
    if (size > OMC_LIMITS.entryBytes) throw new OmcError("limit", `${name} is larger than the ${OMC_LIMITS.entryBytes / MIB} MiB entry limit.`);
    if (isDir) continue;

    if (localOffset + 30 > len || view.getUint32(localOffset, true) !== LOC_SIG) throw new OmcError("corrupt", `${name}: bad local header.`);
    const localFlags = view.getUint16(localOffset + 6, true);
    const localMethod = view.getUint16(localOffset + 8, true);
    const localNameLen = view.getUint16(localOffset + 26, true);
    const localExtraLen = view.getUint16(localOffset + 28, true);
    if (localFlags & 0x0001) throw new OmcError("encrypted", `${name} is encrypted.`);
    if (localFlags & 0x0008) throw new OmcError("data-descriptor", `${name} uses a data descriptor.`);
    if (localMethod !== 0) throw new OmcError("compressed", `${name} is compressed; .omc entries must use STORE.`);
    if (localOffset + 30 + localNameLen > len || !sameBytes(bytes.subarray(localOffset + 30, localOffset + 30 + localNameLen), nameBytes)) {
      throw new OmcError("corrupt", `${name}: the local header names a different file.`);
    }
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    if (dataStart + size > len) throw new OmcError("corrupt", `${name} runs past the end of the file.`);
    entries.push({ name, offset: dataStart, size });
  }
  return entries;
}

let crcTable: Uint32Array | null = null;

/** CRC-32 (ISO-HDLC), as ZIP uses it. */
export function crc32(data: Uint8Array): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) crc = crcTable[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Writes a STORE-only ZIP: `mimetype` first with no extra field (its data at byte 38), sizes and
 * CRC in every local header, no data descriptors, no ZIP64, a fixed timestamp so the same input
 * gives the same bytes. Entries keep the given order after `mimetype`.
 */
export function writeZip(files: { name: string; data: Uint8Array }[]): Uint8Array {
  const enc = new TextEncoder();
  const all = [{ name: "mimetype", data: enc.encode(OMC_MIMETYPE) }, ...files.filter((f) => f.name !== "mimetype")];
  if (all.length > OMC_LIMITS.entries) throw new OmcError("limit", `${all.length} entries; the limit is ${OMC_LIMITS.entries}.`);
  const seen = new Set<string>();
  const prepared = all.map((f) => {
    if (!isValidEntryName(f.name)) throw new OmcError("entry-name", `Invalid entry name "${f.name}".`);
    const key = f.name.toLowerCase();
    if (seen.has(key)) throw new OmcError("entry-name", `Duplicate entry "${f.name}".`);
    seen.add(key);
    if (f.data.byteLength > OMC_LIMITS.entryBytes) throw new OmcError("limit", `${f.name} is larger than the 256 MiB entry limit.`);
    return { name: enc.encode(f.name), data: f.data, crc: crc32(f.data) };
  });

  const localSize = prepared.reduce((s, f) => s + 30 + f.name.length + f.data.length, 0);
  const centralSize = prepared.reduce((s, f) => s + 46 + f.name.length, 0);
  const total = localSize + centralSize + 22;
  if (total > OMC_LIMITS.archiveBytes) throw new OmcError("limit", "The archive would be larger than the 2 GiB limit.");
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  const DOS_TIME = 0;
  const DOS_DATE = (0 << 9) | (1 << 5) | 1; // 1980-01-01
  const offsets: number[] = [];
  let p = 0;
  for (const f of prepared) {
    offsets.push(p);
    view.setUint32(p, LOC_SIG, true);
    view.setUint16(p + 4, 10, true); // version needed: 1.0
    view.setUint16(p + 6, 0, true); // flags: no encryption, no data descriptor
    view.setUint16(p + 8, 0, true); // STORE
    view.setUint16(p + 10, DOS_TIME, true);
    view.setUint16(p + 12, DOS_DATE, true);
    view.setUint32(p + 14, f.crc, true);
    view.setUint32(p + 18, f.data.length, true);
    view.setUint32(p + 22, f.data.length, true);
    view.setUint16(p + 26, f.name.length, true);
    view.setUint16(p + 28, 0, true); // no extra field
    out.set(f.name, p + 30);
    out.set(f.data, p + 30 + f.name.length);
    p += 30 + f.name.length + f.data.length;
  }
  const cdStart = p;
  prepared.forEach((f, i) => {
    view.setUint32(p, CEN_SIG, true);
    view.setUint16(p + 4, 20, true); // made by: MS-DOS host, spec 2.0
    view.setUint16(p + 6, 10, true);
    view.setUint16(p + 8, 0, true);
    view.setUint16(p + 10, 0, true);
    view.setUint16(p + 12, DOS_TIME, true);
    view.setUint16(p + 14, DOS_DATE, true);
    view.setUint32(p + 16, f.crc, true);
    view.setUint32(p + 20, f.data.length, true);
    view.setUint32(p + 24, f.data.length, true);
    view.setUint16(p + 28, f.name.length, true);
    view.setUint16(p + 30, 0, true);
    view.setUint16(p + 32, 0, true);
    view.setUint16(p + 34, 0, true);
    view.setUint16(p + 36, 0, true);
    view.setUint32(p + 38, 0, true);
    view.setUint32(p + 42, offsets[i], true);
    out.set(f.name, p + 46);
    p += 46 + f.name.length;
  });
  view.setUint32(p, EOCD_SIG, true);
  view.setUint16(p + 8, prepared.length, true);
  view.setUint16(p + 10, prepared.length, true);
  view.setUint32(p + 12, p - cdStart, true);
  view.setUint32(p + 16, cdStart, true);
  return out;
}
