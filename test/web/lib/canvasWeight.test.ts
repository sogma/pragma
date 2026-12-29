// @vitest-environment jsdom
// The Weight menu's rows and slider, and what its closed picker says.
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_FONT_WEIGHTS, type FontWeights, type TextWeight } from "../../../src/protocol/textWeight.ts";
import { showWeight, thickenWords, weightMenu } from "../../../web/lib/canvasWeight.ts";
import { createPickerButton } from "../../../web/lib/picker.ts";

const PAIR: FontWeights = {
  named: [
    { weight: 400, name: "Book" },
    { weight: 700, name: "Bold" },
  ],
};

// A row as these tests use one.
interface Row {
  label: string;
  font?: string;
  style?: Record<string, string>;
  checked?(): boolean;
  preview?: { show(): void; end(): void };
  run(): void;
}

function open(layer: TextWeight, font: FontWeights = PAIR) {
  const [preview, cancel, change] = [vi.fn(), vi.fn(), vi.fn()];
  const { items, slider } = weightMenu({ layer, font, family: "Golf, sans-serif", preview, cancel, change });
  if (!slider) throw new Error("no slider");
  const rows = items("") as Row[];
  const row = (label: string) => {
    const found = rows.find((each) => each.label === label);
    if (!found) throw new Error(`no ${label}`);
    return found;
  };
  const checked = () => rows.filter((each) => each.checked?.()).map((each) => each.label);
  return { rows, row, slider, checked, preview, cancel, change };
}

describe("the Weight menu", () => {
  it("lists the weights its font has, each set in itself, the one drawn checked", () => {
    const { rows, checked } = open({ weight: 700 });
    expect(rows.map(({ label, font, style }) => [label, font, style])).toEqual([
      ["Book", "Golf, sans-serif", { "font-weight": "400" }],
      ["Bold", "Golf, sans-serif", { "font-weight": "700" }],
    ]);
    expect(checked()).toEqual(["Bold"]);
    expect(open({}).checked()).toEqual(["Book"]);
  });

  it("shows a weight pointed at and saves the one picked, 400 as none", () => {
    const { row, preview, cancel, change } = open({ weight: 700 });
    row("Book").preview?.show();
    expect(preview).toHaveBeenCalledExactlyOnceWith({ weight: undefined });
    row("Book").preview?.end();
    expect(cancel).toHaveBeenCalledOnce();
    expect(change).not.toHaveBeenCalled();
    row("Book").run();
    expect(change).toHaveBeenCalledExactlyOnceWith({ weight: undefined });
    const light = open({});
    light.row("Bold").run();
    expect(light.change).toHaveBeenCalledExactlyOnceWith({ weight: 700 });
  });

  it("changes nothing for the row checked, which may stand for a weight the font lacks", () => {
    const { row, checked, change } = open({ weight: 900 });
    expect(checked()).toEqual(["Bold"]);
    row("Bold").run();
    expect(change).not.toHaveBeenCalled();
  });

  it("gives a weight between the ones a variable font lists a row of its own", () => {
    const { rows, checked, change, row } = open({ weight: 650 }, { ...PAIR, range: [400, 700] });
    expect(rows.map(({ label }) => label)).toEqual(["Book", "650", "Bold"]);
    expect(checked()).toEqual(["650"]);
    row("650").run();
    expect(change).not.toHaveBeenCalled();
    expect(open({ weight: 650 }).rows).toHaveLength(2);
  });
});

describe("its Thicken slider", () => {
  it("stops every half percent up to 3, and at an amount the file sets between them", () => {
    const stops = (thicken?: number) => open({ thicken }).slider.stops.map(({ label }) => label);
    expect(stops()).toEqual(["Off", "0.5%", "1%", "1.5%", "2%", "2.5%", "3%"]);
    expect(stops(1.25)).toEqual(["Off", "0.5%", "1%", "1.25%", "1.5%", "2%", "2.5%", "3%"]);
    expect(stops(8).at(-1)).toBe("8%");
    expect(open({}).slider).toMatchObject({ label: "Thicken", value: "0" });
    expect(open({ thicken: 1.25 }).slider.value).toBe("1.25");
  });

  it("shows a stop passed and saves the one let go on, Off as none", () => {
    const { slider, preview, cancel, change } = open({ weight: 700, thicken: 1 });
    slider.preview?.show("2");
    expect(preview).toHaveBeenCalledExactlyOnceWith({ thicken: 2 });
    slider.preview?.end();
    expect(cancel).toHaveBeenCalledOnce();
    slider.change("2.5");
    slider.change("0");
    expect(change.mock.calls).toEqual([[{ thicken: 2.5 }], [{ thicken: undefined }]]);
  });
});

it("names on its picker the weight drawn and what thickens it", () => {
  const button = createPickerButton("form-input");
  const said = (weight: TextWeight, font = DEFAULT_FONT_WEIGHTS) => {
    showWeight(button, font, weight);
    return [button.textContent, button.getAttribute("aria-label")];
  };
  expect(said({ weight: 600 })).toEqual(["SemiBold", "Weight: SemiBold"]);
  expect(said({ thicken: 1.5 })).toEqual(["Regular +1.5%", "Weight: Regular, thickened 1.5%"]);
  expect(said({ weight: 900 }, PAIR)).toEqual(["Bold", "Weight: Bold"]);
  expect(said({ weight: 650 }, { ...PAIR, range: [400, 700] })).toEqual(["650", "Weight: 650"]);
  expect(thickenWords(1 / 3)).toBe("0.33%");
});
