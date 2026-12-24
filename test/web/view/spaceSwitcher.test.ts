// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import type { SpaceRef } from "../../../src/protocol/api.ts";
import { type CommandContext, createCommands } from "../../../web/services/commands.ts";
import { type ContextMenuService, createMenus } from "../../../web/services/menus.ts";
import { createSpaceSwitcher } from "../../../web/view/spaceSwitcher.ts";

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const emptyContext: CommandContext = { tab: { kind: "empty" }, pane: undefined };
const current = { id: "spc_current", name: "Current", path: "/spaces/current" };

function setup(list: { spaces: SpaceRef[]; recent: SpaceRef[] } = { spaces: [current], recent: [current] }) {
  const contextMenu = {
    open: vi.fn<ContextMenuService["open"]>(),
    close: vi.fn<ContextMenuService["close"]>(),
    isOpen: vi.fn<ContextMenuService["isOpen"]>(() => false),
    closeOver: () => false,
    pickedFrom: () => undefined,
    dispose: vi.fn(),
  };
  const anchor = document.createElement("button");
  const commands = createCommands();
  const menus = createMenus(commands);
  const switcher = createSpaceSwitcher({
    commands,
    menus,
    contextMenu,
    anchor,
    fetchSpaceList: vi.fn(async () => ({ current, ...list })),
    switchSpace: vi.fn(async () => undefined),
  });
  return { anchor, commands, contextMenu, menus, switcher };
}

describe("spaceSwitcher", () => {
  it("opens the click's menu on a right-click, and a right-click while it is open leaves it open", async () => {
    const { anchor, contextMenu } = setup();
    anchor.click();
    await tick();
    const rightClick = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    anchor.dispatchEvent(rightClick);
    await tick();
    expect(rightClick.defaultPrevented).toBe(true);
    const [clicked, rightClicked] = contextMenu.open.mock.calls.map(([options]) => options);
    expect(rightClicked.anchor).toBe(anchor);
    expect(rightClicked).toEqual(clicked);

    contextMenu.isOpen.mockReturnValue(true);
    anchor.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    await tick();
    expect(contextMenu.open).toHaveBeenCalledTimes(2);
    expect(contextMenu.close).not.toHaveBeenCalled();
  });

  it("opens the same menu at a point for a right-click away from the space name", async () => {
    const { anchor, contextMenu, switcher } = setup();
    anchor.click();
    await tick();
    switcher.openAt({ x: 12, y: 34 });
    await tick();
    const [{ anchor: clickAnchor, ...clicked }, atPoint] = contextMenu.open.mock.calls.map(([options]) => options);
    expect(clickAnchor).toBe(anchor);
    expect(atPoint).toEqual({ ...clicked, at: { x: 12, y: 34 } });
  });

  it("draws the space icon before each space and More…, gray but for the open space's, and Manage Spaces' own", async () => {
    const other = { id: "spc_other", name: "Other", path: "/spaces/other" };
    const unlisted = { id: "spc_unlisted", name: "Unlisted", path: "/spaces/unlisted" };
    const { anchor, commands, contextMenu, menus } = setup({
      spaces: [current, other, unlisted],
      recent: [current, other],
    });
    commands.register({ id: "space.manage", label: "Manage Spaces…", run: vi.fn() });
    anchor.click();
    await tick();
    const [{ menu, arg }] = contextMenu.open.mock.calls.map(([options]) => options);
    const rows = menus.resolve(menu as string, emptyContext, arg);
    const gray = "space-switch-inactive";
    expect(rows.map((row) => [row.label, row.icon, row.entryIcon?.glyph, row.className, row.detail])).toEqual([
      ["Current", true, "space", undefined, undefined],
      ["Other", true, "space", gray, undefined],
      ["More…", true, "space", gray, "1"],
      ["Manage Spaces…", true, undefined, "space-switch-manage", undefined],
    ]);
  });
});
