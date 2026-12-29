// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_FILM, FILM_EMULSIONS, type LayerFilm } from "../../../src/protocol/canvasFilm.ts";
import { createFilmFields } from "../../../web/lib/canvasFilmFields.ts";
import { createCommands } from "../../../web/services/commands.ts";
import { createKeybindings } from "../../../web/services/keybindings.ts";
import { createMenus } from "../../../web/services/menus.ts";
import { createContextMenu } from "../../../web/view/contextMenu.ts";

afterEach(() => {
  document.body.replaceChildren();
});

function setup(initial: LayerFilm = DEFAULT_FILM) {
  const commands = createCommands();
  const contextMenu = createContextMenu({
    commands,
    menus: createMenus(commands),
    keybindings: createKeybindings(commands, { mac: false }),
    context: () => ({ tab: { kind: "empty" }, pane: undefined }),
  });
  const preview = vi.fn();
  const cancel = vi.fn();
  let stored = initial;
  const change = vi.fn((next: LayerFilm) => {
    stored = next;
    fields.show(next, true);
  });
  const fields = createFilmFields({ contextMenu, preview, change, cancel });
  const { element } = fields;
  document.body.append(element);
  fields.show(initial, true);
  const button = (name: string) => element.querySelector(`button[aria-label="${name}"]`) as HTMLButtonElement;
  const input = (name: string) => element.querySelector(`input[type=text][aria-label="${name}"]`) as HTMLInputElement;
  const range = (name: string) => element.querySelector(`input[type=range][aria-label="${name}"]`) as HTMLInputElement;
  const format = (mm: number) => {
    const buttons = [...element.querySelectorAll<HTMLButtonElement>(".segmented-option")];
    buttons.find((b) => b.textContent === `${mm} mm`)?.click();
  };
  const enter = (name: string, value: string) => {
    const field = input(name);
    field.value = value;
    field.dispatchEvent(new Event("input"));
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
  };
  const menuItem = (name: string) => {
    const items = [...document.querySelectorAll<HTMLButtonElement>(".context-menu button")];
    const found = items.find((item) => item.textContent?.startsWith(name));
    if (!found) throw Error(`No menu item for ${name}`);
    return found;
  };
  const saved = () => stored;
  return { fields, button, input, range, enter, format, preview, cancel, change, contextMenu, menuItem, saved };
}

