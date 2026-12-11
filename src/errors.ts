/** Why a file was rejected. Stable strings, so apps can show their own messages. */
export type OmcErrorCode =
  | "not-zip"
  | "corrupt"
  | "zip64"
  | "limit"
  | "entry-name"
  | "encrypted"
  | "symlink"
  | "compressed"
  | "data-descriptor"
  | "mimetype"
  | "manifest"
  | "version"
  | "missing-image"
  | "image"
  | "invalid";

/** Thrown for every file the spec says a reader must reject (spec §7.1, §8), and by the writer. */
export class OmcError extends Error {
  readonly code: OmcErrorCode;
  constructor(code: OmcErrorCode, message: string) {
    super(message);
    this.name = "OmcError";
    this.code = code;
  }
}
