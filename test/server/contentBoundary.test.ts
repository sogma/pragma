import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(import.meta.dirname, "../../src");
const sources = ["server", "protocol"].flatMap((dir) =>
  readdirSync(path.join(root, dir), { recursive: true, encoding: "utf8" })
    .filter((file) => /\.[cm]?[jt]s$/.test(file))
    .map((file) => ({
      file: `${dir}/${file.split(path.sep).join("/")}`,
      source: readFileSync(path.join(root, dir, file), "utf8"),
    })),
);

// Stores, installation files and physical folder watchers have their own
// roots. A reader of both host and space files gets only its host calls below.
const HOST_ONLY = new Set([
  "protocol/scaffoldSpace.ts",
  "server/builtApp.ts",
  "server/changeFeeds.ts",
  "server/threadStore.ts",
  "server/generationStore.ts",
  "server/gitHandler.ts",
  "server/historyStore.ts",
  "server/jobs.ts",
  "server/modelSupport.ts",
  "server/protocolSpec.ts",
  "server/staticFiles.ts",
  "server/systemFonts.ts",
  "server/thumbnailStore.ts",
  "server/uploadIds.ts",
  "server/version.ts",
  "server/workArea/sandboxStore.ts",
]);
const HOST_CALLS: Record<string, string[]> = {
  "server/canvasPicture.ts": ["existsSync(file)", 'open(file, "r")', "readFile(file)"],
  "server/libraries.ts": ["existsSync(path)"],
  "server/libraryFolders.ts": ["existsSync(record.path)"],
  "server/routes/skills.ts": ["readFile(filePath)"],
  "server/sizePresets.ts": ["statSync(PRAGMA_SIZES, { throwIfNoEntry: false })"],
  "server/spaceLibraries.ts": ["existsSync(candidate.path)", "existsSync(record.path)", "existsSync(record.path)"],
  "server/spaceList.ts": ["existsSync(record.path)"],
};

// Named writes may still reach the disk. Importing the entire module,
// including by require or dynamic import, would bypass that distinction.
const FS_IMPORT =
  /(?:^[ \t]*(?:import|export)\s*([^;"']+?)\s*from|\b(?:import|require)\s*\()\s*["'`](?:node:)?fs(?:\/promises)?["'`]/gm;
const WRITE = /^(?:linkSync|(?:createWriteStream|mkdir|rename|rm|rmdir|unlink|writeFile)(?:Sync)?)\b/;

function directReads(file: string, source: string): string[] {
  const kept = HOST_CALLS[file] ?? [];
  const rest = kept.reduce((text, call) => text.replace(call, ""), source);
  const found: string[] = [];
  for (const [statement, bindings] of source.matchAll(FS_IMPORT)) {
    if (bindings?.startsWith("type ")) continue;
    if (!bindings?.startsWith("{")) {
      found.push(statement);
      continue;
    }
    for (const specifier of bindings.slice(1, -1).split(",")) {
      const name = specifier.trim();
      if (!name || name.startsWith("type ") || WRITE.test(name)) continue;
      const hostRead = kept.some((call) => call.startsWith(`${name}(`));
      if (!hostRead || new RegExp(`(?<![.\\w])${name}\\s*\\(`).test(rest)) found.push(name);
    }
  }
  return found;
}

const ROOT_JOIN =
  /\b(?:join|resolve)\s*\(\s*(?:(?:\w+\.)?(?:spaceRoot|rootDir|libraryDir|libraryRoot|root|dir|filePath|folderPath|dirPath)|library\.path)\s*,/;

describe("space and library reads", () => {
  it("keeps disk reads and folder listings in contentFiles.ts", () => {
    const found = sources
      .filter(({ file }) => file !== "server/contentFiles.ts" && !HOST_ONLY.has(file))
      .flatMap(({ file, source }) => directReads(file, source).map((name) => `${file}: ${name}`));
    expect(found).toEqual([]);
  });

  it("builds disk paths from a content root only inside the resolver", () => {
    const found = sources
      .filter(({ file }) => !HOST_ONLY.has(file) && file !== "server/userSkills.ts")
      .filter(({ file }) => file !== "server/contentFiles.ts" && file !== "server/rootedFiles.ts")
      .filter(({ source }) => ROOT_JOIN.test(source.replace(/^[ \t]*(?:\/\/|\*).*$/gm, "")))
      .map(({ file }) => file);
    expect(found).toEqual([]);
  });
});
