import { assert, describe, expect, it } from "vitest";
import type { SpaceFS } from "../../src/server/workArea/spaceFS.ts";
import { createViewIndex } from "../../src/server/workArea/viewIndex.ts";
import { workAreas } from "../support/workAreaFixtures.ts";

function revision(files: SpaceFS, path: string) {
  const file = files.stat(path);
  assert(file);
  return file.revision;
}

describe.each(workAreas)("$storage the index of a SpaceFS snapshot", ({ create }) => {
  it("keeps concurrent tag, search and backlink scans separate across a deletion", async () => {
    const area = await create(
      { "Notes/Cast.md": "# Cast", "Notes/Scene.md": "Mara in [[Cast]] #cast/lead" },
      { sandboxIds: ["default", "other"] },
    );
    const before = area.working("other");
    const set = area.begin(area.thread("A", "other"));
    await area.stage(
      { set, turnId: "turn", callId: "remove" },
      [{ kind: "delete", path: "Notes/Scene.md", expected: revision(before, "Notes/Scene.md") }],
      () => {},
    );
    const after = createViewIndex(area.working("other"));
    const scan = async (index: ReturnType<typeof createViewIndex>) => {
      const [tagged, hits, links] = await Promise.all([
        index.tagged(),
        index.search("tag:cast mara"),
        index.backlinks("Notes/Cast.md"),
      ]);
      return [tagged, hits, links].map((rows) => rows.map((row) => row.path));
    };
    const [changed, old, kept, other] = await Promise.all([
      scan(after),
      scan(createViewIndex(before)),
      scan(createViewIndex(area.kept())),
      scan(createViewIndex(area.working())),
    ]);
    expect(after.version).toBeGreaterThan(before.version);
    expect(changed).toEqual([[], [], []]);
    expect(old).toEqual([["Notes/Scene.md"], ["Notes/Scene.md"], ["Notes/Scene.md"]]);
    expect(kept).toEqual(old);
    expect(other).toEqual(old);
    expect(await scan(after)).toEqual(changed);
  });

  it("resolves a review's links against its own changes and the addressed library", async () => {
    const area = await create({
      "Cast.md": "Mara",
      "Scene.md": "Mara in [[Cast]]",
      "lib:refs/Cast.md": "Mara in reference",
    });
    const set = area.begin(area.thread("A"));
    await area.stage(
      { set, turnId: "turn", callId: "edit" },
      [
        {
          kind: "replace",
          path: "Scene.md",
          expected: revision(area.working(), "Scene.md"),
          content: "Mira in [[lib:refs/Cast]] #cast",
        },
      ],
      () => {},
    );
    await area.stage(
      { set: area.begin(area.thread("B")), turnId: "turn", callId: "add" },
      [{ kind: "create", path: "Extra.md", content: "Another [[Cast]] #cast" }],
      () => {},
    );
    const review = createViewIndex(area.reviewView(set));
    const working = createViewIndex(area.working());
    expect(await review.search("tag:cast")).toEqual([
      { path: "Scene.md", line: 1, text: "Mira in [[lib:refs/Cast]] #cast" },
    ]);
    expect(await review.search("mara", { library: "refs" })).toEqual([
      { path: "lib:refs/Cast.md", line: 1, text: "Mara in reference" },
    ]);
    expect(await review.backlinks("lib:refs/Cast.md")).toMatchObject([{ path: "Scene.md" }]);
    expect(await review.backlinks("Cast.md")).toEqual([]);
    expect(await working.backlinks("Cast.md")).toMatchObject([{ path: "Extra.md" }]);
    expect(await createViewIndex(area.kept()).backlinks("Cast.md")).toMatchObject([{ path: "Scene.md" }]);
  });
});
