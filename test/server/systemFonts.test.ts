import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { deflateSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFolderFonts, platformFontFolders } from "../../src/server/systemFonts.ts";
import { tempDir } from "../support/isolation.ts";

// A font's name and style tables, which are all the lister reads: the
// family (1), the PostScript name (6) and the typographic family (16).
interface FaceFields {
  family: string;
  typographic?: string;
  postscript?: string;
  weight?: number;
  italic?: boolean;
}

function utf16be(text: string): Buffer {
  const bytes = Buffer.from(text, "utf16le");
  bytes.swap16();
  return bytes;
}

function nameTable({ family, typographic, postscript }: FaceFields): Buffer {
  const records = [
    [1, family],
    [6, postscript],
    [16, typographic],
  ].flatMap(([id, text]) => (text === undefined ? [] : [{ id: id as number, bytes: utf16be(text as string) }]));
  const header = Buffer.alloc(6 + records.length * 12);
  header.writeUInt16BE(records.length, 2);
  header.writeUInt16BE(header.length, 4);
  let offset = 0;
  records.forEach(({ id, bytes }, n) => {
    const at = 6 + n * 12;
    header.writeUInt16BE(3, at);
    header.writeUInt16BE(1, at + 2);
    header.writeUInt16BE(0x409, at + 4);
    header.writeUInt16BE(id, at + 6);
    header.writeUInt16BE(bytes.length, at + 8);
    header.writeUInt16BE(offset, at + 10);
    offset += bytes.length;
  });
  return Buffer.concat([header, ...records.map(({ bytes }) => bytes)]);
}

function styleTable({ weight = 400, italic = false }: FaceFields): Buffer {
  const table = Buffer.alloc(78);
  table.writeUInt16BE(weight, 4);
  table.writeUInt16BE(italic ? 0x1 : 0x40, 62);
  return table;
}

const tablesOf = (face: FaceFields) => ({ name: nameTable(face), "OS/2": styleTable(face) });

// A font's table directory and tables, its offsets counted from `base`, as a
// collection's are from the start of the file.
function sfnt(face: FaceFields, base = 0): Buffer {
  const tables = Object.entries(tablesOf(face));
  const header = Buffer.alloc(12 + tables.length * 16);
  header.writeUInt32BE(0x00010000, 0);
  header.writeUInt16BE(tables.length, 4);
  let offset = base + header.length;
  tables.forEach(([tag, data], n) => {
    const at = 12 + n * 16;
    header.write(tag.padEnd(4), at, "latin1");
    header.writeUInt32BE(offset, at + 8);
    header.writeUInt32BE(data.length, at + 12);
    offset += data.length;
  });
  return Buffer.concat([header, ...tables.map(([, data]) => data)]);
}

function collection(faces: FaceFields[]): Buffer {
  const header = Buffer.alloc(12 + faces.length * 4);
  header.write("ttcf", 0, "latin1");
  header.writeUInt32BE(0x00010000, 4);
  header.writeUInt32BE(faces.length, 8);
  const fonts: Buffer[] = [];
  let offset = header.length;
  faces.forEach((face, n) => {
    header.writeUInt32BE(offset, 12 + n * 4);
    const font = sfnt(face, offset);
    fonts.push(font);
    offset += font.length;
  });
  return Buffer.concat([header, ...fonts]);
}

// A WOFF file, each table compressed where that makes it smaller, as the
// format has it.
function woff(face: FaceFields): Buffer {
  const tables = Object.entries(tablesOf(face)).map(([tag, data]) => {
    const deflated = deflateSync(data);
    return { tag, data, packed: deflated.length < data.length ? deflated : data };
  });
  const header = Buffer.alloc(44 + tables.length * 20);
  header.write("wOFF", 0, "latin1");
  header.writeUInt16BE(tables.length, 12);
  let offset = header.length;
  tables.forEach(({ tag, data, packed }, n) => {
    const at = 44 + n * 20;
    header.write(tag.padEnd(4), at, "latin1");
    header.writeUInt32BE(offset, at + 4);
    header.writeUInt32BE(packed.length, at + 8);
    header.writeUInt32BE(data.length, at + 12);
    offset += packed.length;
  });
  return Buffer.concat([header, ...tables.map(({ packed }) => packed)]);
}

let folder: string;

async function put(relative: string, bytes: Buffer): Promise<string> {
  const file = path.join(folder, ...relative.split("/"));
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, bytes);
  return file;
}

