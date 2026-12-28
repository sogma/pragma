// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { setPresets } from "../../../web/core/presets.ts";
import { createLutPicker, type LutChoice } from "../../../web/services/lutPicker.ts";
import { fakeContextMenu } from "../support/fakeContextMenu.ts";

// A space whose preset folder holds one LUT.
function presets(): void {
  setPresets({
    folders: [
      {
        kind: "luts",
        written: "looks/",
        path: "looks",
        luts: [{ kind: "lut", name: "warm.cube", path: "looks/warm.cube" }],
      },
    ],
  });
}

function picker(over: Partial<LutChoice> = {}) {
  const menu = fakeContextMenu();
  const choice = {
    lut: "",
    written: (row: { path: string }) => row.path,
    preview: vi.fn(),
    cancel: vi.fn(),
    pick: vi.fn(),
    ...over,
  };
  return { menu, choice, ...createLutPicker(menu, choice) };
}

afterEach(() => setPresets({ folders: [] }));

describe("the LUT field", () => {
  it("lists the preset folders' files and Pragma's own looks, with a search over both", () => {
    presets();
    const { menu, element } = picker();
    element.click();
    expect(menu.labels()).toEqual(expect.arrayContaining(["None", "warm", "Panchromatic", "Manage Presets"]));
    expect(menu.labels("warm")).toEqual(["warm"]);
    expect(menu.labels("panchromatic")).toEqual(["Panchromatic"]);
  });

  it("tries a look while it is pointed at, and hands on the one picked, or none", () => {
    const { menu, choice, element } = picker({ lut: "panchromatic" });
    expect(element.textContent).toBe("Panchromatic");
    element.click();
    const row = menu.rows().find((each) => each.label === "Panchromatic");
    row?.preview?.show();
    expect(choice.preview).toHaveBeenCalledWith("panchromatic");
    row?.preview?.end();
    expect(choice.cancel).toHaveBeenCalledOnce();
    menu.pick("Panchromatic");
    expect(choice.pick).toHaveBeenLastCalledWith(expect.objectContaining({ path: "panchromatic" }));
    element.click();
    menu.pick("None");
    expect(choice.pick).toHaveBeenLastCalledWith(undefined);
  });

  it("names a file that is gone, which nothing can pick again", () => {
    const { menu, element } = picker({ lut: "looks/gone.cube", missing: true });
    element.click();
    const row = menu.rows().find((each) => each.label === "gone");
    expect(row).toMatchObject({ detail: "Missing" });
    expect(row).not.toHaveProperty("run");
  });
});
