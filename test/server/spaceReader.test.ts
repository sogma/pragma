import { existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { newCanvasHtml } from "../../src/protocol/canvasFile.ts";
import { createSpaceReader, type SpaceReaderOptions } from "../../src/server/spaceReader.ts";
import { tempDir } from "../support/isolation.ts";

// The reads every model surface shares, as the assistant and the agent API take
// them: no read limit, paths relative to the space. A generation's look, with
// its budget, is tested in contextLook.test.ts.

const PRIVATE = "---\nvisibility: private\n---\n\n";

let space: string;
let outside: string;

function write(relative: string, content: string): void {
  const file = path.join(space, ...relative.split("/"));
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content);
}

function reader(options: Partial<SpaceReaderOptions> = {}) {
  return createSpaceReader({
    spaceRoot: space,
    scope: "",
    where: "the space",
    limits: { answer: 20_000, matches: 50, line: 200 },
    ...options,
  });
}

beforeEach(() => {
  space = tempDir("pragma-reader-");
  outside = tempDir("pragma-reader-outside-");
  write("cast/README.md", "---\ndescription: Who is who\n---\n\n# Cast\n");
  write("cast/lina.md", "---\ndescription: The lead\n---\n\n# Lina\n\nCopper hair. [Rory](rory.md)\n");
  write("cast/rory.md", "# Rory\n\nLina's brother.\n");
  write("cast/secret.md", `${PRIVATE}Lina's secret.\n`);
});

it.each([false, true])("shortens chat guidance without changing reader inputs (library access %s)", (access) => {
  const libraries = access ? [{ id: "cast", label: "Cast", dir: outside }] : [];
  const tools = (compactTools: boolean) =>
    reader({ libraries, compactTools, lineRanges: true }).tools.map(({ name, description, input }) => ({
      name,
      description,
      schema: z.toJSONSchema(z.object(input)),
    }));
  const regular = tools(false);
  const compact = tools(true);
  const inputs = (definitions: typeof regular) =>
    JSON.stringify(definitions, (key, value) =>
      key === "description" && typeof value === "string" ? undefined : value,
    );
  expect(inputs(compact)).toBe(inputs(regular));
  expect(JSON.stringify(compact).length).toBeLessThan(JSON.stringify(regular).length);
  const search = compact.find((tool) => tool.name === "search_space_files");
  expect(search?.description).toContain("tag:name");
  expect(search?.description).toMatch(/nested tags/i);
  expect(search?.description).toMatch(/presets/i);
  expect(search?.description.includes("Libraries")).toBe(access);
});

describe("a read with no limit", () => {
  it("offers line bounds only to readers that request them", () => {
    const fields = (options: Partial<SpaceReaderOptions>) =>
      Object.keys(reader(options).tools.find((tool) => tool.name === "read_space_file")?.input ?? {});
    expect(fields({})).toEqual(["path", "section"]);
    expect(fields({ lineRanges: true })).toEqual(["path", "section", "startLine", "endLine"]);
  });

  const look = `# Look\n\n## Lighting\n\n${"Warm light. ".repeat(3000)}\n\n## Camera\n\nWide lenses.\n`;

  it("hands over a long note whole, since a whole new text may be proposed from it", async () => {
    write("look.md", look);
    expect(await reader().read("look.md")).toBe(look);
  });

  it("reads one section of a note by its heading, and names the headings when none matches", async () => {
    write("look.md", look);
    const files = reader();
    expect(await files.read("look.md", "camera")).toBe("## Camera\n\nWide lenses.");
    const missing = await files.read("look.md", "Sound");
    expect(missing).toMatch(/^look\.md has no section "Sound"\. look\.md is 36,\d{3} characters\./);
    expect(missing).toContain("## Lighting (36,");
    expect(missing).toContain("## Camera (23)");
  });
});