beforeEach(() => {
  folder = tempDir("pragma-system-fonts-");
});

afterEach(() => {
  vi.useRealTimers();
});

describe("the installed fonts", () => {
  it("lists each family once, sorted, from every font file in the folders and the folders within them", async () => {
    await put("IndiaSans-Regular.ttf", sfnt({ family: "India Sans" }));
    await put(
      "deep/er/IndiaSans-Bold.otf",
      sfnt({ family: "India Sans Bold", typographic: "India Sans", weight: 700 }),
    );
    await put(
      "Collection.ttc",
      collection([{ family: "Alpha Sans" }, { family: "alpha sans" }, { family: "Charlie Serif" }]),
    );
    await put("Web.woff", woff({ family: "Lima Serif" }));
    await put("notes.txt", sfnt({ family: "Not a font file" }));
    await put("Broken.ttf", Buffer.from("not a font"));
    const fonts = createFolderFonts([folder, path.join(folder, "missing")]);
    expect(await fonts.families()).toEqual(["Alpha Sans", "Charlie Serif", "India Sans", "Lima Serif"]);
  });

  it("finds the face a browser sets a family's normal text in, by its name in any case", async () => {
    await put("IndiaSans-Bold.ttf", sfnt({ family: "India Sans", postscript: "IndiaSans-Bold", weight: 700 }));
    const regular = await put("IndiaSans-Regular.ttf", sfnt({ family: "India Sans", postscript: "IndiaSans-Regular" }));
    await put("IndiaSans-Italic.ttf", sfnt({ family: "India Sans", postscript: "IndiaSans-Italic", italic: true }));
    const fonts = createFolderFonts([folder]);
    expect(await fonts.find(" INDIA sans ")).toEqual({
      path: regular,
      postscriptName: "IndiaSans-Regular",
      version: expect.any(String),
    });
    expect(await fonts.find("Nope Sans")).toBeUndefined();
  });

  it("matches weights as CSS does with no regular face: medium, then lighter, then heavier, then italic", async () => {
    const weights = async (faces: FaceFields[]) => {
      folder = tempDir("pragma-system-fonts-");
      for (const [n, face] of faces.entries()) await put(`${n}.ttf`, sfnt(face));
      return (await createFolderFonts([folder]).find("India Sans"))?.postscriptName;
    };
    const face = (weight: number, italic = false) => ({
      family: "India Sans",
      postscript: `${weight}${italic ? "i" : ""}`,
      weight,
      italic,
    });
    expect(await weights([face(300), face(500), face(700)])).toBe("500");
    expect(await weights([face(700), face(300), face(200)])).toBe("300");
    expect(await weights([face(900), face(600)])).toBe("600");
    expect(await weights([face(400, true), face(900)])).toBe("900");
    expect(await weights([face(400, true)])).toBe("400i");
  });

  it("finds a face in a collection by its own name", async () => {
    const file = await put(
      "Pair.ttc",
      collection([
        { family: "Charlie Serif", postscript: "CharlieSerif-Bold", weight: 700 },
        { family: "Charlie Serif", postscript: "CharlieSerif-Roman" },
      ]),
    );
    expect(await createFolderFonts([folder]).find("Charlie Serif")).toEqual({
      path: file,
      postscriptName: "CharlieSerif-Roman",
      version: expect.any(String),
    });
  });

  it("lists a font installed since once a minute has passed", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await put("IndiaSans.ttf", sfnt({ family: "India Sans" }));
    const fonts = createFolderFonts([folder]);
    expect(await fonts.families()).toEqual(["India Sans"]);
    await put("LimaSerif.ttf", sfnt({ family: "Lima Serif" }));
    expect(await fonts.families()).toEqual(["India Sans"]);
    vi.setSystemTime(Date.now() + 61_000);
    expect(await fonts.families()).toEqual(["India Sans", "Lima Serif"]);
  });
});

describe("where a platform keeps its fonts", () => {
  it("includes the user's own folder", () => {
    expect(platformFontFolders("darwin", "/Users/a")).toContain(path.join("/Users/a", "Library/Fonts"));
    expect(platformFontFolders("linux", "/home/a")).toEqual([
      "/usr/share/fonts",
      "/usr/local/share/fonts",
      path.join("/home/a", ".local/share/fonts"),
      path.join("/home/a", ".fonts"),
    ]);
    expect(platformFontFolders("win32", "C:\\Users\\a").some((each) => each.endsWith("Fonts"))).toBe(true);
  });
});