describe("Film fields", () => {
  it("pairs each number with a range in the units of the selected format", () => {
    const { fields, input, range, format } = setup();
    format(16);
    const tracks = fields.element.querySelectorAll<HTMLInputElement>(".number-box.filled > input[type=range]");
    expect(tracks).toHaveLength(12);
    for (const track of tracks) {
      const field = input(track.getAttribute("aria-label") ?? "");
      expect(track.previousElementSibling).toBe(field);
      expect(field.previousElementSibling?.classList.contains("field-mark")).toBe(true);
      expect(track.valueAsNumber).toBe(Number.parseFloat(field.value));
    }
    const limits = (name: string) => {
      const { min, max, step } = range(name);
      return [min, max, step];
    };
    for (const name of ["Softness", "Grain amount", "Halation amount", "Bloom amount"]) {
      expect(limits(name)).toEqual(["0", "100", "1"]);
    }
    expect(limits("Grain size")).toEqual(["0.6", "5.9", "0.1"]);
    expect(limits("Halation radius")).toEqual(["2", "157", "1"]);
    expect(limits("Bloom radius")).toEqual(["2", "353", "1"]);
    expect(limits("Seed")).toEqual(["0", "99999", "1"]);
  });

  it("puts the halation tint at the right of its amount and switches it off with the section", () => {
    const { button, range } = setup();
    const tint = button(`Halation tint: ${DEFAULT_FILM.tint}`);
    expect(tint.previousElementSibling).toBe(range("Halation amount").parentElement);
    expect(tint.closest(".canvas-section-head")).toBeNull();
    button("Halation enabled").click();
    expect(tint.disabled).toBe(true);
  });

  it("restores the fill after a canceled preview and saves one drag in 35 mm units", () => {
    const original: LayerFilm = { ...DEFAULT_FILM, format: 16 };
    const { input, range, preview, cancel, change, saved } = setup(original);
    const size = range("Grain size");
    const fill = () => Number(size.parentElement?.style.getPropertyValue("--amount"));
    const move = (value: string) => {
      size.value = value;
      size.dispatchEvent(new Event("input"));
    };
    move("5.9");
    expect(fill()).toBe(1);
    expect(input("Grain size").value).toBe("5.9×");
    expect(preview).toHaveBeenLastCalledWith({ ...original, size: 3 });
    size.dispatchEvent(new PointerEvent("pointercancel"));
    expect(cancel).toHaveBeenCalledOnce();
    expect(size.value).toBe("2.2");
    expect(input("Grain size").value).toBe("2.2×");
    expect(fill()).toBeCloseTo((2.2 - 0.6) / (5.9 - 0.6));
    move("2.4");
    move("2.6");
    expect(preview).toHaveBeenLastCalledWith({ ...original, size: 1.326531 });
    expect(change).not.toHaveBeenCalled();
    size.dispatchEvent(new Event("change"));
    expect(change).toHaveBeenCalledOnce();
    expect(saved()).toEqual({ ...original, size: 1.326531 });
  });

  it("resets ranges to the selected emulsion, including its unrounded grain size", () => {
    const { button, menuItem, enter, range, saved } = setup({ ...DEFAULT_FILM, format: 16 });
    button("Emulsion: Unbacked").click();
    menuItem("High speed").click();
    enter("Grain amount", "70");
    enter("Grain size", "2.6");
    expect(range("Grain amount").value).toBe("70");
    range("Grain amount").dispatchEvent(new MouseEvent("dblclick"));
    range("Grain size").dispatchEvent(new MouseEvent("dblclick"));
    expect(saved()).toEqual({ ...DEFAULT_FILM, format: 16, emulsion: "fast", ...FILM_EMULSIONS.fast.params });
    expect(button("Emulsion: High speed").classList.contains("edited")).toBe(false);
  });

  it("scales the three dimensions together and preserves edited sizes across formats", () => {
    const { input, enter, format, saved } = setup();
    const dimensions = () => ["Grain size", "Halation radius", "Bloom radius"].map((key) => input(key).value);
    expect(dimensions()).toEqual(["1.1×", "18 px", "40 px"]);
    format(8);
    expect(dimensions()).toEqual(["3.9×", "63 px", "140 px"]);
    format(65);
    expect(dimensions()).toEqual(["0.7×", "11 px", "25 px"]);
    format(16);
    expect(dimensions()).toEqual(["2.2×", "35 px", "78 px"]);
    enter("Grain size", "2.3");
    enter("Halation radius", "44");
    enter("Bloom radius", "83");
    const edited = saved();
    format(35);
    expect(dimensions()).toEqual(["1.2×", "22 px", "42 px"]);
    format(16);
    expect(dimensions()).toEqual(["2.3×", "44 px", "83 px"]);
    expect(saved()).toEqual(edited);
    for (const name of ["Grain size", "Halation radius", "Bloom radius"]) {
      input(name).previousElementSibling?.dispatchEvent(new MouseEvent("dblclick"));
    }
    expect(saved()).toEqual({ ...DEFAULT_FILM, format: 16 });
  });

  it("previews an emulsion, cancels it and applies its grain alone in one edit", () => {
    const original: LayerFilm = { ...DEFAULT_FILM, format: 16, seed: 91 };
    const { button, input, preview, cancel, contextMenu, menuItem, change, saved } = setup(original);
    button("Emulsion: Unbacked").click();
    menuItem("High speed").dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    const fast = FILM_EMULSIONS.fast.params;
    expect(preview).toHaveBeenLastCalledWith({ ...original, emulsion: "fast", ...fast });
    expect(input("Grain size").value).toBe("2.9×");
    expect(input("Halation radius").value).toBe("29 px");
    contextMenu.close();
    expect(cancel).toHaveBeenCalledOnce();
    expect(input("Grain size").value).toBe("2.2×");
    expect(change).not.toHaveBeenCalled();
    button("Grain presets").click();
    menuItem("High speed").click();
    expect(change).toHaveBeenCalledOnce();
    expect(saved()).toEqual({
      ...original,
      grain: fast.grain,
      roughness: fast.roughness,
      size: fast.size,
      chroma: fast.chroma,
    });
    expect(button("Emulsion: Unbacked").classList.contains("edited")).toBe(true);
    button("Emulsion: Unbacked").click();
    menuItem("Unbacked").click();
    expect(saved()).toEqual(original);
    expect(button("Emulsion: Unbacked").classList.contains("edited")).toBe(false);
  });

  it("previews a drag at the active format and commits once, including a seed change and bypass separately", () => {
    const { input, range, button, preview, change, saved } = setup({ ...DEFAULT_FILM, format: 16 });
    const drag = (type: string, clientX: number) =>
      input("Grain size").previousElementSibling?.dispatchEvent(
        new PointerEvent(type, { clientX, button: 0, pointerId: 1 }),
      );
    drag("pointerdown", 10);
    drag("pointermove", 18);
    expect(preview).toHaveBeenLastCalledWith(expect.objectContaining({ size: 1.326531 }));
    expect(change).not.toHaveBeenCalled();
    drag("pointerup", 18);
    expect(change).toHaveBeenCalledOnce();
    expect(input("Grain size").value).toBe("2.6×");
    button("Randomize grain seed").click();
    expect(saved().seed).not.toBe(DEFAULT_FILM.seed);
    const before = saved();
    button("Grain enabled").click();
    expect(input("Grain size").disabled).toBe(true);
    expect(input("Grain amount").disabled).toBe(true);
    expect(range("Grain size").disabled).toBe(true);
    expect(range("Grain amount").disabled).toBe(true);
    expect(input("Halation radius").disabled).toBe(false);
    expect(range("Halation radius").disabled).toBe(false);
    expect(saved()).toEqual({ ...before, grainOff: true });
    button("Grain enabled").click();
    expect(range("Grain amount").disabled).toBe(false);
    expect(saved()).toEqual(before);
    button("Reset Film").click();
    expect(saved()).toEqual(DEFAULT_FILM);
  });

  it("disables all edits on a locked layer but leaves sections available for inspection", () => {
    const { fields, button, change, preview } = setup();
    fields.show(DEFAULT_FILM, false);
    for (const field of fields.element.querySelectorAll<HTMLInputElement | HTMLButtonElement>(
      "input, button:not(.canvas-section-toggle)",
    )) {
      expect(field.disabled).toBe(true);
    }
    button("Grain enabled").click();
    const fold = fields.element.querySelector(".canvas-section-toggle") as HTMLButtonElement;
    fold.click();
    expect(fold.getAttribute("aria-expanded")).toBe("false");
    expect(change).not.toHaveBeenCalled();
    expect(preview).not.toHaveBeenCalled();
  });
});
