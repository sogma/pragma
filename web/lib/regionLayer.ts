// The regions selected on a picture going with an unsent assistant turn, drawn
// over the picture in its own box as its guides are (pictureLayers.ts), and
// the Select switch for its bar. With Select on, a drag on the picture draws
// a region; any time, a press inside one moves it, its corners resize it and
// its label names it.
//
// Off, the layer takes no press but on its regions, so a click, a drag or
// the hover that shows the bars lands on the picture underneath.
import {
  isRegionBox,
  PICTURE_REGIONS_MAX,
  type PictureRegion,
  REGION_LABEL_MAX,
} from "../../src/protocol/pictureRegions.ts";
import { el, iconButton } from "./dom.ts";

/** What the layer edits: a picture's regions, kept by whoever holds the
 * picture, and the mentions the prompt names them by. */
export interface RegionEditing {
  regions(): readonly PictureRegion[];
  /** Each region's mention, without its @, in the turn as it stands. */
  mentions(): readonly string[];
  /** The number the first region goes by while it has no label. */
  firstNumber(): number;
  add(region: PictureRegion): void;
  change(index: number, region: PictureRegion): void;
  remove(index: number): void;
}

export interface RegionLayer {
  /** Goes in the picture's frame, over the picture, and rides its zoom. */
  readonly element: HTMLElement;
  /** The Select switch, for the picture's bottom bar. */
  readonly toggle: HTMLButtonElement;
  /** A key pressed on the preview while it has focus: true when taken. */
  key(key: string): boolean;
  dispose(): void;
}

type Box = [number, number, number, number];

// A region drawn smaller than this, either way, is a click.
const SMALLEST = 0.02;
// Where Select on with no region yet puts its first, to resize or draw past.
const FIRST: Box = [0.35, 0.3, 0.3, 0.4];
// A label needs this much room above its box, else it sits inside.
const LABEL_ROOM = 30;

const clamp = (value: number) => Math.min(1, Math.max(0, value));

// A box from two corners, the way round either was dragged.
const spanned = (x0: number, y0: number, x1: number, y1: number): Box => [
  Math.min(x0, x1),
  Math.min(y0, y1),
  Math.abs(x1 - x0),
  Math.abs(y1 - y0),
];

const place = (element: HTMLElement, [x, y, width, height]: readonly number[]) => {
  element.style.left = `${x * 100}%`;
  element.style.top = `${y * 100}%`;
  element.style.width = `${width * 100}%`;
  element.style.height = `${height * 100}%`;
};

