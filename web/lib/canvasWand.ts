// The Magic wand tool on a canvas: its press, which a drag sideways gives
// another tolerance, and its settings in the Controls tab, which take the last
// press again. It reads the selected layer alone, as saved and with its own
// adjustments, effects and mask: what lies above or beneath it never counts.
import { type AreaPoint, movedArea } from "../../src/protocol/canvasArea.ts";
import { type LayerSpot, sameSpot } from "../core/canvasLayerTree.ts";
import type { Setting } from "../services/settings.ts";
import { type LayerPress, movedSelection } from "./areaParts.ts";
import type { AreaTaking, CanvasArea } from "./canvasArea.ts";
import { el } from "./dom.ts";
import { createSliderRow } from "./sliderRow.ts";
import { createSwitch } from "./toggleRow.ts";
import type { WandReader } from "./wandReader.ts";
import { MOST_TOLERANCE, WAND_DEFAULTS } from "./wandSettings.ts";
import type { WandLook } from "./wandTaker.ts";

/** What the wand asks of the canvas pane. */
export interface CanvasWandView {
  area: Pick<CanvasArea, "selected" | "take" | "retake" | "clear">;
  /** What is selected next is an Undo step of its own, though the press it
   * answers may be some time ago. */
  begin(): void;
  /** The canvas shown, by space path; none while it can't be read. */
  shown(): string | undefined;
  size(): { width: number; height: number };
  /** The selected layer, where it shows something of its own to read. */
  layer(): LayerSpot | undefined;
  /** Where the layer a spot names is now; none for one gone. */
  find(spot: LayerSpot): readonly number[] | undefined;
  toCanvas(clientX: number, clientY: number): AreaPoint;
  /** How far the canvas has moved all its layers since it was opened. */
  origin(): AreaPoint;
  /** Writes what is still unsaved, and gives the revision on disk. */
  save(): Promise<string>;
  announce(text: string): void;
  /** What the status bar says of it changed. */
  changed(): void;
}

export interface CanvasWandDeps {
  settings: Setting<WandLook>;
  reader(): WandReader;
  /** The layer at the place `at` of the canvas saved at `revision`, alone. */
  picture(path: string, revision: string, at: readonly number[]): Promise<Blob>;
}

/** What the status bar says while there is nothing for the wand to read. */
export const WAND_NEEDS_LAYER = "Select a layer that shows something";

export interface CanvasWand {
  /** Its settings, for the Controls tab. */
  readonly element: HTMLElement;
  /** The tolerance beside the pointer while a drag sets it, for the stage. */
  readonly tip: HTMLElement;
  press(event: PointerEvent): void;
  /** Whether it is the tool picked. Picked, it reads the selected layer ahead
   * of the first press, and again as that or the canvas changes. */
  pick(on: boolean): void;
  /** The canvas changed, or another layer was selected. */
  update(): void;
  /** It waits for the layer's picture. */
  reading(): boolean;
  dispose(): void;
}

// As a number's own label drags: how far the pointer goes before a press is a
// drag, and to each step, in screen pixels.
const SLOP = 3;
const PER_STEP = 2;
// How long the settings rest before the last press is taken in full.
const SETTLE_MS = 140;
// How long the canvas and what is selected rest before a read ahead of a press.
const AHEAD_MS = 300;
// A picture read ahead is there sooner than this.
const SAID_MS = 150;
// Where the tip lies from the pointer, and the room it keeps to the stage's
// right and bottom edges.
const TIP = { x: 14, y: 18, across: 100, down: 28, edge: 8 };

/** What sets a press while it goes on. */
interface Course {
  look(): WandLook;
  /** Nothing more is to come. */
  settled: boolean;
  /** Called as either changes. */
  changed(): void;
}

const sameLook = (one: WandLook | undefined, other: WandLook) =>
  one?.tolerance === other.tolerance && one.connected === other.connected;