describe("a list", () => {
  it("only offers entry positions on paged tools and advances past a line longer than the page", async () => {
    const tool = (listPage?: number) =>
      reader({ limits: { matches: 50, listPage } }).tools.find((each) => each.name === "list_space_files");
    expect(Object.keys(tool()?.input ?? {})).toEqual(["folder"]);
    const paged = tool("cast/lina.md".length);
    expect(Object.keys(paged?.input ?? {})).toEqual(["folder", "from", "inventory"]);
    const first = await paged?.run({});
    expect(await paged?.run({ inventory: false })).toBe(first);
    expect(first).toMatch(/^cast\/lina\.md\n\(Entries 1–1 of 3\..*from 2\.\)$/);
    expect(await paged?.run({ from: 2 })).toMatch(/^cast\/README\.md\n\(Entries 2–2 of 3\..*from 3\.\)$/);
    expect(await paged?.run({ from: 3 })).toBe("cast/rory.md");
    expect(await paged?.run({ from: 4 })).toBe("Past the end of this folder (3 listed).");
  });

  it("uses the answer allowance for inventories while respecting the remaining total", async () => {
    const two = "cast/lina.md\ncast/README.md";
    const files = reader({ limits: { matches: 50, listPage: 12, answer: two.length, total: two.length } });
    const list = files.tools.find((tool) => tool.name === "list_space_files");
    const page = await list?.run({ inventory: true });
    expect(page).toContain(`${two}\n(Entries 1–2 of 3.`);
    expect(page).toContain("from 3, inventory=true");
    expect(await list?.run({ inventory: true, from: 3 })).toBe("The context is full.");
  });

  it("shows each folder ahead of what it holds, with the link to name it by and its description", async () => {
    const linkTo = (spacePath: string, folder: boolean) => `[[${spacePath}${folder ? "/" : ""}]]`;
    const listed = await reader({ folders: true, descriptions: true, linkTo }).list();
    expect(listed.split("\n")).toEqual([
      "cast/ (link [[cast/]]): Who is who",
      "cast/lina.md (link [[cast/lina.md]]): The lead",
      "cast/README.md (link [[cast/README.md]]): Who is who",
      "cast/rory.md (link [[cast/rory.md]])",
    ]);
  });

  it("stops where an answer's limit falls, saying how to see the rest", async () => {
    const listed = await reader({ limits: { answer: 20, matches: 50 } }).list();
    expect(listed).toBe("cast/lina.md\n(The list stops here. List one of its folders to see the rest.)");
  });
});

it("holds each matching line to its limit", async () => {
  write("long.md", `${"word ".repeat(100)}needle ${"word ".repeat(100)}\n`);
  const found = await reader().search("needle");
  expect(found).toMatch(/^long\.md:1: word word .{180,}…$/);
  expect(found.length).toBeLessThan(220);
});

