// The settings in the Controls tab of a layer drawn in 3D, an object or a text
// or an image given depth: how it is seen, how it is lit and the shadow it casts
// on the ground.
import { EXTRUSION_LIMITS } from "../../src/protocol/canvasExtrusion.ts";
import {
  GROUND_SHADOW_LIMITS,
  type GroundShadow,
  LIGHT_LIMITS,
  OBJECT_SETUPS,
  OBJECT_SHINE_LIMITS,
  type ObjectLight,
  type ObjectSetup,
  type ObjectShading,
  type ObjectView,
  VIEW_LIMITS,
} from "../../src/protocol/canvasObject.ts";
import { createSectionEye, createSectionPresets, createSettingsSection } from "./canvasSection.ts";
import { createOptionalSwatch } from "./canvasSwatch.ts";
import { el } from "./dom.ts";
import { LIGHT_SETUPS } from "./lightSetups.ts";
import { createNumberBox, type NumberBoxOptions } from "./numberBox.ts";
import { followArrows, wrappedTurn } from "./objectBall.ts";
import { type PickerMenus, wireChoicePicker } from "./picker.ts";
import { createSliderRow } from "./sliderRow.ts";
import { createSwitch } from "./toggleRow.ts";

/** What is under a layer new in 3D, and one whose shadow is switched on for the
 * first time. */
export const NEW_GROUND_SHADOW: GroundShadow = { amount: 45, softness: 40 };
export const NEW_EXTRUSION_SHINE = 40;

/** The views the menu offers, by name. The first is that of a layer new in
 * 3D. */
export const VIEW_PRESETS = [
  { name: "Three-quarter", turn: -32, tilt: 14 },
  { name: "Front", turn: 0, tilt: 0 },
  { name: "Left side", turn: -90, tilt: 0 },
  { name: "Right side", turn: 90, tilt: 0 },
  { name: "Back", turn: 180, tilt: 0 },
  { name: "Top", turn: 0, tilt: 90 },
] as const;

/** How a layer new in 3D is seen. */
export const NEW_VIEW: ObjectView = { turn: VIEW_PRESETS[0].turn, tilt: VIEW_PRESETS[0].tilt, lens: 50 };

/** One setting changed: the view, the light in use, shine or the shadow. */
export interface ObjectFieldChange extends ObjectShading {
  view?: ObjectView;
  light?: ObjectLight;
  groundShadow?: GroundShadow;
}

export interface ObjectFieldValues extends ObjectShading {
  view: ObjectView;
  /** The light the object uses, the canvas's while `global`. */
  light: ObjectLight;
  global: boolean;
  groundShadow?: GroundShadow;
}

export interface ObjectFieldsOptions {
  kind: "object" | "extrusion";
  contextMenu: PickerMenus;
  /** Draws a change and keeps nothing. */
  preview(change: ObjectFieldChange): void;
  change(change: ObjectFieldChange): void;
  cancel(): void;
  /** Switches between the canvas's light and the object's own. */
  useGlobal(on: boolean): void;
}

export interface ObjectFields {
  /** One for each part, top first. */
  readonly elements: HTMLElement[];
  show(values: ObjectFieldValues, editable: boolean): void;
}

// How far out on the ball the light's spot can go, as a share of its width.
const REACH = 0.42;
const DEGREES = Math.PI / 180;

const held = (value: number, { min, max }: { min: number; max: number }) => Math.min(max, Math.max(min, value));

/** Where on the ball a light stands, as shares of its width and height. */
export function spotOf({ right, up }: Pick<ObjectLight, "right" | "up">): { x: number; y: number } {
  return {
    x: 0.5 + Math.sin(right * DEGREES) * Math.cos(up * DEGREES) * REACH,
    y: 0.5 - Math.sin(up * DEGREES) * REACH,
  };
}

/** The light that stands at a place on the ball, or at its rim for a place
 * beyond it. */
