import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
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