export function createCanvasWand(view: CanvasWandView, deps: CanvasWandDeps): CanvasWand {
  const { settings } = deps;
  let reader: WandReader | undefined;
  let picked = false;
  let reading = false;
  let disposed = false;

  // ---- Reading the layer ----

  // Asked again where an edit read ahead took its place meanwhile. A place
  // means nothing without its revision, so the layer is looked up once saved.
  async function read(layer: LayerSpot): Promise<WandReader> {
    for (;;) {
      const path = view.shown();
      if (path === undefined) throw new Error("No canvas is open.");
      const revision = await view.save();
      const at = view.find(layer);
      if (!at) throw new Error("The layer is gone.");
      reader ??= deps.reader();
      const key = `${path}\n${revision}\n${at.join(".")}`;
      if (await reader.read(key, view.size(), () => deps.picture(path, revision, at))) return reader;
    }
  }

  let ahead = 0;
  function readAhead(after: number): void {
    window.clearTimeout(ahead);
    if (!picked || disposed) return;
    ahead = window.setTimeout(() => {
      // A press reads for itself, and says so when that fails.
      const layer = view.layer();
      if (under === 0 && view.shown() !== undefined && layer) read(layer).catch(() => {});
    }, after);
  }

  // ---- What a press takes ----

  // Each one waits for the one before to finish, and joins what that left.
  let last: Promise<void> = Promise.resolve();
  let under = 0;
  function queue(start: () => { taking: AreaTaking; at: LayerPress } | undefined, course: Course): Promise<void> {
    under++;
    last = last.then(async () => {
      const begun = disposed ? undefined : start();
      try {
        if (begun) await run(begun.taking, begun.at, course);
      } catch {
        if (begun?.taking.over === false) {
          begun.taking.drop();
          view.announce("The wand couldn't read the layer. Try again.");
        }
      } finally {
        under--;
      }
    });
    return last;
  }

  async function run(taking: AreaTaking, at: LayerPress, course: Course): Promise<void> {
    const from = view.origin();
    // The canvas may move all its layers while the wand is at it.
    const since = () => ({ x: view.origin().x - from.x, y: view.origin().y - from.y });
    const wand = await readSaid(at.layer);
    if (taking.over) return;
    await wand.press({ at, parts: taking.parts, takes: taking.takes });
    let shown: WandLook | undefined;
    while (!taking.over && !course.settled) {
      const look = course.look();
      if (sameLook(shown, look)) {
        await new Promise<void>((resolve) => {
          course.changed = resolve;
        });
        continue;
      }
      shown = look;
      const shape = await wand.show(look);
      taking.show(shape && movedArea(shape, since()));
    }
    if (taking.over) return;
    const area = await wand.take(course.look());
    view.begin();
    taking.end(area && movedSelection(area, since()));
  }

  async function readSaid(layer: LayerSpot): Promise<WandReader> {
    const said = window.setTimeout(() => say(true), SAID_MS);
    try {
      return await read(layer);
    } finally {
      window.clearTimeout(said);
      say(false);
    }
  }
  function say(on: boolean): void {
    if (reading === on) return;
    reading = on;
    view.changed();
  }

  // ---- A press ----

  const tip = el("div", "overlay-label canvas-wand-tip");
  tip.setAttribute("aria-hidden", "true");
  tip.hidden = true;

  function showTip({ clientX, clientY }: PointerEvent, tolerance: number): void {
    const stage = tip.parentElement?.getBoundingClientRect();
    if (!stage) return;
    const within = (at: number, most: number) => Math.max(TIP.edge, Math.min(most, at));
    const x = within(clientX - stage.left + TIP.x, stage.width - TIP.across);
    const y = within(clientY - stage.top + TIP.y, stage.height - TIP.down);
    tip.textContent = `Tolerance ${tolerance}`;
    tip.style.transform = `translate(${x}px, ${y}px)`;
    tip.hidden = false;
  }

  function press(event: PointerEvent): void {
    settle();
    asked = undefined;
    const at = view.toCanvas(event.clientX, event.clientY);
    // Another may be selected by the time the press before this one is done.
    const layer = view.layer();
    const start = settings.get().tolerance;
    let tolerance = start;
    let dragged = false;
    let taking: AreaTaking | undefined;
    const course: Course = { look: () => ({ ...settings.get(), tolerance }), settled: false, changed: () => {} };

    const moved = (moveEvent: PointerEvent) => {
      const by = moveEvent.clientX - event.clientX;
      dragged ||= Math.abs(by) >= SLOP;
      if (!dragged || taking?.over) return;
      tolerance = Math.max(0, Math.min(MOST_TOLERANCE, start + Math.round(by / PER_STEP)));
      if (tolerance !== settings.get().tolerance) settings.set({ ...settings.get(), tolerance });
      showTip(moveEvent, tolerance);
      course.changed();
    };
    const lifted = () => {
      window.removeEventListener("pointermove", moved);
      window.removeEventListener("pointerup", lifted);
      window.removeEventListener("pointercancel", cancelled);
      tip.hidden = true;
      course.settled = true;
      course.changed();
    };
    const cancelled = () => {
      taking?.drop();
      lifted();
    };
    window.addEventListener("pointermove", moved);
    window.addEventListener("pointerup", lifted);
    window.addEventListener("pointercancel", cancelled);

    const taken = queue(() => {
      const begun = begin(event, at, layer);
      taking = begun?.taking;
      return begun;
    }, course);
    // Dropped, it puts back the tolerance it dragged from.
    void taken.then(() => {
      if (dragged && taking?.dropped) settings.set({ ...settings.get(), tolerance: start });
    });
  }

  // The taking a press starts; none where there is nothing to read.
  function begin(
    event: PointerEvent,
    at: AreaPoint,
    layer: LayerSpot | undefined,
  ): { taking: AreaTaking; at: LayerPress } | undefined {
    const { width, height } = view.size();
    // Past the canvas's edge a click deselects, as the other tools' does.
    if (at.x < 0 || at.y < 0 || at.x >= width || at.y >= height) {
      if (!event.shiftKey && !event.altKey) view.area.clear();
      return undefined;
    }
    if (view.shown() === undefined) {
      view.announce("Switch to Edited to use the wand.");
      return undefined;
    }
    if (!layer) {
      view.announce(`${WAND_NEEDS_LAYER}.`);
      return undefined;
    }
    return { taking: view.area.take(event), at: { ...at, layer } };
  }

  // ---- Its settings ----

  // The slider under way, not kept yet.
  let trying: number | undefined;
  const lookNow = (): WandLook => ({ ...settings.get(), ...(trying !== undefined && { tolerance: trying }) });

  // The last press taken again, as the settings move: only while the layer it
  // read is the selected one, since they are for the next press on another.
  let again: Course | undefined;
  // How it was last taken again: a slider let go asks for the same once more.
  let asked: WandLook | undefined;
  let resting = 0;
  function retake(): void {
    if (sameLook(asked, lookNow())) return;
    asked = lookNow();
    if (!again) {
      again = { look: lookNow, settled: false, changed: () => {} };
      void queue(() => {
        const pressed = view.area.selected()?.parts.at(-1)?.press;
        const layer = view.layer();
        if (!pressed || !layer || !sameSpot(pressed.layer, layer)) return undefined;
        const from = view.area.retake();
        return from && { taking: from.taking, at: from.press };
      }, again);
    }
    again.changed();
    window.clearTimeout(resting);
    resting = window.setTimeout(settle, SETTLE_MS);
  }
  function settle(): void {
    window.clearTimeout(resting);
    if (!again) return;
    again.settled = true;
    again.changed();
    again = undefined;
  }

  const element = el("div", "canvas-wand");
  const tolerance = createSliderRow({
    label: "Tolerance",
    filled: true,
    min: 0,
    max: MOST_TOLERANCE,
    reset: WAND_DEFAULTS.tolerance,
    unit: "",
    preview(value) {
      trying = value;
      retake();
    },
    change(value) {
      trying = undefined;
      settings.set({ ...settings.get(), tolerance: value });
      retake();
    },
    cancel() {
      if (trying === undefined) return;
      trying = undefined;
      retake();
    },
  });
  const connected = createSwitch("Connected areas only", settings.get().connected, (on) => {
    settings.set({ ...settings.get(), connected: on });
    retake();
  });
  const connectedRow = el("div", "canvas-wand-switch");
  connectedRow.append(el("span", undefined, "Connected areas only"), connected);
  element.append(tolerance.element, connectedRow);
  const offSettings = settings.subscribe((look) => {
    tolerance.show(look.tolerance);
    connected.setAttribute("aria-checked", String(look.connected));
  });

  return {
    element,
    tip,
    press,
    pick(on) {
      if (picked === on) return;
      picked = on;
      if (on) readAhead(0);
      else {
        settle();
        reader?.rest();
      }
    },
    update: () => readAhead(AHEAD_MS),
    reading: () => reading,
    dispose() {
      disposed = true;
      window.clearTimeout(ahead);
      settle();
      offSettings();
      reader?.dispose();
    },
  };
}
