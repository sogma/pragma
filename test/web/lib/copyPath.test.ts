// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://studio.lan:8443/"}
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  COPY_PATH,
  COPY_PRAGMA_URL,
  COPY_SYSTEM_PATH,
  copyPathItem,
  installCopyPath,
} from "../../../web/lib/copyPath.ts";
import { type CommandContext, createCommands } from "../../../web/services/commands.ts";
import { createMenus, type ResolvedMenuItem } from "../../../web/services/menus.ts";

const context: CommandContext = { tab: { kind: "empty" }, pane: undefined };

const clipboard = { writeText: vi.fn(async (_text: string) => undefined) };
Object.defineProperty(navigator, "clipboard", { value: clipboard, configurable: true });

beforeEach(() => {
  clipboard.writeText.mockClear();
});

afterEach(() => vi.unstubAllGlobals());

describe("Copy path in an entry's menu", () => {
  const onDisk = () => vi.fn(async (path: string): Promise<string> => `/home/you/space/${path}`);
  function setup(systemPath = onDisk(), spaceName: () => string | undefined = () => "My Notes") {
    const commands = createCommands();
    const menus = createMenus(commands);
    const installed = installCopyPath({ commands, systemPath, spaceName });
    menus.register("entry", [copyPathItem({ group: "copy" })]);
    const items = (arg: unknown) => menus.resolve("entry", context, arg);
    return { commands, menus, items, installed, systemPath };
  }

  it("is a flyout: the path from the space's folder, and from the system root", async () => {
    const { commands, items, installed, systemPath } = setup();
    const resolved = items({ node: { type: "directory", path: "projects" } });
    expect(resolved.map((item) => [item.label, item.command])).toEqual([["Copy path", undefined]]);
    const [, fromSpace, fromSystem] = resolved[0].submenu ?? [];
    expect([fromSpace.label, fromSystem.label]).toEqual(["from space folder", "from system root"]);

    await commands.run(COPY_PATH, context, fromSpace.arg);
    expect(clipboard.writeText).toHaveBeenLastCalledWith("projects");
    await commands.run(COPY_SYSTEM_PATH, context, fromSystem.arg);
    expect(systemPath).toHaveBeenCalledWith("projects");
    expect(clipboard.writeText).toHaveBeenLastCalledWith("/home/you/space/projects");
    // A tree's empty area names no entry.
    expect(items({ node: null })).toEqual([]);
    installed.dispose();
  });

  it("names a library's entry from the library's folder, by its rooted path", async () => {
    const { commands, items, installed, systemPath } = setup();
    const [flyout] = items({
      root: { library: "personas" },
      node: { type: "file", path: "lib:personas/Lina/tester.png" },
    });
    const [, fromLibrary, fromSystem] = flyout.submenu ?? [];
    expect(fromLibrary.label).toBe("from library folder");

    await commands.run(COPY_PATH, context, fromLibrary.arg);
    expect(clipboard.writeText).toHaveBeenLastCalledWith("lib:personas/Lina/tester.png");
    await commands.run(COPY_SYSTEM_PATH, context, fromSystem.arg);
    expect(systemPath).toHaveBeenCalledWith("lib:personas/Lina/tester.png");
    installed.dispose();
  });

  it("wears no icons unless asked, and then its folder's shape", () => {
    const { menus, items, installed } = setup();
    menus.register("iconed", [copyPathItem({ group: "copy", icons: true })]);
    const icons = (item: ResolvedMenuItem) => [item.icon, item.glyph, item.entryIcon?.glyph];
    const plain = items({ node: { type: "directory", path: "projects" } })[0];
    expect([plain, ...(plain.submenu ?? [])].map(icons)).toEqual([
      [false, undefined, undefined],
      [false, undefined, undefined],
      [false, undefined, undefined],
      [false, undefined, undefined],
    ]);
    const iconed = (arg: unknown) => menus.resolve("iconed", context, arg)[0];
    const inSpace = iconed({ node: { type: "directory", path: "projects" } });
    expect([inSpace, ...(inSpace.submenu ?? [])].map(icons)).toEqual([
      [true, "var(--icon-copy)", undefined],
      [true, "var(--icon-link)", undefined],
      [true, "var(--icon-space)", undefined],
      [true, "var(--icon-hard-drive)", undefined],
    ]);
    const inLibrary = iconed({ root: { library: "personas" }, node: { type: "file", path: "lib:personas/a.png" } });
    expect(inLibrary.submenu?.[1].glyph).toBe("var(--icon-library)");
    installed.dispose();
  });

  it("copies a skill's file from the space's folder, and offers no Pragma link for it", async () => {
    const { commands, items, installed, systemPath } = setup();
    const rows = items({ file: ".agents/skills/review/SKILL.md" })[0].submenu ?? [];
    expect(rows.map((row) => row.label)).toEqual(["from space folder", "from system root"]);
    await commands.run(COPY_PATH, context, rows[0].arg);
    expect(clipboard.writeText).toHaveBeenLastCalledWith(".agents/skills/review/SKILL.md");
    await commands.run(COPY_SYSTEM_PATH, context, rows[1].arg);
    expect(systemPath).toHaveBeenCalledWith(".agents/skills/review/SKILL.md");
    installed.dispose();
  });

  it("copies a user skill's file from the home folder", async () => {
    const { commands, items, installed } = setup();
    const [fromHome] = items({ folder: "user:.agents/skills/outline" })[0].submenu ?? [];
    expect(fromHome.label).toBe("from home folder");
    await commands.run(COPY_PATH, context, fromHome.arg);
    expect(clipboard.writeText).toHaveBeenLastCalledWith("~/.agents/skills/outline");
    installed.dispose();
  });

  it("copies nothing from the system root when the server refuses the path", async () => {
    const systemPath = vi.fn(async (_path: string): Promise<string> => Promise.reject(new Error("No library")));
    const { commands, installed } = setup(systemPath);
    await commands.run(COPY_SYSTEM_PATH, context, { file: "lib:gone/a.md" });
    expect(systemPath).toHaveBeenCalledWith("lib:gone/a.md");
    expect(clipboard.writeText).not.toHaveBeenCalled();
    installed.dispose();
  });

  it.each([
    ["desktop", "pragma://"],
    ["browser", "https://studio.lan:8443/#/"],
  ])("leads with the entry's Pragma link on %s", async (host, prefix) => {
    if (host === "desktop") vi.stubGlobal("pragmaElectron", {});
    const { commands, items, installed } = setup();
    const rows = (arg: unknown) => items(arg)[0].submenu ?? [];
    const file = rows({ node: { type: "file", path: "projects/My Draft.md" } });
    expect(file.map((row) => row.label)).toEqual(["as Pragma URL", "from space folder", "from system root"]);

    await commands.run(COPY_PRAGMA_URL, context, file[0].arg);
    expect(clipboard.writeText).toHaveBeenLastCalledWith(`${prefix}My%20Notes/projects/My%20Draft.md`);
    await commands.run(COPY_PRAGMA_URL, context, rows({ folder: "projects" })[0].arg);
    expect(clipboard.writeText).toHaveBeenLastCalledWith(`${prefix}My%20Notes/projects/`);
    const library = { root: { library: "personas" }, node: { type: "file", path: "lib:personas/Lina/tester.png" } };
    await commands.run(COPY_PRAGMA_URL, context, rows(library)[0].arg);
    expect(clipboard.writeText).toHaveBeenLastCalledWith(`${prefix}My%20Notes/lib:personas/Lina/tester.png`);
    installed.dispose();
  });

  it("offers the link only once the space's name is known", () => {
    let name: string | undefined;
    const { items, installed } = setup(onDisk(), () => name);
    const labels = () => items({ file: "a.md" })[0].submenu?.map((row) => row.label);
    expect(labels()).toEqual(["from space folder", "from system root"]);
    name = "Notes";
    expect(labels()?.[0]).toBe("as Pragma URL");
    installed.dispose();
  });
});