export function lightAt(x: number, y: number): Pick<ObjectLight, "right" | "up"> {
  const [across, above] = [(x - 0.5) / REACH, (0.5 - y) / REACH];
  const far = Math.max(1, Math.hypot(across, above));
  const up = Math.asin(above / far);
  const right = Math.asin(held(across / far / Math.max(Math.cos(up), 0.001), { min: -1, max: 1 }));
  // Adding 0 makes a -0 the 0 it is.
  return { right: Math.round(right / DEGREES) + 0, up: Math.round(up / DEGREES) + 0 };
}

/** A slider and what sets more of the same, on one line. */
export function sliderLine(...parts: HTMLElement[]): HTMLElement {
  const line = el("div", "canvas-slider-line");
  line.append(...parts);
  return line;
}

interface NumberSetting<Key extends string> {
  key: Key;
  label: string;
  letter: string;
  unit: string;
  min: number;
  max: number;
  range?: NumberBoxOptions["range"];
  reset: number;
}

const shadowBox = <Key extends "amount" | "softness">(key: Key, letter: string): NumberSetting<Key> => ({
  key,
  label: `Ground shadow ${key}`,
  letter,
  unit: "%",
  ...GROUND_SHADOW_LIMITS[key],
  reset: NEW_GROUND_SHADOW[key],
});

