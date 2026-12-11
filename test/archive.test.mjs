import assert from "node:assert/strict";
import { test } from "node:test";
import { OMC_MIMETYPE, OmcError, readOmc, readOmcSync, writeOmc, writeZip } from "../dist/index.js";
import { bubble, files, manifest, png } from "./helpers.mjs";

const rejects = (bytes, code) =>
  assert.throws(
    () => readOmcSync(bytes),
    (e) => e instanceof OmcError && e.code === code,
  );

test("write then read round-trips the manifest and entries", async () => {
  const { bytes, issues } = writeOmc(manifest(), files());
  assert.deepEqual(issues.filter((i) => i.level === "error"), []);
  const file = await readOmc(bytes);
  assert.equal(file.manifest.series.title, "Lanterns of the Night Ward");
  assert.deepEqual(file.entries.map((e) => e.name), ["mimetype", "manifest.json", "pages/001.png", "pages/002.png"]);
  assert.deepEqual(file.warnings, []);
  assert.equal(file.images.get("pages/001.png").width, 600);
});

test("mimetype is the first entry and its data starts at byte 38", () => {
  const { bytes } = writeOmc(manifest(), files());
  assert.equal(new TextDecoder().decode(bytes.subarray(38, 38 + OMC_MIMETYPE.length)), OMC_MIMETYPE);
  assert.equal(new DataView(bytes.buffer).getUint32(0, true), 0x04034b50);
});

test("the writer is deterministic", () => {
  const a = writeOmc(manifest(), files()).bytes;
  const b = writeOmc(manifest(), files()).bytes;
  assert.deepEqual(a, b);
});

test("the writer fills requires from the tracks", async () => {
  const m = manifest();
  m.pages[0].bubbles[0].translations.en = "**Senpai!**";
  m.pages[0].bubbles[0].stroke = { color: "#FFFFFF", width: 3 };
  const file = await readOmc(writeOmc(m, files()).bytes);
  assert.deepEqual(file.manifest.requires, ["stroke", "richText"]);
});

test("ruby in sourceText alone does not add the ruby feature", () => {
  const m = manifest();
  const file = readOmcSync(writeOmc(m, files()).bytes);
  assert.equal(file.manifest.requires, undefined);
});

test("the writer refuses missing files and invalid manifests", () => {
  assert.throws(() => writeOmc(manifest(), { "pages/001.png": png(600, 850) }), (e) => e.code === "invalid");
  const m = manifest();
  m.chapter.defaultLanguage = "fr";
  assert.throws(() => writeOmc(m, files()), /defaultLanguage/);
});

test("readers reject compressed entries", () => {
  const bytes = writeOmc(manifest(), files()).bytes.slice();
  const view = new DataView(bytes.buffer);
  // Find the central directory record of manifest.json and mark it deflated.
  for (let i = bytes.length - 22; i > 0; i--) {
    if (view.getUint32(i, true) === 0x02014b50 && new TextDecoder().decode(bytes.subarray(i + 46, i + 46 + 13)) === "manifest.json") {
      view.setUint16(i + 10, 8, true);
      break;
    }
  }
  rejects(bytes, "compressed");
});

test("readers reject unsafe and duplicate names", () => {
  const enc = new TextEncoder();
  const mime = { name: "mimetype", data: enc.encode(OMC_MIMETYPE) };
  assert.throws(() => writeZip([mime, { name: "../evil", data: new Uint8Array(1) }]), (e) => e.code === "entry-name");
  assert.throws(() => writeZip([{ name: "Pages/a.png", data: new Uint8Array(1) }, { name: "pages/A.png", data: new Uint8Array(1) }]), (e) => e.code === "entry-name");
});

test("readers reject a wrong mimetype, a 2.x manifest and missing page images", () => {
  const enc = new TextEncoder();
  const json = (m) => ({ name: "manifest.json", data: enc.encode(JSON.stringify(m)) });
  const wrongMime = writeZip([json(manifest()), ...Object.entries(files()).map(([name, data]) => ({ name, data }))]).slice();
  wrongMime.set(enc.encode("application/zip"), 38);
  rejects(wrongMime, "mimetype");
  rejects(writeZip([json(manifest({ specVersion: "2.0.0" })), ...Object.entries(files()).map(([name, data]) => ({ name, data }))]), "version");
  rejects(writeZip([json(manifest()), { name: "pages/001.png", data: png(600, 850) }]), "missing-image");
});

test("readers enforce the image limit from the header", () => {
  const enc = new TextEncoder();
  const big = writeZip([
    { name: "manifest.json", data: enc.encode(JSON.stringify(manifest())) },
    { name: "pages/001.png", data: png(20000, 100) },
    { name: "pages/002.png", data: png(600, 850) },
  ]);
  rejects(big, "limit");
});

test("missing fonts, covers and patches are warnings, not errors", () => {
  const enc = new TextEncoder();
  const m = manifest();
  m.series.coverPath = "covers/series_cover.webp";
  m.fonts = [{ id: "ace", name: "Ace", role: "dialogue", langCodes: [], filePath: "fonts/ace.woff2", format: "woff2" }];
  m.pages[0].bubbles[0] = bubble({ maskMode: "patch", patchPath: "patches/001_001.png" });
  const bytes = writeZip([{ name: "manifest.json", data: enc.encode(JSON.stringify(m)) }, ...Object.entries(files()).map(([name, data]) => ({ name, data }))]);
  const file = readOmcSync(bytes);
  assert.equal(file.warnings.length, 3);
  assert.equal(file.manifest.series.coverPath, null);
  assert.equal(file.manifest.fonts.length, 0);
  assert.equal(file.manifest.pages[0].bubbles[0].maskMode, "fill");
});

test("a font whose bytes do not match its format is dropped", () => {
  const m = manifest();
  m.fonts = [{ id: "ace", name: "Ace", role: "dialogue", langCodes: [], filePath: "fonts/ace.woff2", format: "woff2" }];
  assert.throws(() => writeOmc(m, { ...files(), "fonts/ace.woff2": new Uint8Array([1, 2, 3, 4]) }), /woff2 font/);
  const { bytes } = writeOmc(m, { ...files(), "fonts/ace.woff2": new Uint8Array([1, 2, 3, 4]) }, { force: true });
  const file = readOmcSync(bytes);
  assert.equal(file.manifest.fonts.length, 0);
  assert.match(file.warnings[0], /does not match/);
});

test("unknown members are kept and unknown enum values fall back", () => {
  const m = manifest();
  m.pages[0].bubbles[0] = bubble({ shape: "star", maskMode: "glow", writingMode: "diagonal", futureThing: 1 });
  const file = readOmcSync(writeOmc(m, files(), { force: true }).bytes);
  const b = file.manifest.pages[0].bubbles[0];
  assert.equal(b.shape, "ellipse");
  assert.equal(b.maskMode, "fill");
  assert.equal(b.writingMode, "auto");
  assert.equal(b.futureThing, 1);
});

test("entries are views into the archive", () => {
  const file = readOmcSync(writeOmc(manifest(), files()).bytes);
  const data = file.read("pages/001.png");
  assert.equal(data.buffer, file.bytes.buffer);
  assert.deepEqual([...data.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
});
