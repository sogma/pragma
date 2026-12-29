// The fonts installed on the host, which a canvas's text layer may name by
// family. A host whose fonts live elsewhere installs its own lister; the
// default scans the platform's font folders, reading only each file's
// header and its name, style and variation tables, so a scan never reads a
// large font whole.
import { open, readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { inflateSync } from "node:zlib";
import type { CanvasFontFamily } from "../protocol/api.ts";
import { drawnWeight, type FaceWeight, REGULAR_WEIGHT, weightRank, weightsOf } from "../protocol/textWeight.ts";
import { fileVersion } from "./thumbnailStore.ts";

/** A face of a family: its file, the face's PostScript name where the file
 * holds several, and the file's version. */
export interface InstalledFont {
  path: string;
  postscriptName?: string;
  version: string;
}

export interface SystemFonts {
  /** The families installed, sorted, each with the weights `find` tells
   * apart. */
  families(): Promise<CanvasFontFamily[]>;
  /** The face a browser sets the family's upright text at `weight` in, the
   * family matched without case; undefined when it isn't installed. */
  find(family: string, weight?: number): Promise<InstalledFont | undefined>;
}

let installed: SystemFonts | undefined;

export function installSystemFonts(fonts: SystemFonts): void {
  installed = fonts;
}

export function systemFonts(): SystemFonts {
  installed ??= createFolderFonts(platformFontFolders());
  return installed;
}

/** Where the platform keeps installed fonts, the user's own included. */
export function platformFontFolders(platform = process.platform, home = homedir()): string[] {
  if (platform === "darwin") return ["/System/Library/Fonts", "/Library/Fonts", path.join(home, "Library/Fonts")];
  if (platform === "win32") {
    const windows = process.env.WINDIR ?? "C:\\Windows";
    const local = process.env.LOCALAPPDATA ?? path.join(home, "AppData", "Local");
    return [path.join(windows, "Fonts"), path.join(local, "Microsoft", "Windows", "Fonts")];
  }
  return [
    "/usr/share/fonts",
    "/usr/local/share/fonts",
    path.join(home, ".local/share/fonts"),
    path.join(home, ".fonts"),
  ];
}

interface Face extends FaceWeight {
  family: string;
  /** From 1, the narrowest, to 9. */
  width: number;
  italic: boolean;
  path: string;
  postscriptName?: string;
  version: string;
}

const NORMAL_WIDTH = 5;

// A scan is kept this long before the next ask for the list scans again,
// so a font installed meanwhile shows up.
const RESCAN_MS = 60_000;
const DEPTH = 6;
const FONT_FILE = /\.(?:ttf|otf|ttc|otc|woff)$/i;

/** Installed fonts read from `folders` and the folders within them. */
export function createFolderFonts(folders: readonly string[]): SystemFonts {
  let scan: { at: number; faces: Promise<Face[]> } | undefined;
  const faces = (fresh: boolean) => {
    if (!scan || (fresh && Date.now() - scan.at > RESCAN_MS)) {
      scan = { at: Date.now(), faces: scanFolders(folders) };
    }
    return scan.faces;
  };
  return {
    async families() {
      const families = Map.groupBy(await faces(true), ({ family }) => family.toLowerCase());
      return [...families.values()]
        .map((each) => ({ name: each[0].family, weights: weightsOf(uprightFaces(each)) }))
        .sort((a, b) => a.name.localeCompare(b.name));
    },
    async find(family, weight = REGULAR_WEIGHT) {
      const wanted = family.trim().toLowerCase();
      const matching = (await faces(false)).filter((face) => face.family.toLowerCase() === wanted);
      const rank = (face: Face) => weightRank(drawnWeight(weightsOf([face]), weight), weight);
      const face = uprightFaces(matching).toSorted((a, b) => rank(a) - rank(b))[0];
      return face && { path: face.path, postscriptName: face.postscriptName, version: face.version };
    },
  };
}

// The faces CSS picks upright text's weight from: of a normal width before a
// narrower and then a wider one, and of those the upright before the italic.
function uprightFaces(faces: Face[]): Face[] {
  const away = ({ width }: Face) => (width > NORMAL_WIDTH ? width : NORMAL_WIDTH - width);
  const nearest = Math.min(...faces.map(away));
  const close = faces.filter((face) => away(face) === nearest);
  const upright = close.filter((face) => !face.italic);
  return upright.length ? upright : close;
}

async function scanFolders(folders: readonly string[]): Promise<Face[]> {
  const files: string[] = [];
  const walk = async (folder: string, depth: number): Promise<void> => {
    const entries = await readdir(folder, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const full = path.join(folder, entry.name);
      if (entry.isDirectory() && depth < DEPTH) await walk(full, depth + 1);
      else if (FONT_FILE.test(entry.name) && (entry.isFile() || entry.isSymbolicLink())) files.push(full);
    }
  };
  for (const folder of new Set(folders)) await walk(folder, 0);
  const faces: Face[] = [];
  for (const file of files) faces.push(...(await readFaces(file).catch(() => [])));
  return faces;
}

async function readFaces(file: string): Promise<Face[]> {
  const handle = await open(file, "r");
  try {
    const read = async (offset: number, length: number) => {
      const buffer = Buffer.alloc(length);
      const { bytesRead } = await handle.read(buffer, 0, length, offset);
      return buffer.subarray(0, bytesRead);
    };
    const version = fileVersion(await stat(file));
    const head = await read(0, 12);
    const tag = head.toString("latin1", 0, 4);
    // A collection lists where each of its fonts starts.
    const offsets =
      tag === "ttcf" && head.length === 12
        ? await read(12, 4 * Math.min(head.readUInt32BE(8), 256)).then((table) =>
            Array.from({ length: Math.floor(table.length / 4) }, (_, n) => table.readUInt32BE(n * 4)),
          )
        : [0];
    const faces: Face[] = [];
    for (const offset of offsets) {
      const names = tag === "wOFF" ? await woffNames(read) : await sfntNames(read, offset);
      if (names?.family) faces.push({ ...names, family: names.family, path: file, version });
    }
    return faces;
  } finally {
    await handle.close();
  }
}

type Read = (offset: number, length: number) => Promise<Buffer>;
type Names = Omit<Face, "family" | "path" | "version"> & { family?: string };

async function sfntNames(read: Read, offset: number): Promise<Names | undefined> {
  const header = await read(offset, 12);
  if (header.length < 12) return undefined;
  const count = header.readUInt16BE(4);
  const records = await read(offset + 12, count * 16);
  const tables = new Map<string, { offset: number; length: number }>();
  for (let n = 0; n + 16 <= records.length; n += 16) {
    tables.set(records.toString("latin1", n, n + 4), {
      offset: records.readUInt32BE(n + 8),
      length: records.readUInt32BE(n + 12),
    });
  }
  const table = async (name: string) => {
    const at = tables.get(name);
    return at ? read(at.offset, Math.min(at.length, MAX_TABLE)) : undefined;
  };
  return namesFrom(await table("name"), await table("OS/2"), await table("fvar"));
}

async function woffNames(read: Read): Promise<Names | undefined> {
  const header = await read(0, 44);
  if (header.length < 44) return undefined;
  const count = header.readUInt16BE(12);
  const records = await read(44, count * 20);
  const table = async (name: string) => {
    for (let n = 0; n + 20 <= records.length; n += 20) {
      if (records.toString("latin1", n, n + 4) !== name) continue;
      const compressed = records.readUInt32BE(n + 8);
      const original = records.readUInt32BE(n + 12);
      if (compressed > MAX_TABLE || original > MAX_TABLE) return undefined;
      const data = await read(records.readUInt32BE(n + 4), compressed);
      return compressed < original ? inflateSync(data) : data;
    }
    return undefined;
  };
  return namesFrom(await table("name"), await table("OS/2"), await table("fvar"));
}

// No name, style or variation table comes near this; a file that says
// otherwise isn't read further.
const MAX_TABLE = 4 * 1024 * 1024;

const NAMES = { family: 1, style: 2, postscript: 6, typographicFamily: 16, typographicStyle: 17 };

function namesFrom(name: Buffer | undefined, os2: Buffer | undefined, fvar: Buffer | undefined): Names | undefined {
  if (!name || name.length < 6) return undefined;
  const varies = fvar && weightAxis(fvar);
  const wanted = new Set([...Object.values(NAMES), ...(varies?.instances.map(({ name }) => name) ?? [])]);
  const count = name.readUInt16BE(2);
  const strings = name.readUInt16BE(4);
  const found = new Map<number, { rank: number; text: string }>();
  for (let n = 0; n < count; n++) {
    const at = 6 + n * 12;
    if (at + 12 > name.length) break;
    const platform = name.readUInt16BE(at);
    const encoding = name.readUInt16BE(at + 2);
    const language = name.readUInt16BE(at + 4);
    const id = name.readUInt16BE(at + 6);
    const length = name.readUInt16BE(at + 8);
    const start = strings + name.readUInt16BE(at + 10);
    if (!wanted.has(id) || start + length > name.length) continue;
    const bytes = name.subarray(start, start + length);
    const rank =
      platform === 3 && language === 0x409
        ? 0
        : platform === 3
          ? 1
          : platform === 0
            ? 2
            : platform === 1 && encoding === 0
              ? 3
              : 9;
    if (rank === 9) continue;
    const text = platform === 1 ? bytes.toString("latin1") : utf16(bytes);
    const held = found.get(id);
    if (text.trim() && (!held || rank < held.rank)) found.set(id, { rank, text: text.trim() });
  }
  const named = (id: number) => found.get(id)?.text;
  const weight = os2 && os2.length >= 6 ? os2.readUInt16BE(4) : 0;
  const width = os2 && os2.length >= 8 ? os2.readUInt16BE(6) : 0;
  const italic = os2 && os2.length >= 64 ? (os2.readUInt16BE(62) & 0x201) !== 0 : false;
  return {
    family: named(NAMES.typographicFamily) ?? named(NAMES.family),
    name: named(NAMES.typographicStyle) ?? named(NAMES.style),
    postscriptName: named(NAMES.postscript),
    weight: weight || REGULAR_WEIGHT,
    width: width >= 1 && width <= 9 ? width : NORMAL_WIDTH,
    italic,
    ...(varies && {
      range: varies.range,
      instances: varies.instances.flatMap(({ weight, name }) => {
        const text = named(name);
        return text === undefined ? [] : [{ weight, name: text }];
      }),
    }),
  };
}

// The ends of a variable font's weight axis, and its named instances that
// leave every other axis at its default, each by its name's id. A table that
// doesn't hold what it says is left unread, which leaves the font its face.
function weightAxis(fvar: Buffer) {
  try {
    const [axesAt, , axisCount, axisSize, instanceCount, instanceSize] = [4, 6, 8, 10, 12, 14].map((at) =>
      fvar.readUInt16BE(at),
    );
    const fixed = (at: number) => fvar.readInt32BE(at) / 0x10000;
    const axes = Array.from({ length: axisCount }, (_, n) => {
      const at = axesAt + n * axisSize;
      return {
        tag: fvar.toString("latin1", at, at + 4),
        min: fixed(at + 4),
        usual: fixed(at + 8),
        max: fixed(at + 12),
      };
    });
    const weight = axes.findIndex(({ tag }) => tag === "wght");
    if (weight < 0) return undefined;
    const instances = Array.from({ length: instanceCount }, (_, n) => {
      const at = axesAt + axisCount * axisSize + n * instanceSize;
      return { name: fvar.readUInt16BE(at), coordinates: axes.map((_, axis) => fixed(at + 4 + axis * 4)) };
    });
    return {
      range: [axes[weight].min, axes[weight].max] as const,
      instances: instances
        .filter(({ coordinates }) => coordinates.every((value, n) => n === weight || value === axes[n].usual))
        .map(({ name, coordinates }) => ({ name, weight: coordinates[weight] })),
    };
  } catch {
    return undefined;
  }
}

function utf16(bytes: Buffer): string {
  const swapped = Buffer.from(bytes.subarray(0, bytes.length - (bytes.length % 2)));
  swapped.swap16();
  return swapped.toString("utf16le");
}
