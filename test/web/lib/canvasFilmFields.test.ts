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
  const input = (name: string) => element.querySelector(`input[aria-label="${name}"]`) as HTMLInputElement;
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
  return { fields, button, input, enter, format, preview, cancel, change, contextMenu, menuItem, saved: () => stored };
}

describe("Film fields", () => {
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
    const { input, button, preview, change, saved } = setup({ ...DEFAULT_FILM, format: 16 });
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
    expect(input("Halation radius").disabled).toBe(false);
    expect(saved()).toEqual({ ...before, grainOff: true });
    button("Grain enabled").click();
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