describe("a search", () => {
  it("centers long chat snippets on the matched phrase after folding whitespace", async () => {
    const padding = "  filler\t ".repeat(80);
    write("schedule.md", `---\ntags: [shoot]\n---\n  ${padding}CALL\t  time is 06:45.${padding}\r\n`);
    const found = await reader({ compactTools: true }).search("tag:shoot call\t  TIME");
    expect(found).toMatch(/^schedule\.md:4: …(filler ){12,14}CALL time is 06:45\.( filler){10,13}…$/);
    expect(found.slice("schedule.md:4: ".length).length).toBeLessThanOrEqual(200);
  });

  it("uses the indexed tag location even with a lookalike in inline code", async () => {
    write("credits.md", `Ignore \`#crew\` ${"extras ".repeat(60)}meet #crew/camera at noon.\n`);
    const found = await reader({ compactTools: true }).search("tag:crew");
    expect(found).toMatch(/^credits\.md:1: ….*meet #crew\/camera at noon\.$/);
    expect(found).not.toContain("Ignore");
  });

  it("keeps the original spelling when lowercasing expands characters and never splits emoji", async () => {
    const padding = "🌕".repeat(200);
    write("moon.md", `${"İ".repeat(200)}${padding}LİGHT${padding}\n`);
    const files = reader({ compactTools: true, limits: { matches: 5, line: 25 } });
    const found = await files.search("li\u0307ght");
    expect(found).toMatch(/^moon\.md:1: …(?:🌕){4,5}LİGHT(?:🌕){4,5}…$/);
    expect(found.slice("moon.md:1: ".length).length).toBeLessThanOrEqual(25);
  });

  it("keeps the line budget even when the search phrase exceeds it", async () => {
    const phrase = "lighthouse".repeat(4);
    write("story.md", `${"before ".repeat(10)}${phrase} after\n`);
    const files = reader({ compactTools: true, limits: { matches: 5, line: 12 } });
    expect(await files.search(phrase)).toBe("story.md:1: …lighthouse…");
  });

  it.each([199, 200])("keeps a %i-character match even when the ellipses would crowd it out", async (length) => {
    const phrase = "x".repeat(length);
    write("exact.md", `before ${phrase} after\n`);
    expect(await reader({ compactTools: true }).search(phrase)).toBe(`exact.md:1: ${phrase}`);
  });

  it("says there are more when the matches pass the limit", async () => {
    write("many.md", "needle\n".repeat(60));
    const found = (await reader().search("needle")).split("\n");
    expect(found).toHaveLength(51);
    expect(found[49]).toBe("many.md:50: needle");
    expect(found[50]).toBe("(There are more. Search for something narrower to see them.)");
  });

  it("counts each grouped hit toward the match and character limits", async () => {
    write("many.md", "needle\nskipped\nneedle\nneedle\n");
    const firstTwo = "many.md:1: needle\n  3: needle";
    const byCount = reader({ compactTools: true, limits: { matches: 2 } });
    const byLength = reader({ compactTools: true, limits: { matches: 50, answer: firstTwo.length } });
    expect(await byCount.search("needle")).toBe(
      `${firstTwo}\n(There are more. Search for something narrower to see them.)`,
    );
    expect(await byLength.search("needle")).toBe(
      `${firstTwo}\n(The matches stop here. Search for something narrower to see the rest.)`,
    );
  });

  it("groups property tags and inline declarations without combining files with the same name", async () => {
    write("a/cast.md", "---\ntags: [crew, crew/art]\n---\n\nThe #crew/camera list\n");
    write("b/cast.md", "New #crew members\n");
    const files = reader({ compactTools: true, linkTo: (address) => `[[${address}]]` });
    expect((await files.search("tag:crew")).split("\n")).toEqual([
      "a/cast.md (link [[a/cast.md]]): tagged crew",
      "  tagged crew/art",
      "  5: The #crew/camera list",
      "b/cast.md:1 (link [[b/cast.md]]): New #crew members",
    ]);
  });

  it("keeps the files carrying a tag: term's tag, and gives where each writes it for tags alone", async () => {
    write("moths/a.md", "---\ntags: [Moth]\n---\n\nThe #moth/luna lamp\n");
    write("moths/b.md", "A moth lamp, untagged\n");
    write("moths/secret.md", `${PRIVATE}A #moth lamp\n`);
    const files = reader();
    expect(await files.search("tag:moth")).toBe("moths/a.md: tagged Moth\nmoths/a.md:5: The #moth/luna lamp");
    expect(await files.search("tag:moth/luna lamp")).toBe("moths/a.md:5: The #moth/luna lamp");
    expect(await files.search("tag:moth lantern")).toBe('Nothing in the space matches "tag:moth lantern".');
  });

  it("leaves presets out unless the folder searched is theirs", async () => {
    write("_presets.json", '{ "templates": ["presets/templates/"] }\n');
    write("presets/templates/Meeting.md", "Attendees:\n");
    write("meetings/monday.md", "Attendees: Lina\n");
    const files = reader();
    expect(await files.search("attendees")).toBe("meetings/monday.md:1: Attendees: Lina");
    expect(await files.search("attendees", "presets/templates")).toBe("presets/templates/Meeting.md:1: Attendees:");
  });
});

describe("passage search", () => {
  it("omits redundant section anchors only in chat, including on possible references", async () => {
    for (let i = 0; i < 7; i++) write(`lab/${i}.md`, "## First steps\nCopper.\n");
    write("lab/index.md", "## Further reading\nSet aside the copper design. [Original](0.md)\n");
    const regular = reader();
    const chat = reader({ compactTools: true });
    const search = (files: ReturnType<typeof reader>) =>
      files.tools.find((tool) => tool.name === "search_space_passages")?.run({ query: "copper", folder: "lab" });
    const full = await search(regular);
    expect(full).toContain('lab/0.md:1 › First steps (section "first-steps")');
    expect(full).toContain('› Further reading (section "further-reading") (possible reference to lab/0.md)');
    expect(await search(chat)).toBe(full?.replaceAll(/ \(section "[^"]+"\)/g, ""));
    expect(await chat.passagesOf("copper", "lab")).toEqual(await regular.passagesOf("copper", "lab"));
    expect(await chat.read("lab/0.md", "First steps")).toBe("## First steps\nCopper.");
  });

  it("keeps anchors when a repeated, shortened or fragment-bearing heading cannot retrieve the hit", async () => {
    write("lab/repeat.md", "## Light\nWrong section.\n## Light\nCopper lamp.\n");
    write("lab/short.md", `## Long${".".repeat(160)}title\nCopper plate.\n`);
    write("lab/hash.md", "## Examples\nWrong section.\n## C# examples\nCopper wire.\n");
    const files = reader({ compactTools: true });
    const tool = files.tools.find((each) => each.name === "search_space_passages");
    const found = await tool?.run({ query: "copper", folder: "lab" });
    expect(found).toContain('› Light (section "light-1"): Copper lamp.');
    expect(found).toContain('… (section "longtitle"): Copper plate.');
    expect(found).toContain('› C# examples (section "c-examples"): Copper wire.');
    expect(await files.read("lab/repeat.md", "light-1")).toBe("## Light\nCopper lamp.");
    expect(await files.read("lab/short.md", "longtitle")).toContain("Copper plate.");
    expect(await files.read("lab/hash.md", "c-examples")).toBe("## C# examples\nCopper wire.");
  });

  it("derives scores and possible references only from notes the search may use", async () => {
    for (let i = 0; i < 7; i++) write(`lab/${i}.md`, "copper");
    write("lab/index.md", "Set aside the copper design. [Original](0.md)");
    const files = reader({ scope: "lab", withheld: "lab/source.md" });
    const initial = await files.passagesOf("copper");
    expect(initial?.references).toMatchObject([{ path: "lab/index.md", linksTo: "lab/0.md" }]);
    write("lab/source.md", "copper");
    if (!existsSync(path.join(space, "lab/0.MD"))) write("lab/0.MD", `${PRIVATE}copper`);
    write("lab/.drafts/test.md", "copper");
    write("lab/private.md", `${PRIVATE}copper\n[Original](0.md)`);
    write("lab/malformed.md", "---\nbad: [\n---\ncopper");
    write("lab/notes.fountain", "copper");
    write("lab/binary.md", "copper\0");
    write("_presets.json", '{ "templates": ["lab/templates/"] }');
    write("lab/templates/proposal.md", "copper");
    writeFileSync(path.join(outside, "other.md"), "copper");
    symlinkSync(outside, path.join(space, "lab", "external"));
    expect(await files.passagesOf("copper")).toEqual(initial);
    expect(await files.passagesOf("copper", "external")).toBeUndefined();
    expect(await files.passagesOf("copper", "/cast")).toBeUndefined();
    expect(await files.passagesOf("copper", "templates")).toEqual({
      folder: "lab/templates",
      matches: [],
      references: [],
    });
  });

  it("keeps the section readable when its heading includes a fragment and spends only the available budget", async () => {
    write("cast/notes.md", "# Notes\n\n## C# examples\nCompass needle.\n");
    const files = reader({ limits: { matches: 1, total: 140 } });
    const tool = files.tools.find((each) => each.name === "search_space_passages");
    const result = await tool?.run({ query: "compass", folder: "CAST" });
    expect(result).toContain('cast/notes.md:3 › C# examples (section "c-examples")');
    expect(await reader().read("cast/notes.md", "c-examples")).toContain("Compass needle");
    expect(await tool?.run({ query: "compass" })).toBe("The context is full.");
  });
});

describe("what a read admits", () => {
  it("reads only what the tree lists where only the listed are read", async () => {
    write("_tags.json", '{"tags": {}}\n');
    expect(await reader({ listedOnly: true }).read("_tags.json")).toBe("There's no file at _tags.json in the space.");
    expect(await reader().read("_tags.json")).toBe('{"tags": {}}\n');
  });

  it("answers a private file as a missing one, and tells whoever started the reads", async () => {
    const files = reader();
    expect(await files.read("cast/secret.md")).toBe("There's no file at cast/secret.md in the space.");
    expect(files.trace.messages).toEqual([{ level: "warn", text: "Left out cast/secret.md: it's private." }]);
  });

  it("keeps a private canvas out of a list, a search and a read", async () => {
    const board = (visibility: string, canvasPath: string) =>
      write(
        canvasPath,
        newCanvasHtml(
          {
            metadata: [{ key: "visibility", values: [visibility] }],
            width: 4,
            height: 4,
            layers: [{ name: "Lina's mask", src: "mask.png", x: 0, y: 0, opacity: 1 }],
          },
          canvasPath,
        ),
      );
    board("private", "cast/board.canvas.html");
    board("public", "cast/open.canvas.html");
    const files = reader();
    const listed = await files.list("cast");
    expect(listed).toContain("open.canvas.html");
    expect(listed).not.toContain("board.canvas.html");
    const found = await files.search("mask", "cast");
    expect(found).toContain("open.canvas.html");
    expect(found).not.toContain("board.canvas.html");
    expect(await files.read("cast/board.canvas.html")).toBe("There's no file at cast/board.canvas.html in the space.");
    expect(files.trace.messages).toContainEqual({
      level: "warn",
      text: "Left out cast/board.canvas.html: it's private.",
    });
  });

  it("follows no link out of the space, lists no hidden folder and climbs out of nothing", async () => {
    writeFileSync(path.join(outside, "secret.md"), "outside words\n");
    symlinkSync(outside, path.join(space, "outdir"));
    symlinkSync(path.join(outside, "secret.md"), path.join(space, "out.md"));
    write(".git/config", "url = https://plum-token@example.com\n");
    const files = reader();
    for (const written of ["outdir/secret.md", "out.md", ".git/config", "../secret.md"]) {
      expect(await files.read(written)).toBe(`There's no file at ${written} in the space.`);
    }
    expect(await files.list("outdir")).toBe("There's no folder at outdir in the space.");
    expect(await files.list(".git")).toBe("There's no folder at .git in the space.");
  });

  it("matches a path written another way: from the root, or in other letter case", async () => {
    const files = reader();
    expect(await files.read("/cast/rory.md")).toBe("# Rory\n\nLina's brother.\n");
    expect(await files.read("./cast/../cast/RORY.md")).toBe("# Rory\n\nLina's brother.\n");
  });
});

it("names a file's links, each with the link to name it by, and none it may not show", async () => {
  write("cast/notes.md", "[Lina](lina.md) and [the secret](secret.md)\n");
  const linkTo = (spacePath: string) => `[[${spacePath}]]`;
  expect(await reader({ linkTo }).links("cast/notes.md")).toBe("Links to:\ncast/lina.md (link [[cast/lina.md]])");
});

it("names the notes embedding an image, and none it may not show", async () => {
  write("cast/lina.png", "png");
  write("cast/wall.md", "![Lina](lina.png)\n");
  write("cast/hidden.md", `${PRIVATE}![Lina](lina.png)\n`);
  expect(await reader().links("cast/lina.png")).toBe("Linked from:\ncast/wall.md");
});

// A library the assistant may read, by its address: the same reads, inside
// the library's own folder, and only one the reader was handed.
describe("a library", () => {
  let library: string;
  const footage = () => [{ id: "footage", label: "Footage", dir: library }];
  const put = (relative: string, content: string) => {
    const file = path.join(library, ...relative.split("/"));
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, content);
  };

  beforeEach(() => {
    library = tempDir("pragma-reader-library-");
    put("day 1/notes.md", "# Day one\n\nThe tunnel shot. [Kit](kit.md)\n");
    put("day 1/kit.md", "# Kit\n");
    put("day 1/Tunnel wide.png", "");
    put("day 1/secret.md", `${PRIVATE}The tunnel location.\n`);
    put(".cache/tunnel.png", "");
  });

  it("lists it by its address, each entry with the link to name it by, and no private or hidden one", async () => {
    const linkTo = (address: string, folder: boolean) => `[[${address}${folder ? "/" : ""}]]`;
    expect(await reader({ libraries: footage(), folders: true, linkTo }).list("lib:footage/")).toBe(
      [
        "lib:footage/day 1/ (link [[lib:footage/day 1/]])",
        "lib:footage/day 1/kit.md (link [[lib:footage/day 1/kit.md]])",
        "lib:footage/day 1/notes.md (link [[lib:footage/day 1/notes.md]])",
        "lib:footage/day 1/Tunnel wide.png (link [[lib:footage/day 1/Tunnel wide.png]])",
      ].join("\n"),
    );
  });

  it("finds entries by name as well as text, and nothing in a private note", async () => {
    expect(await reader({ libraries: footage() }).search("tunnel", "lib:footage")).toBe(
      ["lib:footage/day 1/notes.md:3: The tunnel shot. [Kit](kit.md)", "lib:footage/day 1/Tunnel wide.png"].join("\n"),
    );
  });

  it("groups library text matches under a filename hit and keeps the folder distinct", async () => {
    put("shot/shot.md", "Shot one\nCut.\nShot two\n");
    const files = reader({
      libraries: footage(),
      compactTools: true,
      linkTo: (address, folder) => `[[${address}${folder ? "/" : ""}]]`,
    });
    expect((await files.search("shot", "lib:footage")).split("\n")).toEqual([
      "lib:footage/day 1/notes.md:3 (link [[lib:footage/day 1/notes.md]]): The tunnel shot. [Kit](kit.md)",
      "lib:footage/shot/ (link [[lib:footage/shot/]])",
      "lib:footage/shot/shot.md (link [[lib:footage/shot/shot.md]])",
      "  1: Shot one",
      "  3: Shot two",
    ]);
  });

  it("checks visibility and reads content in the same root when two notes share a path", async () => {
    write("day 1/notes.md", `${PRIVATE}The tunnel draft.\n`);
    write("day 1/secret.md", "The tunnel entrance.\n");
    const files = reader({ libraries: footage() });
    expect(await files.list("day 1")).toBe("day 1/secret.md");
    expect(await files.search("tunnel", "day 1")).toBe("day 1/secret.md:1: The tunnel entrance.");
    expect(await files.search("tunnel", "lib:footage/day 1")).toContain(
      "lib:footage/day 1/notes.md:3: The tunnel shot.",
    );
    expect(await files.read("lib:footage/DAY 1/NOTES.md")).toBe("# Day one\n\nThe tunnel shot. [Kit](kit.md)\n");
    expect(await files.read("lib:footage/day 1/secret.md")).toBe(
      "There's no file at lib:footage/day 1/secret.md in the space.",
    );
  });

  it("leaves out a folder of it the space lists as presets, unless that is the folder searched", async () => {
    write("_presets.json", '{ "templates": ["lib:footage/day 1/"] }\n');
    const files = reader({ libraries: footage() });
    expect(await files.search("tunnel", "lib:footage")).toBe('Nothing in lib:footage/ matches "tunnel".');
    expect(await files.search("tunnel", "lib:footage/day 1")).toBe(
      ["lib:footage/day 1/notes.md:3: The tunnel shot. [Kit](kit.md)", "lib:footage/day 1/Tunnel wide.png"].join("\n"),
    );
  });

  it("reads a note by its address, and a private one as missing", async () => {
    const files = reader({ libraries: footage() });
    expect(await files.read("lib:footage/day 1/notes.md")).toBe("# Day one\n\nThe tunnel shot. [Kit](kit.md)\n");
    expect(await files.read("lib:footage/DAY 1/NOTES.md")).toBe("# Day one\n\nThe tunnel shot. [Kit](kit.md)\n");
    expect(await files.read("lib:footage/day 1/secret.md")).toBe(
      "There's no file at lib:footage/day 1/secret.md in the space.",
    );
    expect(files.trace.messages).toContainEqual({
      level: "warn",
      text: "Left out lib:footage/day 1/secret.md: it's private.",
    });
    expect(await files.read("lib:footage/.cache/tunnel.png")).toBe(
      "There's no file at lib:footage/.cache/tunnel.png in the space.",
    );
  });

  it("names a note's links inside its library", async () => {
    expect(await reader({ libraries: footage() }).links("lib:footage/day 1/notes.md")).toBe(
      "Links to:\nlib:footage/day 1/kit.md",
    );
  });

  it("reaches no library it wasn't handed, and offers no folder to search without one", async () => {
    expect(await reader().read("lib:footage/day 1/notes.md")).toBe(
      "There's no file at lib:footage/day 1/notes.md in the space.",
    );
    expect(await reader().list("lib:footage/")).toBe("There's no folder at lib:footage/ in the space.");
    const searchTool = reader().tools.find((tool) => tool.name === "search_space_files");
    expect(Object.keys(searchTool?.input ?? {})).toEqual(["query"]);
    const withLibrary = reader({ libraries: footage() }).tools.find((tool) => tool.name === "search_space_files");
    expect(Object.keys(withLibrary?.input ?? {})).toEqual(["query", "folder"]);
  });
});
