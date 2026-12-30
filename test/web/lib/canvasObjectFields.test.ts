// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_LIGHT } from "../../../src/protocol/canvasObject.ts";
import {
  createObjectFields,
  lightAt,
  NEW_GROUND_SHADOW,
  type ObjectFieldValues,
  spotOf,
} from "../../../web/lib/canvasObjectFields.ts";
import { LOGO_COLORS } from "../../../web/lib/logoColors.ts";
import { fakeContextMenu } from "../support/fakeContextMenu.ts";

afterEach(() => document.body.replaceChildren());

const VALUES: ObjectFieldValues = {
  view: { turn: -32, tilt: 14, lens: 50 },
  light: DEFAULT_LIGHT,
  global: true,
  groundShadow: { amount: 60, softness: 20 },
};

function setup(values = VALUES, editable = true) {
  const contextMenu = fakeContextMenu();
  const calls = { preview: vi.fn(), change: vi.fn(), cancel: vi.fn(), useGlobal: vi.fn() };
  const fields = createObjectFields({ kind: "object", contextMenu, ...calls });
  document.body.append(...fields.elements);
  fields.show(values, editable);
  const find = <T extends HTMLElement>(name: string) => document.querySelector<T>(`[aria-label="${name}"]`) as T;
  const enter = (name: string, value: string) => {
    const field = document.querySelector<HTMLInputElement>(`input[aria-label="${name}"]`) as HTMLInputElement;
    field.focus();
    field.value = value;
    field.dispatchEvent(new Event("input", { bubbles: true }));
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  };
  return { fields, contextMenu, find, enter, ...calls };
}

describe("where a light stands on its ball", () => {
  it("comes back from the ball as it went on", () => {
    for (const right of [-90, -40, 0, 25, 90])
      for (const up of [-60, 0, 45]) expect(lightAt(...at({ right, up }))).toEqual({ right, up });
  });

  it("is held at the rim for a pointer beyond it", () => {
    expect(lightAt(5, 0.5)).toEqual({ right: 90, up: 0 });
    expect(lightAt(0.5, -5)).toEqual({ right: 0, up: 90 });
  });

  const at = (light: { right: number; up: number }): [number, number] => {
    const { x, y } = spotOf(light);
    return [x, y];
  };
});

