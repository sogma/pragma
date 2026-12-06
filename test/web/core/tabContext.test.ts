// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { scopeOfTab } from "../../../web/core/tabContext.ts";
import { listSpace, unlistSpace } from "../support/spaceListing.ts";

describe("the scope a tab is seen in", () => {
  beforeEach(() =>
    listSpace({
      files: ["projects/film/shots.table.html", "projects/film/shots/a.png", "notes/a.png"],
      folders: ["projects", "projects/film", "projects/film/shots", "notes"],
      scopes: ["projects/film"],
    }),
  );
  afterEach(() => unlistSpace());

  it("is the scope a space file or folder sits in, its own folder's included, and the space's outside every scope", () => {
    expect(scopeOfTab({ kind: "table", path: "projects/film/shots.table.html" })).toBe("projects/film");
    expect(scopeOfTab({ kind: "image", path: "projects/film/shots/a.png" })).toBe("projects/film");
    expect(scopeOfTab({ kind: "gallery", path: "projects/film" })).toBe("projects/film");
    expect(scopeOfTab({ kind: "image", path: "notes/a.png" })).toBe("");
    expect(scopeOfTab({ kind: "gallery", path: "" })).toBe("");
    expect(scopeOfTab({ kind: "empty" })).toBeUndefined();
  });

  it("is, for a library's tab, the library's top while no scope of it is known", () => {
    expect(scopeOfTab({ kind: "image", path: "lib:footage/day1/a.png" })).toBe("lib:footage");
    expect(scopeOfTab({ kind: "gallery", path: "lib:footage/day1" })).toBe("lib:footage");
    expect(scopeOfTab({ kind: "gallery", path: "lib:footage" })).toBe("lib:footage");
    expect(scopeOfTab({ kind: "image", path: "lib:renders/a.png" })).toBe("lib:renders");
  });

  it("is, for a library's tab, the scope it sits in by the library's own scopes", async () => {
    const listing = { files: ["day1/a.png", "b.png"], folders: ["day1"], scopes: ["day1"] };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => Response.json(String(url).includes("/libraries/stills/paths") ? listing : [])),
    );
    scopeOfTab({ kind: "image", path: "lib:stills/b.png" });
    await vi.waitFor(() =>
      expect(scopeOfTab({ kind: "image", path: "lib:stills/day1/a.png" })).toBe("lib:stills/day1"),
    );
    expect(scopeOfTab({ kind: "gallery", path: "lib:stills/day1" })).toBe("lib:stills/day1");
    expect(scopeOfTab({ kind: "image", path: "lib:stills/b.png" })).toBe("lib:stills");
    vi.unstubAllGlobals();
  });
});
