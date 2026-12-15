import { mkdirSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, expect, it } from "vitest";
import { newCanvasHtml } from "../../src/protocol/canvasFile.ts";
import { isVisible, visiblePaths } from "../../src/server/agentSurface.ts";
import { tempDir } from "../support/isolation.ts";

// What the agent API will read has to be exactly what it lists: a file the
// per-path check admits but the listing hides would be a disclosure, and one
// it refuses but the listing shows would be a document no caller can open.

let space: string;
let outside: string;

function write(relative: string, content = "text\n"): void {
  const file = path.join(space, ...relative.split("/"));
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content);
}

// Every file on disk under `dir`, links included but never followed.
function onDisk(dir: string, prefix = ""): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    return entry.isDirectory() ? onDisk(path.join(dir, entry.name), relative) : [relative];
  });
}

beforeEach(() => {
  space = tempDir("pragma-surface-");
  outside = tempDir("pragma-surface-outside-");
  write("a.md", "# A\n");
  write("notes/b.md");
  write("notes/deep/c.fountain", "INT. HOUSE - DAY\n");
  write("notes/.hidden.md");
  write("img.png");
  write("paper.pdf", "%PDF-1.4\n");
  write("_tags.json", "{}\n");
  write("script.py");
  write(".trash/old.md");
  write(".git/config");
  write("secret.md", "---\nvisibility: private\n---\n\nsecret\n");
  write("broken.md", "---\ntitle: Chapter 1: The Start\n---\n\nbroken\n");
  write(
    "cast.table.html",
    '<html data-format="table"><body><dl data-role="metadata"><dt>visibility</dt><dd>private</dd></dl></body></html>',
  );
  const canvas = (visibility: string) =>
    newCanvasHtml(
      { metadata: [{ key: "visibility", values: [visibility] }], width: 4, height: 4, layers: [] },
      "c.canvas.html",
    );
  write("open.canvas.html", canvas("public"));
  write("hidden.canvas.html", canvas("private"));
  writeFileSync(path.join(outside, "x.md"), "outside\n");
  symlinkSync(path.join(space, "a.md"), path.join(space, "alias.md"));
  symlinkSync(outside, path.join(space, "outdir"));
});

it("admits by path exactly the files the listing holds", async () => {
  const candidates = [...onDisk(space), "outdir/x.md", "./a.md", "notes//b.md", "../a.md"];
  const admitted: string[] = [];
  for (const candidate of candidates) if (await isVisible(space, candidate)) admitted.push(candidate);
  expect(admitted.sort()).toEqual((await visiblePaths(space)).sort());
  expect(admitted.sort()).toEqual([
    "a.md",
    "img.png",
    "notes/b.md",
    "notes/deep/c.fountain",
    "open.canvas.html",
    "paper.pdf",
  ]);
});
