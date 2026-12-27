import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { credentialStore } from "../../../src/config/credentials.ts";
import { loadGlobalConfig, saveGlobalConfig } from "../../../src/config/loadConfig.ts";
import { createSpaceApiRoutes } from "../../../src/server/routes.ts";
import { isolateConfig, tempSpace } from "../../support/isolation.ts";

let root: string;

beforeEach(() => {
  isolateConfig();
  root = tempSpace();
});

describe("concurrent space requests", () => {
  it.each([
    { editorSandbox: true, other: "note.md" },
    { editorSandbox: false, other: "note.md" },
    { editorSandbox: false, other: "Note.md" },
  ])("allows only one move to note.md and $other (sandbox $editorSandbox)", async ({ editorSandbox, other }) => {
    const app = createSpaceApiRoutes(root, undefined, { ownMachine: true, editorSandbox });
    const sources = ["Alpha.md", "Beta.md"];
    const destinations = ["note.md", other];
    const moves = sources.map((from, index) => {
      writeFileSync(path.join(root, from), from);
      return app.request("/api/space/move", {
        method: "POST",
        body: JSON.stringify({ from, to: destinations[index] }),
      });
    });
    const replies = await Promise.all(moves);
    expect(replies.map((reply) => reply.status).sort()).toEqual([200, 409]);
    const winner = replies.findIndex((reply) => reply.ok);
    const loser = 1 - winner;
    expect(await replies[loser].json()).toMatchObject({
      taken: { name: destinations[winner], type: "file" },
      free: destinations[loser].replace(".md", " 2.md"),
    });
    expect(readFileSync(path.join(root, destinations[winner]), "utf8")).toBe(sources[winner]);
    expect(existsSync(path.join(root, sources[winner]))).toBe(false);
    expect(readFileSync(path.join(root, sources[loser]), "utf8")).toBe(sources[loser]);
  });

  it("retains both bookmark groups added in one clock tick", async () => {
    const app = createSpaceApiRoutes(root, undefined, { ownMachine: true });
    const now = vi.spyOn(Date, "now").mockReturnValue(Date.now());
    onTestFinished(() => now.mockRestore());
    const url = "/api/space/bookmarks";
    const replies = await Promise.all(
      ["One", "Two"].map((addGroup) =>
        app.request(url, { method: "POST", body: JSON.stringify({ addGroup, parent: [] }) }),
      ),
    );
    expect(replies.map((reply) => reply.status)).toEqual([200, 200]);
    expect(await (await app.request(url)).json()).toEqual({
      bookmarks: expect.arrayContaining([
        { group: "One", bookmarks: [] },
        { group: "Two", bookmarks: [] },
      ]),
    });
  });
});

describe("a site's published notes", () => {
  const page = (id: string, body: string) => `---\nid: ${id}\n---\n\n${body}\n`;
  const queue = () => JSON.parse(readFileSync(path.join(root, "site/_queue.json"), "utf8"));

  async function site(notes: Record<string, string>) {
    const baseURL = "https://publisher.invalid/v1";
    saveGlobalConfig({ ...loadGlobalConfig(), publishers: [{ id: "stand-in", kind: "sogma", baseURL }] });
    const secrets = { key: "key" };
    await credentialStore().set(
      { kind: "publisher-keys", id: "stand-in" },
      { absent: true },
      { endpoint: baseURL, secrets },
    );
    mkdirSync(path.join(root, "site/posts"), { recursive: true });
    const settings = { id: "ste_1", slug: "site", name: "Site", publisherId: "stand-in" };
    writeFileSync(path.join(root, "site/_site.json"), JSON.stringify(settings));
    for (const [name, content] of Object.entries(notes)) writeFileSync(path.join(root, "site", name), content);
    const app = createSpaceApiRoutes(root, undefined, { ownMachine: true });
    return (action: string, body: object) =>
      app.request(`/api/space/${action}`, { method: "POST", body: JSON.stringify(body) });
  }

  it("come off the site with the folder deleted, and one the service refuses stays queued and counted", async () => {
    const post = await site({ "posts/a.md": page("doc_a", "# A"), "posts/b.md": page("doc_b", "# B") });
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      asked.push(`${init?.method} ${url}`);
      return new Response(null, { status: url.endsWith("doc_a") ? 204 : 500 });
    });
    onTestFinished(() => void vi.unstubAllGlobals());

    const reply = await post("delete", { path: "site/posts", trash: true });
    expect(await reply.json()).toMatchObject({ path: "site/posts", pendingUnpublish: 1 });
    expect(asked.sort()).toEqual([
      "DELETE https://publisher.invalid/v1/documents/doc_a",
      "DELETE https://publisher.invalid/v1/documents/doc_b",
    ]);
    expect(queue()).toEqual([{ op: "delete", id: "doc_b" }]);
  });

  it("are queued to publish again when a move rewrites a link in them", async () => {
    const post = await site({
      "linking.md": page("doc_linking", "See [[moved]]."),
      "alone.md": page("doc_alone", "No link."),
      "moved.md": "# Never published\n",
    });
    const reply = await post("move", { from: "site/moved.md", to: "site/posts/moved.md" });
    expect(await reply.json()).toMatchObject({ rewritten: ["site/linking.md"] });
    expect(queue()).toContainEqual({ op: "publish", id: "doc_linking" });
    expect(queue()).not.toContainEqual({ op: "publish", id: "doc_alone" });
  });
});