export function createObjectFields(options: ObjectFieldsOptions): ObjectFields {
  const { kind, contextMenu, preview, change, cancel, useGlobal } = options;
  let values: ObjectFieldValues | undefined;
  let editable = false;
  let lightEditable = false;
  const fields: ((now: ObjectFieldValues) => void)[] = [];
  // Every change is of the values shown last, which a preview leaves alone.
  const withView = (patch: Partial<ObjectView>): ObjectFieldChange =>
    values ? { view: { ...values.view, ...patch } } : {};
  const withLight = (patch: Partial<ObjectLight>): ObjectFieldChange =>
    values ? { light: { ...values.light, ...patch } } : {};
  const withShadow = (patch: Partial<GroundShadow>): ObjectFieldChange => ({
    groundShadow: { ...(values?.groundShadow ?? NEW_GROUND_SHADOW), ...patch },
  });
  const keep = (next: ObjectFieldChange | undefined) => {
    if (next && (next.light || "shine" in next ? lightEditable : editable)) change(next);
    else cancel();
  };

  function numbers<Key extends string>(
    parent: HTMLElement,
    boxes: readonly NumberSetting<Key>[],
    set: (key: Key, value: number) => ObjectFieldChange,
    show: (now: ObjectFieldValues, key: Key) => { value: number; off?: boolean },
  ): HTMLElement {
    const row = el("div", "canvas-section-numbers");
    for (const { key, letter, ...setting } of boxes) {
      const box = createNumberBox({
        ...setting,
        mark: { letter },
        filled: true,
        step: 1,
        preview: (value) => preview(set(key, value)),
        change: (value) => keep(value === undefined ? undefined : set(key, value)),
        cancel,
      });
      row.append(box.element);
      fields.push((now) => {
        const { value, off } = show(now, key);
        box.show(value);
        box.setDisabled(!editable || !!off);
      });
    }
    parent.append(row);
    return row;
  }

  function viewSection(): HTMLElement {
    const presets = createSectionPresets("View", contextMenu, () =>
      VIEW_PRESETS.map(({ name, turn, tilt }) => ({
        label: name,
        checked: () =>
          !!values &&
          wrappedTurn(values.view.turn) === wrappedTurn(turn) &&
          values.view.tilt === tilt &&
          !values.view.roll,
        run: () => keep(withView({ turn, tilt, roll: undefined })),
        preview: { show: () => editable && preview(withView({ turn, tilt, roll: undefined })), end: cancel },
      })),
    );
    fields.push(() => {
      presets.disabled = !editable;
    });
    const { element, body } = createSettingsSection("View", [presets]);
    const endless = {
      min: -Number.MAX_SAFE_INTEGER,
      max: Number.MAX_SAFE_INTEGER,
      range: { ...VIEW_LIMITS.turn, normalize: wrappedTurn },
    };
    const axes = numbers(
      body,
      [
        { key: "turn", label: "Turn", letter: "Turn", unit: "°", ...endless, reset: 0 },
        { key: "tilt", label: "Tilt", letter: "Tilt", unit: "°", ...VIEW_LIMITS.tilt, reset: 0 },
        { key: "roll", label: "Roll", letter: "Roll", unit: "°", ...endless, reset: 0 },
      ],
      (key, value) => {
        if (key === "tilt") return withView({ tilt: value });
        return withView(key === "turn" ? { turn: wrappedTurn(value) } : { roll: wrappedTurn(value) || undefined });
      },
      ({ view }, key) => ({ value: view[key] ?? 0 }),
    );
    axes.classList.add("canvas-section-axes");
    const lens = createSliderRow({
      label: "Lens",
      filled: true,
      ...VIEW_LIMITS.lens,
      reset: 50,
      unit: " mm",
      logarithmic: true,
      preview: (value) => preview(withView({ lens: value })),
      change: (value) => keep(withView({ lens: value })),
      cancel,
    });
    body.append(lens.element);
    fields.push(({ view }) => {
      lens.show(view.lens);
      lens.setDisabled(!editable);
    });
    return element;
  }

  // The light as it falls on a ball, and where it comes from.
  function lightBall(): HTMLElement {
    const ball = el("div", "canvas-light-ball");
    ball.setAttribute("role", "slider");
    ball.setAttribute("aria-label", "Light direction");
    ball.setAttribute("aria-valuemin", String(LIGHT_LIMITS.right.min));
    ball.setAttribute("aria-valuemax", String(LIGHT_LIMITS.right.max));
    ball.dataset.tooltip = "Drag to move the light";
    ball.append(el("span", "canvas-light-spot"));
    let light: ObjectLight | undefined;
    function show(next: ObjectLight): void {
      light = next;
      const { x, y } = spotOf(next);
      const { key, room } = LIGHT_SETUPS[next.setup];
      const { keyColor = key, fillColor } = next;
      ball.style.setProperty("--light-x", `${(x * 100).toFixed(1)}%`);
      ball.style.setProperty("--light-y", `${(y * 100).toFixed(1)}%`);
      ball.style.setProperty("--light-key", keyColor);
      // About as much darker than the fill as a setup's room is.
      ball.style.setProperty("--light-room", fillColor ? `color-mix(in srgb, ${fillColor} 40%, black)` : room);
      const side = next.right < 0 ? "left" : "right";
      ball.setAttribute("aria-valuenow", String(next.right));
      ball.setAttribute("aria-valuetext", `${Math.abs(next.right)}° ${side}, ${next.up}° up`);
    }
    function draw(at: Pick<ObjectLight, "right" | "up">): void {
      if (!lightEditable || !light) return;
      show({ ...light, ...at });
      preview(withLight(at));
    }
    function end(kept: boolean): void {
      if (kept && light) keep(withLight({ right: light.right, up: light.up }));
      else {
        if (values) show(values.light);
        cancel();
      }
    }
    ball.addEventListener("pointerdown", (event) => {
      if (event.button !== 0 || !lightEditable) return;
      const follow = ({ clientX, clientY }: PointerEvent) => {
        const { left, top, width, height } = ball.getBoundingClientRect();
        draw(lightAt((clientX - left) / width, (clientY - top) / height));
      };
      const stop = (last: Event) => {
        window.removeEventListener("pointermove", follow);
        window.removeEventListener("pointerup", stop);
        window.removeEventListener("pointercancel", stop);
        end(last.type === "pointerup");
      };
      window.addEventListener("pointermove", follow);
      window.addEventListener("pointerup", stop);
      window.addEventListener("pointercancel", stop);
      follow(event);
    });
    followArrows(
      ball,
      (right, down) => {
        if (!light) return;
        draw({
          right: held(light.right + right, LIGHT_LIMITS.right),
          up: held(light.up - down, LIGHT_LIMITS.up),
        });
      },
      end,
    );
    fields.push((now) => {
      show(now.light);
      ball.tabIndex = lightEditable ? 0 : -1;
      ball.setAttribute("aria-disabled", String(!lightEditable));
    });
    return ball;
  }

  function lightSection(): HTMLElement {
    const eye = createSectionEye("Light", () => keep({ unlit: values?.unlit ? undefined : true }));
    const { element, body } = createSettingsSection("Light", [eye.element]);
    const global = createSwitch("Global light", true, useGlobal);
    const shared = el("div", "canvas-light-global");
    shared.dataset.tooltip = "One light shared by everything 3D on this canvas";
    shared.append(el("span", "", "Global light"), global);
    const setup = el("button", "form-input settings-select");
    const picker = wireChoicePicker(
      setup,
      OBJECT_SETUPS.map((value) => ({ value, label: LIGHT_SETUPS[value].name })),
      {
        role: "Light",
        contextMenu,
        pick: (value) => keep(withLight({ setup: value as ObjectSetup })),
        preview: { show: (value) => preview(withLight({ setup: value as ObjectSetup })), end: cancel },
      },
    );
    const sliders = el("div", "canvas-light-sliders");
    for (const [key, own, label] of [
      ["key", "keyColor", "Key light"],
      ["fill", "fillColor", "Fill light"],
    ] as const) {
      const slider = createSliderRow({
        label,
        filled: true,
        ...LIGHT_LIMITS[key],
        neutral: 100,
        reset: 100,
        preview: (value) => preview(withLight({ [key]: value })),
        change: (value) => keep(withLight({ [key]: value })),
        cancel,
      });
      const swatch = createOptionalSwatch({
        label: `${label} color`,
        preview: (color) => preview(withLight({ [own]: color })),
        change: (color) => keep(withLight({ [own]: color })),
        cancel,
      });
      sliders.append(sliderLine(slider.element, swatch.element));
      fields.push(({ light }) => {
        slider.show(light[key]);
        slider.setDisabled(!lightEditable);
        swatch.show(light[own], lightEditable);
      });
    }
    const row = el("div", "canvas-light-row");
    row.append(lightBall(), sliders);
    // An object's zero leaves each material alone. An extrusion's zero is matte.
    const model = kind === "object";
    const withShine = (value: number) => ({ shine: model && value === 0 ? undefined : value });
    const shine = createSliderRow({
      label: "Shine",
      filled: true,
      ...(model ? OBJECT_SHINE_LIMITS : EXTRUSION_LIMITS.shine),
      reset: model ? 0 : NEW_EXTRUSION_SHINE,
      preview: (value) => preview(withShine(value)),
      change: (value) => keep(withShine(value)),
      cancel,
    });
    body.append(shared, setup, row, shine.element);
    fields.push((now) => {
      eye.show(!now.unlit, editable);
      global.setAttribute("aria-checked", String(now.global));
      global.disabled = setup.disabled = !lightEditable;
      shine.show(now.shine ?? 0);
      shine.setDisabled(!lightEditable);
      picker.show(now.light.setup);
    });
    return element;
  }

  function shadowSection(): HTMLElement {
    const eye = createSectionEye("Ground shadow", () => {
      const shadow = values?.groundShadow;
      keep(withShadow({ hidden: shadow && !shadow.hidden ? true : undefined }));
    });
    const { element, body } = createSettingsSection("Ground shadow", [eye.element]);
    numbers(
      body,
      [shadowBox("amount", "Amount"), shadowBox("softness", "Softness")],
      (key, value) => withShadow({ [key]: value }),
      ({ groundShadow }, key) => ({
        value: (groundShadow ?? NEW_GROUND_SHADOW)[key],
        off: !groundShadow || groundShadow.hidden,
      }),
    );
    fields.push(({ groundShadow }) => eye.show(!!groundShadow && !groundShadow.hidden, editable));
    return element;
  }

  const elements = [viewSection(), lightSection(), shadowSection()];
  return {
    elements,
    show(next, canEdit) {
      values = next;
      editable = canEdit;
      lightEditable = canEdit && !next.unlit;
      for (const field of fields) field(next);
    },
  };
}
