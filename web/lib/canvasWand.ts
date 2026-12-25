// The Magic wand tool on a canvas: its press, which a drag sideways gives
// another tolerance, and its settings in the Controls tab, which take the last
// press again. It reads the canvas as saved, drawn whole, so every layer that
// shows counts, with its effects and blends.
import { type AreaPoint, movedArea } from "../../src/protocol/canvasArea.ts";
import type { Setting } from "../services/settings.ts";
import { joined, movedSelection, selectionOf } from "./areaParts.ts";
import type { AreaTaking, CanvasArea } from "./canvasArea.ts";
import { el } from "./dom.ts";
import { createSliderRow } from "./sliderRow.ts";
import { createSwitch } from "./toggleRow.ts";
import type { WandReader } from "./wandReader.ts";
import { MOST_TOLERANCE, WAND_DEFAULTS } from "./wandSettings.ts";
import type { WandLook } from "./wandTaker.ts";

/** What the wand asks of the canvas pane. */
export interface CanvasWandView {
  area: Pick<CanvasArea, "take" | "retake" | "clear">;
  /** What is selected next is an Undo step of its own, though the press it
   * answers may be some time ago. */
  begin(): void;
  /** The canvas shown, by space path; none while it can't be read. */
  shown(): string | undefined;
  size(): { width: number; height: number };
  hasLayers(): boolean;
  toCanvas(clientX: number, clientY: number): AreaPoint;
  /** How far the canvas has moved all its layers since it was opened. */
  origin(): AreaPoint;
  /** Writes what is still unsaved, and gives the revision on disk. */
  save(): Promise<string>;
  picture(path: string, revision: string): Promise<Blob>;
  announce(text: string): void;
  /** What the status bar says of it changed. */
  changed(): void;
}

export interface CanvasWandDeps {
  settings: Setting<WandLook>;
  reader(): WandReader;
}

export interface CanvasWand {
  /** Its settings, for the Controls tab. */
  readonly element: HTMLElement;
  /** The tolerance beside the pointer while a drag sets it, for the stage. */
  readonly tip: HTMLElement;
  press(event: PointerEvent): void;
  /** Whether it is the tool picked. Picked, it reads the canvas ahead of the
   * first press, and again as the canvas changes. */
  pick(on: boolean): void;
  /** The canvas changed. */
  update(): void;
  /** It waits for the canvas's picture. */
  reading(): boolean;
  dispose(): void;
}

// As a number's own label drags: how far the pointer goes before a press is a
// drag, and to each step, in screen pixels.
const SLOP = 3;
const PER_STEP = 2;
// How long the settings rest before the last press is taken in full.
const SETTLE_MS = 140;
// How long the canvas rests before it is read ahead of a press.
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

  // ---- Reading the canvas ----

  // Asked again where an edit read ahead took its place meanwhile.
  async function read(): Promise<WandReader> {
    for (;;) {
      const path = view.shown();
      if (path === undefined) throw new Error("No canvas is open.");
      const revision = await view.save();
      reader ??= deps.reader();
      if (await reader.read(`${path}\n${revision}`, view.size(), () => view.picture(path, revision))) return reader;
    }
  }

  let ahead = 0;
  function readAhead(after: number): void {
    window.clearTimeout(ahead);
    if (!picked || disposed) return;
    ahead = window.setTimeout(() => {
      // A press reads for itself, and says so when that fails.
      if (under === 0 && view.shown() !== undefined && view.hasLayers()) read().catch(() => {});
    }, after);
  }

  // ---- What a press takes ----

  // Each one waits for the one before to finish, and joins what that left.
  let last: Promise<void> = Promise.resolve();
  let under = 0;
  function queue(start: () => { taking: AreaTaking; at: AreaPoint } | undefined, course: Course): Promise<void> {
    under++;
    last = last.then(async () => {
      const begun = disposed ? undefined : start();
      try {
        if (begun) await run(begun.taking, begun.at, course);
      } catch {
        if (begun?.taking.over === false) {
          begun.taking.drop();
          view.announce("The wand couldn't read the canvas. Try again.");
        }
      } finally {
        under--;
      }
    });
    return last;
  }

  async function run(taking: AreaTaking, at: AreaPoint, course: Course): Promise<void> {
    const from = view.origin();
    // The canvas may move all its layers while the wand is at it.
    const since = () => ({ x: view.origin().x - from.x, y: view.origin().y - from.y });
    const wand = await readSaid();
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

  async function readSaid(): Promise<WandReader> {
    const said = window.setTimeout(() => say(true), SAID_MS);
    try {
      return await read();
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
      taking = begin(event, at);
      return taking && { taking, at };
    }, course);
    // Dropped, it puts back the tolerance it dragged from.
    void taken.then(() => {
      if (dragged && taking?.dropped) settings.set({ ...settings.get(), tolerance: start });
    });
  }

  // The taking a press starts; none where it needs no picture.
  function begin(event: PointerEvent, at: AreaPoint): AreaTaking | undefined {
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
    const taking = view.area.take(event);
    if (view.hasLayers()) return taking;
    // Nothing on it to tell apart: all of it.
    const shape = { kind: "rectangle", x: 0, y: 0, width, height } as const;
    taking.end(joined(selectionOf(taking.parts), { shape, ...(taking.takes && { takes: true }) }));
    return undefined;
  }

  // ---- Its settings ----

  // The slider under way, not kept yet.
  let trying: number | undefined;
  const lookNow = (): WandLook => ({ ...settings.get(), ...(trying !== undefined && { tolerance: trying }) });

  // The last press taken again, as the settings move.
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