describe("the fields", () => {
  it("centers the angles, light multipliers and model shine, leaving the lens and shadow amounts absolute", () => {
    setup();
    const centered = [...document.querySelectorAll(".number-box.centered input[type=range]")];
    expect(centered.map((input) => input.getAttribute("aria-label"))).toEqual([
      "Turn",
      "Tilt",
      "Roll",
      "Key light",
      "Fill light",
      "Shine",
    ]);
  });

  it("previews and commits model shine on either side of zero and resets to the model's own materials", () => {
    const { change, preview, enter } = setup();
    const track = document.querySelector('input[type=range][aria-label="Shine"]') as HTMLInputElement;
    expect([track.min, track.max, track.value]).toEqual(["-100", "100", "0"]);
    track.value = "-75";
    track.dispatchEvent(new Event("input"));
    expect(preview).toHaveBeenCalledExactlyOnceWith({ shine: -75 });
    expect(change).not.toHaveBeenCalled();
    track.dispatchEvent(new Event("change"));
    expect(change).toHaveBeenCalledExactlyOnceWith({ shine: -75 });
    enter("Shine", "120");
    expect(change).toHaveBeenLastCalledWith({ shine: 100 });
    track.dispatchEvent(new MouseEvent("dblclick"));
    expect(change).toHaveBeenLastCalledWith({ shine: undefined });
    expect(track.value).toBe("0");
  });

  it("shows one rotation on the track and keeps turning past its end on a label drag", () => {
    const { preview, change } = setup({ ...VALUES, view: { ...VALUES.view, turn: 180 } });
    const track = document.querySelector('input[type=range][aria-label="Turn"]') as HTMLInputElement;
    expect([track.min, track.max, track.value]).toEqual(["-180", "180", "180"]);
    const mark = document.querySelector('.field-mark[data-tooltip="Turn"]') as HTMLElement;
    mark.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 1, clientX: 10 }));
    mark.dispatchEvent(new PointerEvent("pointermove", { pointerId: 1, clientX: 18 }));
    const next = { view: { ...VALUES.view, turn: -176 } };
    expect(track.value).toBe("-176");
    expect(preview).toHaveBeenCalledWith(next);
    expect(change).not.toHaveBeenCalled();
    mark.dispatchEvent(new PointerEvent("pointerup", { pointerId: 1 }));
    expect(change).toHaveBeenCalledExactlyOnceWith(next);
  });

  it("changes one value of the view and keeps the others", () => {
    const { enter, change } = setup();
    enter("Turn", "200");
    expect(change).toHaveBeenLastCalledWith({ view: { turn: -160, tilt: 14, lens: 50 } });
    enter("Tilt", "30");
    expect(change).toHaveBeenLastCalledWith({ view: { turn: -32, tilt: 30, lens: 50 } });
    enter("Roll", "190");
    expect(change).toHaveBeenLastCalledWith({ view: { turn: -32, tilt: 14, lens: 50, roll: -170 } });
  });

  it("gives the key and the fill a color of their own, or none, each on its slider's line", () => {
    const pick = (name: string) =>
      document.querySelector<HTMLElement>(`.color-picker-swatch[aria-label="${name}"]`)?.click();
    const { find, change, fields } = setup();
    find("Key light color: none").click();
    pick("Red");
    expect(change).toHaveBeenLastCalledWith({ light: { ...DEFAULT_LIGHT, keyColor: LOGO_COLORS.red } });
    const light = { ...DEFAULT_LIGHT, keyColor: LOGO_COLORS.red, fillColor: LOGO_COLORS.blue };
    fields.show({ ...VALUES, light }, true);
    const ball = find("Light direction").style;
    expect(ball.getPropertyValue("--light-key")).toBe(LOGO_COLORS.red);
    expect(ball.getPropertyValue("--light-room")).toContain(LOGO_COLORS.blue);
    const fill = find(`Fill light color: ${LOGO_COLORS.blue}`);
    expect(fill.closest(".canvas-slider-line")?.querySelector('input[aria-label="Fill light"]')).not.toBeNull();
    fill.click();
    pick("No color");
    expect(change).toHaveBeenLastCalledWith({ light: { ...light, fillColor: undefined } });
    fields.show({ ...VALUES, light }, false);
    expect((find(`Fill light color: ${LOGO_COLORS.blue}`) as HTMLButtonElement).disabled).toBe(true);
  });

  it("offers the views by name, with a check on the one it has", () => {
    const { find, contextMenu, change } = setup();
    find("View presets").click();
    expect(contextMenu.labels()).toEqual(["Three-quarter", "Front", "Left side", "Right side", "Back", "Top"]);
    expect(contextMenu.rows().map((row) => (row.checked as () => boolean)())).toEqual([true, ...Array(5).fill(false)]);
    contextMenu.pick("Back");
    expect(change).toHaveBeenCalledWith({ view: { turn: 180, tilt: 0, lens: 50 } });
  });

  it("stands a rolled object upright for a view by name, which it isn't at till then", () => {
    const { find, contextMenu, change } = setup({ ...VALUES, view: { ...VALUES.view, roll: 20 } });
    find("View presets").click();
    expect((contextMenu.rows()[0].checked as () => boolean)()).toBe(false);
    contextMenu.pick("Three-quarter");
    expect(change).toHaveBeenCalledWith({ view: VALUES.view });
  });

  it("moves the light by the arrow keys, no farther than its ends", () => {
    const { find, preview, change } = setup({ ...VALUES, light: { ...DEFAULT_LIGHT, right: 88 } });
    const ball = find("Light direction");
    ball.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight" }));
    expect(preview).toHaveBeenCalledWith({ light: { ...DEFAULT_LIGHT, right: 90 } });
    ball.dispatchEvent(new KeyboardEvent("keyup", { key: "ArrowRight" }));
    expect(change).toHaveBeenCalledExactlyOnceWith({ light: { ...DEFAULT_LIGHT, right: 90 } });
    expect(ball.getAttribute("aria-valuetext")).toBe("90° right, 45° up");
  });

  it("asks for the canvas's light or the object's own", () => {
    const { find, useGlobal } = setup();
    expect(find("Light enabled").getAttribute("aria-pressed")).toBe("true");
    expect(find("Global light").getAttribute("aria-checked")).toBe("true");
    find("Global light").click();
    expect(useGlobal).toHaveBeenCalledWith(false);
  });

  it("disables the light's controls alone when the layer is unlit", () => {
    const { find, change, preview, fields } = setup({ ...VALUES, unlit: true });
    const eye = find<HTMLButtonElement>("Light enabled");
    expect(eye.getAttribute("aria-pressed")).toBe("false");
    for (const name of [
      "Global light",
      "Light: Studio",
      "Key light",
      "Fill light",
      "Key light color: none",
      "Fill light color: none",
      "Shine",
    ]) {
      expect(find<HTMLInputElement | HTMLButtonElement>(name).disabled).toBe(true);
    }
    const ball = find("Light direction");
    expect(ball.tabIndex).toBe(-1);
    expect(ball.getAttribute("aria-disabled")).toBe("true");
    ball.dispatchEvent(new PointerEvent("pointerdown", { button: 0 }));
    window.dispatchEvent(new PointerEvent("pointerup"));
    ball.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight" }));
    ball.dispatchEvent(new KeyboardEvent("keyup", { key: "ArrowRight" }));
    expect(preview).not.toHaveBeenCalled();
    expect(change).not.toHaveBeenCalled();
    find("Ground shadow enabled").click();
    expect(change).toHaveBeenCalledExactlyOnceWith({ groundShadow: { ...VALUES.groundShadow, hidden: true } });
    eye.click();
    expect(change).toHaveBeenLastCalledWith({ unlit: undefined });
    fields.show(VALUES, true);
    expect(eye.getAttribute("aria-pressed")).toBe("true");
    expect(find<HTMLButtonElement>("Global light").disabled).toBe(false);
    expect(ball.tabIndex).toBe(0);
    eye.click();
    expect(change).toHaveBeenLastCalledWith({ unlit: true });
  });

  it("switches the ground shadow off with its values kept, and on for one that has none", () => {
    const { find, change, fields } = setup();
    find("Ground shadow enabled").click();
    expect(change).toHaveBeenLastCalledWith({ groundShadow: { amount: 60, softness: 20, hidden: true } });
    fields.show({ ...VALUES, groundShadow: { amount: 60, softness: 20, hidden: true } }, true);
    find("Ground shadow enabled").click();
    expect(change).toHaveBeenLastCalledWith({ groundShadow: { amount: 60, softness: 20, hidden: undefined } });
    fields.show({ ...VALUES, groundShadow: undefined }, true);
    find("Ground shadow enabled").click();
    expect(change).toHaveBeenLastCalledWith({ groundShadow: { ...NEW_GROUND_SHADOW, hidden: undefined } });
  });

  it("holds every control still where the object can't be changed", () => {
    setup(VALUES, false);
    const live = [...document.querySelectorAll<HTMLButtonElement | HTMLInputElement>("button, input")].filter(
      (each) => !each.disabled && !each.matches(".canvas-section-toggle"),
    );
    expect(live).toEqual([]);
    expect(document.querySelector(".canvas-light-ball")?.getAttribute("aria-disabled")).toBe("true");
  });
});
