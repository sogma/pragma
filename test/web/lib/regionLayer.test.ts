// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { PICTURE_REGIONS_MAX, type PictureRegion } from "../../../src/protocol/pictureRegions.ts";
import { createRegionLayer, type RegionEditing } from "../../../web/lib/regionLayer.ts";

// Regions kept as a composer keeps them, on a picture shown 200 by 100.
function setUp(start: PictureRegion[] = []) {
  const regions = [...start];
  const editing: RegionEditing = {
    regions: () => regions,
    mentions: () => regions.map((_, index) => `region_${index + 1}`),
    firstNumber: () => 1,
    add: (region) => regions.push(region),
    change: (index, region) => {
      regions[index] = region;
    },
    remove: (index) => regions.splice(index, 1),
  };
  const layer = createRegionLayer(editing, () => undefined);
  document.body.replaceChildren(layer.toggle, layer.element);
  layer.element.getBoundingClientRect = () => ({ left: 0, top: 0, width: 200, height: 100 }) as DOMRect;
  return { regions, layer };
}

// A press at one point and a let go at another, on `target`.
function drag(target: Element, from: [number, number], to: [number, number]): void {
  const at = (type: string, [clientX, clientY]: [number, number]) =>
    target.dispatchEvent(
      new PointerEvent(type, { pointerId: 1, clientX, clientY, button: 0, bubbles: true, cancelable: true }),
    );
  at("pointerdown", from);
  at("pointermove", to);
  at("pointerup", to);
}

const boxOf = (regions: readonly PictureRegion[], index = 0) => regions[index].box.map((value) => +value.toFixed(3));

describe("the region layer", () => {
  it("puts a first region in the middle as Select turns on, and lets go of the selection as it turns off", () => {
    const { regions, layer } = setUp();
    layer.toggle.click();
    expect(layer.toggle.getAttribute("aria-pressed")).toBe("true");
    expect(regions).toEqual([{ box: [0.35, 0.3, 0.3, 0.4] }]);
    expect(layer.element.querySelector(".region-box.is-selected")).not.toBeNull();
    layer.toggle.click();
    expect(regions).toHaveLength(1);
    expect(layer.element.querySelector(".region-box.is-selected")).toBeNull();
  });

  it("draws a region from a drag on the picture, either way round, and takes a click for none", () => {
    const { regions, layer } = setUp([{ box: [0, 0, 0.1, 0.1] }]);
    layer.key("s");
    drag(layer.element, [120, 60], [20, 10]);
    expect(boxOf(regions, 1)).toEqual([0.1, 0.1, 0.5, 0.5]);
    drag(layer.element, [50, 50], [51, 50]);
    expect(regions).toHaveLength(2);
  });

  it("stops drawing at the most regions a picture carries", () => {
    const { regions, layer } = setUp(Array.from({ length: PICTURE_REGIONS_MAX }, () => ({ box: [0, 0, 0.1, 0.1] })));
    layer.key("s");
    drag(layer.element, [20, 10], [120, 60]);
    expect(regions).toHaveLength(PICTURE_REGIONS_MAX);
  });

  it("moves a region by a press inside it, never past an edge", () => {
    const { regions, layer } = setUp([{ label: "Car", box: [0.1, 0.1, 0.5, 0.5] }]);
    drag(layer.element.querySelector(".region-box") as Element, [40, 20], [60, 30]);
    expect(boxOf(regions)).toEqual([0.2, 0.2, 0.5, 0.5]);
    expect(regions[0].label).toBe("Car");
    drag(layer.element.querySelector(".region-box") as Element, [60, 30], [400, 400]);
    expect(boxOf(regions)).toEqual([0.5, 0.5, 0.5, 0.5]);
  });

  it("resizes a region from a corner, the opposite one held", () => {
    const { regions, layer } = setUp([{ box: [0.1, 0.1, 0.5, 0.5] }]);
    drag(layer.element.querySelector(".region-handle-se") as Element, [120, 60], [160, 90]);
    expect(boxOf(regions)).toEqual([0.1, 0.1, 0.7, 0.8]);
    drag(layer.element.querySelector(".region-handle-nw") as Element, [20, 10], [0, 0]);
    expect(boxOf(regions)).toEqual([0, 0, 0.8, 0.9]);
  });

  it("puts a box's label inside it when the picture leaves no room above", () => {
    const { layer } = setUp([{ box: [0.1, 0.1, 0.3, 0.3] }, { box: [0.5, 0.5, 0.3, 0.3] }]);
    layer.key("s");
    const inside = [...layer.element.querySelectorAll(".region-box")].map((box) =>
      box.classList.contains("labels-inside"),
    );
    expect(inside).toEqual([true, false]);
  });

  it("names a region as its label is typed, and removes the one selected", () => {
    const { regions, layer } = setUp([{ box: [0.1, 0.1, 0.5, 0.5] }]);
    const label = layer.element.querySelector(".region-label input") as HTMLInputElement;
    label.value = "Red car";
    label.dispatchEvent(new Event("input"));
    expect(regions[0]).toEqual({ label: "Red car", box: [0.1, 0.1, 0.5, 0.5] });
    label.value = "  ";
    label.dispatchEvent(new Event("input"));
    expect(regions[0]).toEqual({ box: [0.1, 0.1, 0.5, 0.5] });

    expect(layer.key("Delete")).toBe(false);
    drag(layer.element.querySelector(".region-box") as Element, [40, 20], [40, 20]);
    expect(layer.key("Delete")).toBe(true);
    expect(regions).toEqual([]);
  });
});