export function createRegionLayer(editing: RegionEditing, focusHost: () => void): RegionLayer {
  const element = el("div", "region-layer");
  const draft = el("div", "region-draft");
  const toggle = iconButton("media-hud-select", "Select", "Select regions to name in the prompt (S)");
  toggle.tabIndex = -1;
  toggle.setAttribute("aria-pressed", "false");
  let selecting = false;
  let selected: number | undefined;

  function setSelecting(on: boolean): void {
    selecting = on;
    toggle.setAttribute("aria-pressed", String(on));
    element.classList.toggle("is-selecting", on);
    if (on && editing.regions().length === 0) {
      editing.add({ box: FIRST });
      selected = 0;
    } else if (!on) selected = undefined;
    render();
  }
  toggle.addEventListener("click", () => setSelecting(!selecting));

  // Where a pointer is on the picture, in fractions of it.
  function at(event: PointerEvent): [number, number] {
    const rect = element.getBoundingClientRect();
    return [clamp((event.clientX - rect.left) / rect.width), clamp((event.clientY - rect.top) / rect.height)];
  }

  // Follows the pointer from a press until it lets go, on the element it
  // pressed, which holds the pointer even off the picture.
  function follow(event: PointerEvent, move: (event: PointerEvent) => void, end: () => void): void {
    const target = event.currentTarget as HTMLElement;
    event.preventDefault();
    event.stopPropagation();
    target.setPointerCapture?.(event.pointerId);
    const stop = () => {
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", stop);
      target.removeEventListener("pointercancel", stop);
      end();
    };
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", stop);
    target.addEventListener("pointercancel", stop);
  }

  // A press on the picture itself, only taken with Select on: draws a region,
  // or, let go where it began, lets go of the one selected.
  element.addEventListener("pointerdown", (event) => {
    if (event.target !== element || event.button !== 0) return;
    const [x0, y0] = at(event);
    let box: Box = [x0, y0, 0, 0];
    draft.hidden = false;
    place(draft, box);
    follow(
      event,
      (move) => {
        const [x1, y1] = at(move);
        box = spanned(x0, y0, x1, y1);
        place(draft, box);
      },
      () => {
        draft.hidden = true;
        const drawn = box[2] > SMALLEST && box[3] > SMALLEST;
        if (drawn && editing.regions().length < PICTURE_REGIONS_MAX) {
          editing.add({ box });
          selected = editing.regions().length - 1;
        } else selected = undefined;
        render();
      },
    );
  });

  function regionBox(region: PictureRegion, index: number, mention: string): HTMLElement {
    const box = el("div", "region-box");
    box.classList.toggle("is-selected", index === selected);
    place(box, region.box);
    let shape: Box = [...region.box];
    const commit = () => {
      if (isRegionBox(shape)) editing.change(index, { ...editing.regions()[index], box: shape });
      render();
    };

    // A press inside moves it, held by the point pressed, never past an edge.
    box.addEventListener("pointerdown", (event) => {
      if (event.target !== box || event.button !== 0) return;
      const [px, py] = at(event);
      const [x, y, width, height] = shape;
      selected = index;
      box.classList.add("is-selected");
      follow(
        event,
        (move) => {
          const [mx, my] = at(move);
          shape = [clamp(Math.min(1 - width, x + mx - px)), clamp(Math.min(1 - height, y + my - py)), width, height];
          place(box, shape);
        },
        commit,
      );
    });

    // A corner resizes it: drawing it again, the opposite corner held.
    for (const corner of ["nw", "ne", "sw", "se"] as const) {
      const handle = el("span", `region-handle region-handle-${corner}`);
      handle.addEventListener("pointerdown", (event) => {
        if (event.button !== 0) return;
        const [x, y, width, height] = shape;
        const fx = corner.endsWith("w") ? x + width : x;
        const fy = corner.startsWith("n") ? y + height : y;
        follow(
          event,
          (move) => {
            const [mx, my] = at(move);
            const next = spanned(fx, fy, mx, my);
            if (next[2] <= SMALLEST || next[3] <= SMALLEST) return;
            shape = next;
            place(box, shape);
          },
          commit,
        );
      });
      box.append(handle);
    }

    const label = el("label", "overlay-label region-label");
    label.dataset.tooltip = `In the prompt: @${mention}`;
    const input = document.createElement("input");
    input.type = "text";
    input.maxLength = REGION_LABEL_MAX;
    input.spellcheck = false;
    input.value = region.label ?? "";
    input.placeholder = String(editing.firstNumber() + index);
    input.setAttribute("aria-label", `Label of region ${input.placeholder}`);
    const sizeToText = () => {
      input.size = Math.max(1, (input.value || input.placeholder).length);
    };
    sizeToText();
    // Named as it's typed, so the prompt's mentions follow; drawn again only
    // once it's left, which would take the field from under the caret.
    input.addEventListener("input", () => {
      sizeToText();
      const { box: shown } = editing.regions()[index];
      editing.change(index, input.value.trim() ? { label: input.value, box: shown } : { box: shown });
      label.dataset.tooltip = `In the prompt: @${editing.mentions()[index]}`;
    });
    input.addEventListener("pointerdown", (event) => {
      event.stopPropagation();
      selected = index;
      box.classList.add("is-selected");
    });
    input.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      focusHost();
    });
    input.addEventListener("change", () => render());
    label.append(input);

    const remove = iconButton("region-remove", `Remove region ${input.placeholder}`);
    remove.addEventListener("pointerdown", (event) => event.stopPropagation());
    remove.addEventListener("click", () => {
      editing.remove(index);
      selected = undefined;
      render();
      focusHost();
    });
    box.append(label, remove);
    return box;
  }

  function render(): void {
    const regions = editing.regions();
    const mentions = editing.mentions();
    if (selected !== undefined && selected >= regions.length) selected = undefined;
    const tall = element.getBoundingClientRect().height;
    element.replaceChildren(
      ...regions.map((region, index) => {
        const box = regionBox(region, index, mentions[index] ?? "");
        box.classList.toggle("labels-inside", tall > 0 && region.box[1] * tall < LABEL_ROOM);
        return box;
      }),
      draft,
    );
  }

  draft.hidden = true;
  render();

  return {
    element,
    toggle,
    key(key) {
      if (key === "s" || key === "S") setSelecting(!selecting);
      else if ((key === "Delete" || key === "Backspace") && selected !== undefined) {
        editing.remove(selected);
        selected = undefined;
        render();
      } else return false;
      return true;
    },
    dispose() {
      element.replaceChildren();
    },
  };
}
