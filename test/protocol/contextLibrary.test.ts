import { assert, describe, expect, it, vi } from "vitest";
import {
  CONTEXT_FILE_LIMIT,
  type ContextHost,
  contextScopes,
  createPictureBudget,
  filesNamedBy,
  formatDeclaredPath,
  placeContext,
  prepareContext,
  type RootedPath,
  readContext,
  withPictures,
} from "../../src/protocol/contextLibrary.ts";

function memory(text: Record<string, string>): ContextHost {
  return {
    readText: async (entry) => text[formatDeclaredPath(entry)] ?? { private: true },
    readPicture: async () => undefined,
  };
}

describe("the portable Context library", () => {
  it("reuses one listing across paths without retaining source text, private links or grants", async () => {
    const plan = prepareContext({
      files: ["story/AGENTS.md", "story/Readme.md", "story/plan.md", "story/cast.md", "other/notes.md"],
      folders: ["story", "other"],
      scopes: ["story", "other"],
    });
    const text: Record<string, string> = {
      "space:story/AGENTS.md": "Rules",
      "space:story/Readme.md": "First",
      "space:story/plan.md": "[[cast]] [[plan]] [[cast]] [Other](../other/notes.md)",
      "space:story/cast.md": "Lina",
      "space:other/notes.md": "Outside",
    };
    const host = memory(text);
    const place = placeContext(plan, "STORY/plan.md");
    assert.isDefined(place);
    expect(await contextScopes(host, plan, place)).toEqual(["space:story", "space:other"]);
    const first = await readContext(host, plan, place, { allows: (scope) => scope === "space:other" });
    expect(first.files.map((file) => file.content)).toEqual(["Rules", "First", "Lina", "Outside"]);

    text["space:story/Readme.md"] = "Edited";
    const read = vi.spyOn(host, "readText");
    const again = await readContext(host, plan, place);
    expect(again.files.map((file) => file.content)).toEqual(["Rules", "Edited", "Lina"]);
    expect(read.mock.calls.map(([entry]) => entry.path)).toEqual([
      "story/plan.md",
      "story/AGENTS.md",
      "story/Readme.md",
      "story/cast.md",
    ]);
    delete text["space:story/plan.md"];
    expect(await contextScopes(host, plan, place)).toEqual(["space:story"]);
    const folder = placeContext(plan, "story");
    assert.isDefined(folder);
    expect((await readContext(host, plan, folder)).files.map((file) => file.content)).toEqual(["Rules", "Edited"]);
  });

  it("stops at an ambiguous project README without sending a more distant one", async () => {
    const plan = prepareContext({
      folders: ["a", "a/b"],
      files: ["a/README.md", "a/b/README.md", "a/b/readme.md"],
      scopes: [],
    });
    const place = placeContext(plan, "a/b");
    assert.isDefined(place);
    const host = memory({ "space:a/README.md": "Parent" });
    expect(await readContext(host, plan, place)).toEqual({ files: [], messages: [] });
  });

  it("resolves each screenplay against its own World in first mention order", () => {
    const plan = prepareContext({
      folders: ["a", "a/world", "b", "b/world"],
      files: ["a/world/Lina.md", "a/world/Mara.md", "b/world/Lina.md", "a/scene.fountain", "b/scene.fountain"],
      scopes: ["a", "b"],
      settings: { a: { screenplay: { world: "world/" } }, b: { screenplay: { world: "world/" } } },
    });
    const source = "Mara leaves. Lina follows Mara.\n";
    expect(filesNamedBy(plan, "a/scene.fountain", source)).toEqual(["a/world/Mara.md", "a/world/Lina.md"]);
    expect(filesNamedBy(plan, "b/scene.fountain", source)).toEqual(["b/world/Lina.md"]);
    expect(filesNamedBy(plan, "a/scene.fountain", "Lina walks.\n")).toEqual(["a/world/Lina.md"]);
  });

  it("discovers only images in the sent excerpt, without loading their bytes or cutting a surrogate pair", async () => {
    const plan = prepareContext({
      folders: ["story"],
      files: ["story/README.md"],
      scopes: ["story"],
    });
    const host = memory({
      "space:story/README.md": `${"![](lib:art/a.png)".padEnd(CONTEXT_FILE_LIMIT - 1, " ")}🌕![](lib:art/late/b.png)`,
    });
    host.libraries = new Map([
      [
        "art",
        prepareContext({
          folders: ["late"],
          files: ["a.png", "late/b.png"],
          scopes: ["late"],
        }),
      ],
    ]);
    const picture = vi.spyOn(host, "readPicture");
    const place = placeContext(plan, "story");
    assert.isDefined(place);
    expect(await contextScopes(host, plan, place)).toEqual(["space:story", "lib:art"]);
    const read = await readContext(host, plan, place);
    expect(read.files[0].content.slice(CONTEXT_FILE_LIMIT - 1)).toBe("\n\n(Cut to its first 8,000 characters.)");
    expect(read.messages.map((message) => message.level)).toEqual(["info", "warn"]);
    expect(picture).not.toHaveBeenCalled();
    picture.mockResolvedValue({ mediaType: "image/png", data: "YQ==", bytes: 1 });
    const authorized = await readContext(host, plan, place, { allows: () => true });
    expect(authorized.files[0].pictures).toHaveLength(1);
    const denied = await withPictures(
      host,
      plan,
      { scope: place.scope, allows: () => false },
      authorized.files,
      createPictureBudget(1),
      vi.fn(),
    );
    expect(denied[0]).not.toHaveProperty("pictures");
    expect(picture).toHaveBeenCalledTimes(1);
  });

  it("shares image numbering, deduplication and byte limits with files found later", async () => {
    const plan = prepareContext({
      folders: ["story"],
      files: ["story/README.md", "story/a.png", "story/b.png", "story/c.png", "story/d.png"],
      scopes: [],
    });
    const host = memory({ "space:story/README.md": "![](a.png) ![](b.png)" });
    const picture = vi.fn(async (entry: RootedPath, limit: number) => ({
      mediaType: "image/png" as const,
      data: "YQ==",
      bytes: entry.path === "story/b.png" ? limit + 1 : 1,
    }));
    host.readPicture = picture;
    const place = placeContext(plan, "story");
    assert.isDefined(place);
    const pictures = createPictureBudget(4);
    pictures.bytes = 20 * 1024 * 1024 - 2;
    const read = await readContext(host, plan, place, { pictures });
    expect(read.messages).toEqual([{ level: "warn", text: "Left out /story/b.png: it's over 5 MB." }]);
    const warn = vi.fn();
    await withPictures(
      host,
      plan,
      { scope: "", allows: () => false },
      [{ path: "/story/found.md", content: "![](a.png) ![](c.png) ![](d.png)" }],
      pictures,
      warn,
    );
    expect(picture).toHaveBeenCalledTimes(4);
    expect(pictures.sent.map(({ pin, path }) => [pin, path])).toEqual([
      [4, "/story/a.png"],
      [5, "/story/c.png"],
    ]);
    expect(warn).toHaveBeenCalledWith("Left out /story/d.png: the pictures are full.");
  });
});
