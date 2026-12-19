import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { queuePagesLinkingWithin, sitePagePath } from "../../src/server/siteLinks.ts";
import { tempDir } from "../support/isolation.ts";

async function space(files: Record<string, string>): Promise<string> {
  const root = tempDir("pragma-site-links-");
  for (const [relative, content] of Object.entries(files)) {
    const absolute = path.join(root, relative);
    await mkdir(path.dirname(absolute), { recursive: true });
    await writeFile(absolute, content);
  }
  return root;
}

const siteFile = (name: string) => JSON.stringify({ id: `ste_${name}`, slug: name, name });
const queueIn = async (root: string, siteDir: string) =>
  JSON.parse(await readFile(path.join(root, siteDir, "_queue.json"), "utf8").catch(() => "[]"));

describe("a page's path on its site", () => {
  it("is its folders' slugs and its own, a folder's index.md at the folder's and the home page at the root", () => {
    expect(sitePagePath("blog", "blog/index.md")).toBe("/");
    expect(sitePagePath("blog", "blog/Getting Started/index.md")).toBe("/getting-started");
    expect(sitePagePath("blog", "blog/Getting Started/Your First Space.md")).toBe("/getting-started/your-first-space");
    expect(sitePagePath("", "notes/Index.md")).toBe("/notes");
  });
});

describe("a moved folder's pages that link to each other", () => {
  it("are queued, by id or by path, leaving private pages and those linking only outside it", async () => {
    const root = await space({
      "blog/_site.json": siteFile("blog"),
      "blog/about.md": "# About\n",
      "blog/guide/a.md": "---\nid: doc_a\n---\n# A\n\nSee [[b]].\n",
      "blog/guide/b.md": "# B\n\nSee [[../about]].\n",
      "blog/guide/deeper/c.md": "# C\n\nSee [A](../a.md).\n",
      "blog/guide/d.md": "---\nvisibility: private\n---\n# D\n\nSee [[a]].\n",
    });

    await queuePagesLinkingWithin(root, "blog/guide");

    expect(await queueIn(root, "blog")).toEqual([
      { op: "publish", id: "doc_a" },
      { op: "publish", path: "blog/guide/deeper/c.md" },
    ]);
  });

  it("leaves a site that moved whole alone, since its pages keep their paths", async () => {
    const root = await space({
      "moved/_site.json": siteFile("moved"),
      "moved/a.md": "---\nid: doc_a\n---\n# A\n\nSee [[b]].\n",
      "moved/b.md": "---\nid: doc_b\n---\n# B\n",
    });

    await queuePagesLinkingWithin(root, "moved");

    expect(await queueIn(root, "moved")).toEqual([]);
  });
});
