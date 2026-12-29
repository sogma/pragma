import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { deflateSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFolderFonts, platformFontFolders } from "../../src/server/systemFonts.ts";
import { type Axis, type Instance, nameTable, sfnt, styleTable, variationTable } from "../support/fonts.ts";
import { tempDir } from "../support/isolation.ts";

// What the lister reads of a font: its names, its style and, for a variable
// one, its axes.
interface FaceFields {
  family: string;
  /** What the face is called beside its family. */
  style?: string;
  typographic?: string;
  typographicStyle?: string;
  postscript?: string;
  weight?: number;
  width?: number;
  italic?: boolean;
  axes?: readonly Axis[];
  instances?: readonly Instance[];
}

function tablesOf({ axes, instances = [], ...face }: FaceFields): Record<string, Buffer> {
  const varies = axes && variationTable(axes, instances);
  const { family, style, postscript, typographic, typographicStyle } = face;
  const names = { 1: family, 2: style, 6: postscript, 16: typographic, 17: typographicStyle, ...varies?.names };
  return { name: nameTable(names), "OS/2": styleTable(face), ...(varies && { fvar: varies.table }) };
}

const font = (face: FaceFields, base = 0): Buffer => sfnt(tablesOf(face), base);

function collection(faces: FaceFields[]): Buffer {
  const header = Buffer.alloc(12 + faces.length * 4);
  header.write("ttcf", 0, "latin1");
  header.writeUInt32BE(0x00010000, 4);
  header.writeUInt32BE(faces.length, 8);
  const fonts: Buffer[] = [];
  let offset = header.length;
  faces.forEach((face, n) => {
    header.writeUInt32BE(offset, 12 + n * 4);
    fonts.push(font(face, offset));
    offset += fonts[n].length;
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

// "700 Bold" as a weight a font comes in.
const named = (...weights: string[]) => ({
  named: weights.map((each) => ({ weight: Number.parseInt(each, 10), name: each.slice(each.indexOf(" ") + 1) })),
});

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
    await put("IndiaSans-Regular.ttf", font({ family: "India Sans" }));
    await put(
      "deep/er/IndiaSans-Bold.otf",
      font({ family: "India Sans Bold", typographic: "India Sans", weight: 700 }),
    );
    await put(
      "Collection.ttc",
      collection([{ family: "Alpha Sans" }, { family: "alpha sans" }, { family: "Charlie Serif" }]),
    );
    await put("Web.woff", woff({ family: "Lima Serif" }));
    await put("notes.txt", font({ family: "Not a font file" }));
    await put("Broken.ttf", Buffer.from("not a font"));
    const fonts = createFolderFonts([folder, path.join(folder, "missing")]);
    expect(await fonts.families()).toEqual([
      { name: "Alpha Sans", weights: named("400 Regular") },
      { name: "Charlie Serif", weights: named("400 Regular") },
      { name: "India Sans", weights: named("400 Regular", "700 Bold") },
      { name: "Lima Serif", weights: named("400 Regular") },
    ]);
  });

  it("lists the weights of a family's upright faces, each by the name it goes by", async () => {
    const india = (fields: Partial<FaceFields>, file: string) => put(file, font({ family: "India Sans", ...fields }));
    await india({ style: "Bold", weight: 700 }, "bold.ttf");
    await india({ style: "Regular", typographicStyle: "Semibold", weight: 600 }, "semibold.ttf");
    await india({ weight: 900, style: "Black Italic", italic: true }, "black-italic.ttf");
    await india({ weight: 200, style: "Thin Condensed", width: 3 }, "condensed.ttf");
    await put("Slanted.ttf", font({ family: "Lima Serif", style: "Italic", italic: true }));
    await put("Narrow.ttf", font({ family: "Narrow Sans", weight: 700, width: 3 }));
    await put("Narrower.ttf", font({ family: "Narrow Sans", weight: 400, width: 2 }));
    await put("Wide.ttf", font({ family: "Narrow Sans", weight: 300, width: 6 }));
    expect(await createFolderFonts([folder]).families()).toEqual([
      { name: "India Sans", weights: named("600 Semibold", "700 Bold") },
      { name: "Lima Serif", weights: named("400 Italic") },
      { name: "Narrow Sans", weights: named("700 Bold") },
    ]);
  });

  it("lists a variable font's weights by its instances that change nothing else, and one it can't read by its face", async () => {
    const axes = [
      { tag: "wdth", min: 75, usual: 100, max: 100 },
      { tag: "wght", min: 300, usual: 400, max: 700 },
    ];
    const instances = [
      { name: "Narrow Bold", at: [75, 700] },
      { name: "Fett", at: [100, 700] },
      { name: "Halbfett", at: [100, 600] },
    ];
    const face = { family: "India Sans", style: "Regular", axes, instances };
    await put("India.ttf", font(face));
    await put("Lima.woff", woff({ ...face, family: "Lima Serif", instances: [] }));
    await put("Wide.ttf", font({ ...face, family: "Wide Sans", axes: [axes[0]], instances: [] }));
    const cut = tablesOf({ ...face, family: "Cut Sans" });
    await put("Cut.ttf", sfnt({ ...cut, fvar: cut.fvar.subarray(0, 40) }));
    expect(await createFolderFonts([folder]).families()).toEqual([
      { name: "Cut Sans", weights: named("400 Regular") },
      {
        name: "India Sans",
        weights: { ...named("300 Light", "400 Regular", "500 Medium", "600 Halbfett", "700 Fett"), range: [300, 700] },
      },
      {
        name: "Lima Serif",
        weights: { ...named("300 Light", "400 Regular", "500 Medium", "600 SemiBold", "700 Bold"), range: [300, 700] },
      },
      { name: "Wide Sans", weights: named("400 Regular") },
    ]);
  });

  it("finds the face a browser sets a family's normal text in, by its name in any case", async () => {
    await put("IndiaSans-Bold.ttf", font({ family: "India Sans", postscript: "IndiaSans-Bold", weight: 700 }));
    const regular = await put("IndiaSans-Regular.ttf", font({ family: "India Sans", postscript: "IndiaSans-Regular" }));
    await put("IndiaSans-Italic.ttf", font({ family: "India Sans", postscript: "IndiaSans-Italic", italic: true }));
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
      for (const [n, face] of faces.entries()) await put(`${n}.ttf`, font(face));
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

  it("finds the face for a weight among the upright ones of the family's own width", async () => {
    const face = (weight: number, fields: Partial<FaceFields> = {}) =>
      font({ family: "India Sans", postscript: Object.values({ weight, ...fields }).join(" "), weight, ...fields });
    await put("light.ttf", face(300));
    await put("regular.ttf", face(400));
    await put("condensed.ttf", face(700, { width: 3 }));
    await put("italic.ttf", face(700, { italic: true }));
    const fonts = createFolderFonts([folder]);
    const found = async (weight?: number) => (await fonts.find("India Sans", weight))?.postscriptName;
    expect(await Promise.all([undefined, 100, 300, 350, 400, 700].map(found))).toEqual([
      ...["400", "300", "300", "300", "400", "400"],
    ]);
  });

  it("finds a variable font for every weight it reaches, before a face that comes close", async () => {
    const axes = [{ tag: "wght", min: 300, usual: 400, max: 700 }];
    const variable = await put("variable.ttf", font({ family: "India Sans", axes }));
    const black = await put("black.ttf", font({ family: "India Sans", weight: 900 }));
    const semibold = await put("semibold.ttf", font({ family: "India Sans", weight: 600 }));
    const fonts = createFolderFonts([folder]);
    const found = async (weight: number) => (await fonts.find("India Sans", weight))?.path;
    expect(await Promise.all([100, 550, 650, 800, 1000].map(found))).toEqual([
      ...[variable, variable, variable, black, black],
    ]);
    expect([variable, semibold]).toContain(await found(600));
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
    await put("IndiaSans.ttf", font({ family: "India Sans" }));
    const fonts = createFolderFonts([folder]);
    const names = async () => (await fonts.families()).map(({ name }) => name);
    expect(await names()).toEqual(["India Sans"]);
    await put("LimaSerif.ttf", font({ family: "Lima Serif" }));
    expect(await names()).toEqual(["India Sans"]);
    vi.setSystemTime(Date.now() + 61_000);
    expect(await names()).toEqual(["India Sans", "Lima Serif"]);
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
