// The fonts installed on the host, which a canvas's text layer may name by
// family. A host whose fonts live elsewhere installs its own lister; the
// default scans the platform's font folders, reading only each file's
// header, name and style tables, so a scan never reads a large font whole.
import { open, readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { inflateSync } from "node:zlib";
import { fileVersion } from "./thumbnailStore.ts";

/** A family's regular face: its file, the face's PostScript name where the
 * file holds several, and the file's version. */
export interface InstalledFont {
  path: string;
  postscriptName?: string;
  version: string;
}

export interface SystemFonts {
  /** The families installed, sorted. */
  families(): Promise<string[]>;
  /** The face a browser sets the family's normal text in, matched without
   * case; undefined when it isn't installed. */
  find(family: string): Promise<InstalledFont | undefined>;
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

interface Face {
  family: string;
  weight: number;
  italic: boolean;
  path: string;
  postscriptName?: string;
  version: string;
}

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
      const names = new Map<string, string>();
      for (const face of await faces(true)) {
        if (!names.has(face.family.toLowerCase())) names.set(face.family.toLowerCase(), face.family);
      }
      return [...names.values()].sort((a, b) => a.localeCompare(b));
    },
    async find(family) {
      const wanted = family.trim().toLowerCase();
      const matching = (await faces(false)).filter((face) => face.family.toLowerCase() === wanted);
      const face = regularFace(matching);
      return face && { path: face.path, postscriptName: face.postscriptName, version: face.version };
    },
  };
}

// The face CSS matches for upright text at weight 400: upright before
// italic, then 400, then up to 500, then lighter, then heavier.
function regularFace(faces: Face[]): Face | undefined {
  const upright = faces.filter((face) => !face.italic);
  const pool = upright.length ? upright : faces;
  const rank = (weight: number) =>
    weight === 400 ? 0 : weight > 400 && weight <= 500 ? weight : weight < 400 ? 1000 + (400 - weight) : 2000 + weight;
  return pool.toSorted((a, b) => rank(a.weight) - rank(b.weight))[0];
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
type Names = { family?: string; postscriptName?: string; weight: number; italic: boolean };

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
  return namesFrom(await table("name"), await table("OS/2"));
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
  return namesFrom(await table("name"), await table("OS/2"));
}

// No name or style table comes near this; a file that says otherwise isn't
// read further.
const MAX_TABLE = 4 * 1024 * 1024;

function namesFrom(name: Buffer | undefined, os2: Buffer | undefined): Names | undefined {
  if (!name || name.length < 6) return undefined;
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
    if (![1, 6, 16].includes(id) || start + length > name.length) continue;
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
  const family = found.get(16)?.text ?? found.get(1)?.text;
  const weight = os2 && os2.length >= 6 ? os2.readUInt16BE(4) : 400;
  const italic = os2 && os2.length >= 64 ? (os2.readUInt16BE(62) & 0x201) !== 0 : false;
  return { family, postscriptName: found.get(6)?.text, weight: weight || 400, italic };
}

function utf16(bytes: Buffer): string {
  const swapped = Buffer.from(bytes.subarray(0, bytes.length - (bytes.length % 2)));
  swapped.swap16();
  return swapped.toString("utf16le");
}
