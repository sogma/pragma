import { describe, expect, it } from "vitest";
import { currentPragmaLink, currentSpaceName, setLinkSpaces } from "../../../web/core/pragmaLinks.ts";

const current = { id: "spc_1", name: "Projects", path: "/notes/Projects", label: "Café" };

describe("the open space's Pragma URLs", () => {
  it("copies the display name and recognizes the label, folder and exact id", () => {
    setLinkSpaces({ current, spaces: [current], recent: [] });
    expect(currentSpaceName()).toBe("Café");
    for (const name of ["CAFE%CC%81", "projects", "spc_1"]) {
      expect(currentPragmaLink(`pragma://${name}/a.md`)).toMatchObject({ path: "a.md" });
    }
    expect(currentPragmaLink("pragma://SPC_1/a.md")).toBeUndefined();
    expect(currentPragmaLink("pragma://Projects/.git/config")).toBeUndefined();
  });

  it("uses the id for namesakes and never turns another space's link into a local path", () => {
    const second = { id: "spc_2", name: "Drafts", path: "/Drafts", label: "café" };
    setLinkSpaces({ current, spaces: [current, second], recent: [] });
    expect(currentSpaceName()).toBe("spc_1");
    expect(currentPragmaLink("pragma://Caf%C3%A9/a.md")).toBeUndefined();
    expect(currentPragmaLink("pragma://spc_1/a.md")).toMatchObject({ path: "a.md" });
    setLinkSpaces({ current, spaces: [current, { ...second, label: "Projects" }], recent: [] });
    expect(currentPragmaLink("pragma://Projects/a.md")).toBeUndefined();
  });

  it("tracks renames and an unregistered space served by folder", () => {
    setLinkSpaces({ current, spaces: [current], recent: [] });
    const renamed = { ...current, label: "New name" };
    setLinkSpaces({ current: renamed, spaces: [renamed], recent: [] });
    expect(currentPragmaLink("pragma://Caf%C3%A9/a.md")).toBeUndefined();
    expect(currentSpaceName()).toBe("New name");
    setLinkSpaces({ current: { path: "/Drafts", name: "Drafts" }, spaces: [], recent: [] });
    expect(currentSpaceName()).toBe("Drafts");
    expect(currentPragmaLink("pragma://Drafts/a.md")).toMatchObject({ path: "a.md" });
  });
});
