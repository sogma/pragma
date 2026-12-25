import {
  DEFAULT_FILM,
  FILM_EMULSIONS,
  FILM_SCALE,
  type FilmEmulsion,
  type FilmFormat,
  type LayerFilm,
} from "../../src/protocol/canvasFilm.ts";
import { createCanvasSwatch } from "./canvasSwatch.ts";
import { el, iconButton } from "./dom.ts";
import { createNumberBox } from "./numberBox.ts";
import { type PickerMenus, togglePickerMenu, wireChoicePicker } from "./picker.ts";
import { createSegmented } from "./segmented.ts";
import { createSliderRow } from "./sliderRow.ts";

const EMULSIONS = (Object.keys(FILM_EMULSIONS) as FilmEmulsion[]).map((value) => {
  const { name, detail, params } = FILM_EMULSIONS[value];
  return { value, label: name, detail, params };
});
const PARTS = {
  grain: ["grain", "size", "roughness", "chroma"],
  halation: ["halation", "radius", "threshold", "tint"],
  bloom: ["bloom", "bloomRadius", "bloomThreshold"],
} as const;
type Part = keyof typeof PARTS;
type Component = Part | "softness";
type NumberField = Exclude<(typeof PARTS)[Part][number], Part | "tint"> | "seed";

export function createFilmFields(options: {
  contextMenu: PickerMenus;
  detail?: HTMLElement;
  preview(film: LayerFilm): void;
  change(film: LayerFilm): void;
  cancel(): void;
}) {
  let film = DEFAULT_FILM;
  let editable = false;
  const element = el("div", "canvas-film");
  const fields: ((value: LayerFilm) => void)[] = [];
  function show(value: LayerFilm): void {
    for (const field of fields) field(value);
  }
  function change(patch: Partial<LayerFilm>) {
    if (editable) options.change({ ...film, ...patch });
  }
  function tryPreset(patch: Partial<LayerFilm>) {
    if (!editable) return;
    const next = { ...film, ...patch };
    show(next);
    options.preview(next);
  }
  function cancelPreset() {
    show(film);
    options.cancel();
  }

  function row(label: string, control: HTMLElement) {
    const row = el("div", "canvas-field");
    row.append(el("span", "canvas-field-label", label), control);
    element.append(row);
    return row;
  }
  const emulsion = el("button", "form-input settings-select");
  const profile = (key: FilmEmulsion) => ({ emulsion: key, ...FILM_EMULSIONS[key].params });
  const picker = wireChoicePicker(emulsion, EMULSIONS, {
    role: "Emulsion",
    contextMenu: options.contextMenu,
    pick: (value) => change(profile(value as FilmEmulsion)),
    preview: { show: (value) => tryPreset(profile(value as FilmEmulsion)), end: cancelPreset },
  });
  const reset = iconButton("canvas-slider-reset", "Reset Film");
  reset.append(el("span", "canvas-slider-reset-glyph"));
  reset.addEventListener("click", () => options.change(DEFAULT_FILM));
  const top = row("Emulsion", emulsion);
  top.classList.add("canvas-film-emulsion");
  top.append(reset);
  const format = createSegmented(
    "Film format",
    Object.keys(FILM_SCALE).map((value) => ({ value, label: `${value} mm`, className: "" })),
    (value) => change({ format: Number(value) as FilmFormat }),
  );
  format.setTooltip("8", "Super 8 · coarse grain and wide halos");
  format.setTooltip("16", "16 mm · pronounced grain");
  format.setTooltip("35", "35 mm · standard grain");
  format.setTooltip("65", "65 mm · fine grain and tight halos");
  row("Format", format.element).classList.add("canvas-film-format");
  fields.push((value) => {
    const edited = Object.entries(FILM_EMULSIONS[value.emulsion].params).some(
      ([key, target]) => value[key as keyof LayerFilm] !== target,
    );
    picker.show(value.emulsion);
    emulsion.disabled = reset.disabled = !editable;
    emulsion.classList.toggle("edited", edited);
    emulsion.dataset.tooltip = edited ? "Choose the emulsion again to restore its settings" : "Preview an emulsion";
    format.select(String(value.format));
    for (const button of format.element.querySelectorAll("button")) button.disabled = !editable;
  });

  function eye(name: string, key: Component) {
    const off = `${key}Off` as const;
    const button = iconButton("icon-toggle canvas-film-eye", `${name} enabled`);
    button.append(el("span", "canvas-layer-eye-glyph"));
    button.addEventListener("click", () => change({ [off]: film[off] ? undefined : true }));
    fields.push((value) => {
      button.disabled = !editable;
      button.setAttribute("aria-pressed", String(!value[off]));
      button.dataset.tooltip = `${value[off] ? "Show" : "Hide"} ${key}`;
    });
    return button;
  }

  function amount(parent: HTMLElement, name: string, key: Component) {
    function make(emulsion: FilmEmulsion) {
      const slider = createSliderRow({
        label: key === "softness" ? name : "Amount",
        min: 0,
        max: 100,
        reset: FILM_EMULSIONS[emulsion].params[key],
        preview: (value) => options.preview({ ...film, [key]: value }),
        change: (value) => change({ [key]: value }),
        cancel: options.cancel,
      });
      if (key !== "softness") {
        for (const input of slider.element.querySelectorAll("input"))
          input.setAttribute("aria-label", `${name} amount`);
      }
      return { emulsion, slider };
    }
    let active = make(film.emulsion);
    parent.append(active.slider.element);
    fields.push((value) => {
      if (active.emulsion !== value.emulsion) {
        const next = make(value.emulsion);
        active.slider.element.replaceWith(next.slider.element);
        active = next;
      }
      active.slider.show(value[key]);
      active.slider.setDisabled(!editable || !!value[`${key}Off`]);
    });
  }
  const softness = el("div", "canvas-film-softness");
  amount(softness, "Softness", "softness");
  softness.append(eye("Softness", "softness"));
  element.append(softness);
  if (options.detail) element.append(options.detail);

  function number(
    parent: HTMLElement,
    part: Part,
    key: NumberField,
    label: string,
    letter: string,
    unit: string,
    min = 0,
    max = 100,
  ) {
    const step = key === "size" ? 0.1 : 1;
    const scaled = key === "size" || key === "radius" || key === "bloomRadius";
    const initial = () => (key === "seed" ? DEFAULT_FILM.seed : FILM_EMULSIONS[film.emulsion].params[key]);
    function make(scale: number) {
      const shown = (n: number) => Number((Math.round((n * scale) / step + 1e-9) * step).toFixed(1));
      // The displayed preset can be rounded. Restoring it must recover the
      // exact 35 mm value, or a reset can leave the emulsion marked Edited.
      const patch = (n: number) => ({
        [key]: n === shown(initial()) ? initial() : Math.max(min, Math.min(max, Number((n / scale).toFixed(6)))),
      });
      const box = createNumberBox({
        label,
        mark: { letter },
        unit,
        step,
        min: shown(min),
        max: shown(max),
        get reset() {
          return shown(initial());
        },
        selectOnFocus: true,
        preview: (v) => options.preview({ ...film, ...patch(v) }),
        change: (v) => (v === undefined ? options.cancel() : change(patch(v))),
        cancel: options.cancel,
      });
      return { box, shown, scale };
    }
    let active = make(1);
    parent.append(active.box.element);
    fields.push((value) => {
      const scale = scaled ? FILM_SCALE[value.format] : 1;
      if (active.scale !== scale) {
        const next = make(scale);
        active.box.element.replaceWith(next.box.element);
        active = next;
      }
      active.box.show(active.shown(value[key]));
      active.box.setDisabled(!editable || !!value[`${part}Off`]);
    });
  }

  function presets(name: string, part: Part) {
    const label = `${name} presets`;
    const button = iconButton("canvas-film-presets", label, `Use only the ${part} settings from an emulsion`);
    button.setAttribute("aria-haspopup", "menu");
    button.addEventListener("click", () =>
      togglePickerMenu(options.contextMenu, button, {
        ariaLabel: label,
        align: "end",
        items: () =>
          EMULSIONS.map(({ label, params }) => {
            const keys = PARTS[part];
            const values = Object.fromEntries(keys.map((key) => [key, params[key]]));
            return {
              label,
              checked: () => keys.every((key) => film[key] === params[key]),
              run: () => change(values),
              preview: { show: () => tryPreset(values), end: cancelPreset },
            };
          }),
      }),
    );
    fields.push(() => {
      button.disabled = !editable;
    });
    return button;
  }

  function section(name: string, part: Part, extra?: HTMLElement) {
    const section = el("section", "canvas-film-section");
    const head = el("div", "canvas-film-head");
    const fold = el("button", "canvas-section-toggle");
    fold.type = "button";
    fold.append(el("span", "disclosure"), el("span", "section-label", name));
    fold.setAttribute("aria-expanded", "true");
    head.append(fold);
    if (extra) head.append(extra);
    head.append(presets(name, part), eye(name, part));
    const body = el("div", "canvas-film-body");
    fold.addEventListener("click", () => {
      body.hidden = !body.hidden;
      fold.setAttribute("aria-expanded", String(!body.hidden));
    });
    amount(body, name, part);
    const boxes = el("div", "canvas-film-numbers");
    body.append(boxes);
    section.append(head, body);
    element.append(section);
    return boxes;
  }

  const dice = iconButton("canvas-film-dice", "Randomize grain seed");
  dice.addEventListener("click", () => change({ seed: (film.seed + 1 + Math.floor(Math.random() * 99999)) % 100000 }));
  fields.push((value) => {
    dice.disabled = !editable || !!value.grainOff;
  });
  const grain = section("Grain", "grain", dice);
  number(grain, "grain", "size", "Grain size", "Size", "×", 0.3, 3);
  number(grain, "grain", "roughness", "Roughness", "Roughness", "%");
  number(grain, "grain", "chroma", "Chroma", "Chroma", "%");
  number(grain, "grain", "seed", "Seed", "Seed", "", 0, 99999);

  const tint = createCanvasSwatch({
    label: "Halation tint",
    preview: (color) => options.preview({ ...film, tint: color }),
    change: (color) => change({ tint: color }),
    cancel: options.cancel,
  });
  tint.element.dataset.tooltip = "Halation tint";
  fields.push((value) => tint.show(value.tint, editable && !value.halationOff));
  const halation = section("Halation", "halation", tint.element);
  number(halation, "halation", "radius", "Halation radius", "Radius", " px", 1, 80);
  number(halation, "halation", "threshold", "Halation threshold", "Threshold", "%");
  const bloom = section("Bloom", "bloom");
  number(bloom, "bloom", "bloomRadius", "Bloom radius", "Radius", " px", 1, 180);
  number(bloom, "bloom", "bloomThreshold", "Bloom threshold", "Threshold", "%");

  return {
    element,
    show(value: LayerFilm, canEdit: boolean) {
      film = value;
      editable = canEdit;
      show(value);
    },
  };
}
