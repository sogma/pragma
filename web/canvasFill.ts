// Generative fill on the canvas on screen: the buttons under a finished
// selection, a mask's among them, the card a fill opens, the areas being
// filled and the canvas's rows in the Tools tab. What it needs of the canvas
// comes through `CanvasFillView`, so the pane alone reads and writes the
// document.
import type { CanvasFillResponse } from "../src/protocol/api.ts";
import { type AreaPoint, type AreaShape, areaBox, movedArea } from "../src/protocol/canvasArea.ts";
import { dirnameOf } from "../src/protocol/rootedPath.ts";
import { postCanvasFill, rawFileUrl } from "./core/apiClient.ts";
import type { LayerSpot } from "./core/canvasLayerTree.ts";
import {
  cancelButton,
  type EndedParts,
  elapsed,
  endedRow,
  type JobPictures,
  type LiveParts,
  liveRow,
  section,
} from "./flow/jobRows.ts";
import type { CanvasArea } from "./lib/canvasArea.ts";
import {
  type AreaMasking,
  type AreaOffer,
  createCanvasFillCard,
  type FillAnchor,
  type FillCardNeighbors,
  type FillCardState,
} from "./lib/canvasFillCard.ts";
import { createCanvasFillMarks } from "./lib/canvasFillMarks.ts";
import { createCanvasRepair, type RepairTarget } from "./lib/canvasRepair.ts";
import type { contentFill } from "./lib/contentFill.ts";
import { versionWhen } from "./lib/dateText.ts";
import { DisposableStore } from "./lib/disposable.ts";
import { el } from "./lib/dom.ts";
import type { InlineError } from "./lib/inlineError.ts";
import { createModelPickerButton, modelNameOf, renderModelPicker, toggleModelMenu } from "./lib/modelPicker.ts";
import type { PickerMenus } from "./lib/picker.ts";
import { type CanvasFill, type CanvasFills, canvasFills, type FillAsk, isGoing } from "./services/canvasFills.ts";
import { fileThumbnails } from "./services/fileThumbnails.ts";
import type { FileWork } from "./services/fileWork.ts";
import type { ModelLists } from "./services/modelLists.ts";
import type { Setting } from "./services/settings.ts";

/** A fill's layer, as the canvas is to take it. */
export interface FillLanding {
  picture: File;
  /** What of it shows, a picture of its size; none when all of it does. */
  mask?: Blob;
  name: string;
  /** Where it is drawn, in the canvas's pixels as they are now. */
  place: { x: number; y: number; width: number; height: number };
  above: LayerSpot;
  /** The layer it hides and takes the place of, by id. */
  replaces?: string;
  /** Selects it; else what is selected stays so. */
  select: boolean;
  /** The area it was asked for, which its Undo step selects again. */
  area?: AreaShape;
}

/** What a fill asks of the canvas pane. */
export interface CanvasFillView {
  /** The canvas shown, by space path, once it is read. */
  shown(): string | undefined;
  /** Whether it takes an edit now. */
  canEdit(): boolean;
  area: Pick<CanvasArea, "current" | "set" | "clear" | "busy" | "pathOf">;
  toStage(point: AreaPoint): AreaPoint;
  /** How far the canvas has moved all its layers since it was opened. */
  origin(): AreaPoint;
  /** What a new layer goes above: the selected layer, else the top one. */
  above(): LayerSpot;
  /** Where the layer a spot names is now; its old place for one gone. */
  find(spot: LayerSpot): readonly number[];
  has(layer: string): boolean;
  selected(): string | undefined;
  /** Selects a layer by id; false when the canvas has none. */
  select(layer: string): boolean;
  /** The box a layer is drawn in, in canvas pixels; none for a hidden one. */
  boxOf(layer: string): DOMRect | undefined;
  /** What the selected area can do for the selected layer's mask. */
  masking(): AreaMasking;
  repair(): RepairTarget | undefined;
  /** Gives the selected layer a mask that shows the selected area alone. */
  addMask(): void;
  /** Has the picked mask show the selected area, or hide it. */
  showArea(shows: boolean): void;
  /** Writes what is still unsaved, and gives the revision on disk. */
  save(): Promise<string>;
  /** Adds the layer, giving its id, the name it took and the file it draws;
   * undefined while the canvas can't take one: another shown, or an edit
   * under way. */
  land(landing: FillLanding): Promise<{ layer: string; name: string; file?: string } | undefined>;
  /** Gives the canvas the keyboard. */
  focus(): void;
  announce(text: string): void;
}

export interface CanvasFillDeps {
  models: Pick<ModelLists, "get" | "load" | "defaultOf" | "subscribe">;
  /** The model picked for fills; "" follows the default image model. */
  model: Pick<Setting<string>, "get" | "set" | "subscribe">;
  contextMenu: PickerMenus;
  fileWork: Pick<FileWork, "start">;
  /** Opens a picker of the images a model takes, under `anchor`. */
  pickImage(anchor: HTMLElement, label: string, reveal: string, onPick: (path: string) => void): void;
  request?: typeof postCanvasFill;
  contentFill?: typeof contentFill;
  fills?: CanvasFills;
  pictures?: JobPictures;
}

export interface CanvasFillControls {
  /** The buttons and the card, over the stage. */
  readonly elements: readonly HTMLElement[];
  /** The areas being filled, on the stage. */
  readonly marks: HTMLElement;
  /** The canvas's fills, for the Tools tab. */
  readonly tools: HTMLElement;
  /** The canvas, its selected layer or its selected area changed. */
  update(): void;
  /** The view moved over the canvas, or the stage was resized. */
  moved(): void;
  isOpen(): boolean;
  cancelRepair(): boolean;
  close(): void;
  dispose(): void;
}

// How long a canvas that couldn't take a layer is left before it is asked
// again, and how often one that refused it is asked in all.
const RETRY_MS = 1000;
const LANDING_TRIES = 3;
const NAME_LENGTH = 40;
const NO_FILLER = "None of your models can fill part of a picture.";

/** A layer's name from its prompt: the first words that fit. */
export function fillName(prompt: string): string {
  const words = prompt.replace(/\s+/g, " ").trim();
  if (words.length <= NAME_LENGTH) return words;
  const cut = words.slice(0, NAME_LENGTH + 1);
  const end = cut.lastIndexOf(" ");
  return (end > 0 ? cut.slice(0, end) : cut.slice(0, NAME_LENGTH)).replace(/[\s,.;:–-]+$/, "");
}

function pictureFile(data: string): File {
  return new File([Uint8Array.from(atob(data), (byte) => byte.charCodeAt(0))], "fill.png", { type: "image/png" });
}

export function createCanvasFill(
  view: CanvasFillView,
  deps: CanvasFillDeps,
  neighbors: FillCardNeighbors,
): CanvasFillControls {
  const { models, model: picked } = deps;
  const fills = deps.fills ?? canvasFills();
  const pictures = deps.pictures ?? fileThumbnails();
  const request = deps.request ?? postCanvasFill;
  const store = new DisposableStore();

  // What the card is about: the selected area, a fill that is going, or the
  // layer a fill added, which Try again replaces.
  type Subject = { kind: "area" } | { kind: "fill"; id: number } | { kind: "layer"; layer: string; ask: FillAsk };
  let subject: Subject | undefined;
  let error: InlineError | undefined;
  let path: string | undefined;

  const list = () => models.get("image");
  const fillers = () => list()?.models.filter((model) => model.fills) ?? [];

  // The model a fill goes to: the one picked while it's listed, else the
  // default where it can fill, else the first that can. "" while the list is
  // out, which leaves the choice and any refusal to the host.
  function modelRef(): string {
    const able = fillers();
    const wanted = [picked.get(), models.defaultOf("image")];
    return (wanted.map((ref) => able.find(({ id }) => id === ref)).find(Boolean) ?? able[0])?.id ?? "";
  }

  const modelButton = createModelPickerButton("flat-button canvas-fill-model");
  modelButton.addEventListener("click", () => {
    const known = list();
    toggleModelMenu(
      deps.contextMenu,
      modelButton,
      { models: fillers(), providers: known?.providers ?? [] },
      {
        stored: modelRef(),
        pick: (ref) => picked.set(ref),
        settingsRow: true,
        ...(known && fillers().length === 0 && { empty: NO_FILLER }),
      },
      { ariaLabel: "Model" },
    );
  });

  const repair = createCanvasRepair(drawCard, close, deps.contentFill);
  const card = createCanvasFillCard(
    {
      modelButton,
      repair: repair.element,
      startRepair() {
        const target = view.repair();
        if (target) void repair.start(target);
      },
      imageUrl: rawFileUrl,
      open() {
        subject = { kind: "area" };
        models.load("image");
        update();
        card.focus();
      },
      addMask: () => pressed(view.addMask),
      showArea: (shows) => pressed(() => view.showArea(shows)),
      close,
      ask,
      stop() {
        if (subject?.kind === "fill") fills.cancel(subject.id);
      },
      addImage(anchor) {
        if (path === undefined) return;
        const shownFor = path;
        deps.pickImage(anchor, "Choose a reference image", dirnameOf(path), (image) => {
          const { prompt, references } = card.draft();
          if (path !== shownFor || references.includes(image)) return;
          card.setDraft({ prompt, references: [...references, image] });
          update();
        });
      },
      edited: () => update(),
    },
    neighbors,
  );
  const marks = createCanvasFillMarks();

  // The button pressed goes with the area, so the canvas takes the keyboard.
  function pressed(run: () => void): void {
    run();
    view.focus();
  }

  const since = (from: AreaPoint): AreaPoint => {
    const now = view.origin();
    return { x: now.x - from.x, y: now.y - from.y };
  };

  function onStage(left: number, top: number, right: number, bottom: number): FillAnchor {
    const start = view.toStage({ x: left, y: top });
    const end = view.toStage({ x: right, y: bottom });
    return { left: start.x, top: start.y, right: end.x, bottom: end.y };
  }

  function overArea(shape: AreaShape): FillAnchor {
    const { x, y, width, height } = areaBox(shape);
    return onStage(x, y, x + width, y + height);
  }

  function anchor(): FillAnchor | undefined {
    if (subject?.kind === "fill") {
      const ask = fills.get(subject.id)?.ask;
      return ask && overArea(movedArea(ask.area, since(ask.origin)));
    }
    if (subject?.kind === "layer") {
      const box = view.boxOf(subject.layer);
      return box && onStage(box.left, box.top, box.right, box.bottom);
    }
    const area = view.area.current();
    return area && overArea(area);
  }

  const going = () => (path === undefined ? [] : fills.of(path).filter(isGoing));
  const seconds = ({ startedAt }: CanvasFill) => Math.floor((Date.now() - startedAt) / 1000);

  // ---- The card ----

  function askState(): FillCardState {
    const { prompt, references } = card.draft();
    const able = fillers();
    const none = list() !== undefined && able.length === 0;
    const limit = able.find(({ id }) => id === modelRef())?.references?.image;
    return {
      kind: "ask",
      action: subject?.kind === "layer" || error ? "Try again" : "Generate",
      canAsk: prompt !== "" && !none && view.canEdit(),
      // The canvas and the mask go as two of the images a model counts.
      canAddImage: limit === undefined || references.length < limit - 2,
      error: none ? noModel : error,
    };
  }
  const noModel: InlineError = { message: NO_FILLER, need: { kind: "defaultModel", output: "image" } };

  function showing(): FillCardState | AreaOffer | undefined {
    if (path === undefined) return undefined;
    if (subject?.kind === "fill") {
      const fill = fills.get(subject.id);
      return fill && { kind: "going", seconds: seconds(fill) };
    }
    if (subject?.kind === "layer") return askState();
    if (view.area.busy() || !view.area.current()) return undefined;
    // Open, it stays through a moment that takes no edit, as another fill's
    // layer being written is: hidden, it would lose the words being typed.
    if (subject) return askState();
    if (!view.canEdit()) return undefined;
    return {
      kind: "offer",
      masking: view.masking(),
      repair: repair.isOpen() ? "open" : view.repair() ? "available" : undefined,
    };
  }

  function drawCard(): void {
    const at = anchor();
    if (at) card.place(at);
    card.show(at && showing());
  }

  // The card goes with what it is about: the area cleared, another one drawn
  // beside a fill, or another layer picked than the one it made.
  function follow(): void {
    const drawn = view.area.busy() || view.area.current() !== undefined;
    const gone =
      (subject?.kind === "area" && !drawn) ||
      (subject?.kind === "fill" && drawn) ||
      (subject?.kind === "layer" &&
        (drawn || view.selected() !== subject.layer || view.boxOf(subject.layer) === undefined));
    if (gone) leave();
  }

  // An area's prompt stays for the next opening; a fill's or a layer's went
  // with what it made.
  function leave(): void {
    if (subject?.kind !== "area") card.setDraft({ prompt: "", references: [] });
    subject = undefined;
    error = undefined;
  }

  function close(): void {
    const held = card.holdsFocus();
    if (repair.isOpen()) repair.clear();
    else leave();
    update();
    if (held) view.focus();
  }

  function update(): void {
    repair.follow();
    const shown = view.shown();
    if (shown !== path) {
      path = shown;
      subject = undefined;
      error = undefined;
      card.setDraft({ prompt: "", references: [] });
    }
    follow();
    renderModelPicker(modelButton, modelRef(), list(), { role: "Model", none: "No model" });
    drawCard();
    drawMarks();
    drawTools();
    tick();
    void land();
  }

  function drawMarks(): void {
    marks.show(going().map(({ id, ask }) => ({ id, path: view.area.pathOf(movedArea(ask.area, since(ask.origin))) })));
  }

  function moved(): void {
    const at = anchor();
    if (at) card.place(at);
    drawMarks();
  }

  // ---- A fill, from asked to added ----

  function ask(): void {
    const { prompt, references } = card.draft();
    const area = view.area.current();
    if (path === undefined || !view.canEdit() || !prompt) return;
    const common = { prompt, references, model: modelRef() };
    if (subject?.kind === "layer") {
      start({ ...subject.ask, ...common, replaces: subject.layer });
    } else if (subject?.kind === "area" && area) {
      start({ ...common, area, origin: view.origin(), above: view.above() });
    }
  }

  function start(asked: FillAsk): void {
    if (path === undefined) return;
    const target = path;
    const work = deps.fileWork.start("Filling", target);
    work.callStarted(asked.model);
    const id = fills.start(target, asked, (signal) => send(target, asked, signal).finally(() => work.end()));
    subject = { kind: "fill", id };
    error = undefined;
    view.area.clear();
    update();
  }

  // Sent as the canvas is once saved, which may have moved its layers since
  // the area was taken. The answer's place goes back to the area's own
  // origin, so all a fill keeps counts from one.
  async function send(target: string, asked: FillAsk, signal: AbortSignal): Promise<CanvasFillResponse> {
    const revision = await view.save();
    signal.throwIfAborted();
    if (view.shown() !== target) throw new Error("The canvas was closed before it was sent.");
    const by = since(asked.origin);
    // Another try is drawn from what lies beneath the last one, not from it.
    const { replaces } = asked;
    const last = replaces !== undefined && view.has(replaces) ? view.find({ id: replaces, at: [0] }) : undefined;
    const above = last ? [...last.slice(0, -1), last[last.length - 1] + 1] : [...view.find(asked.above)];
    // The model takes a binary mask. Send the half-strength outline and
    // keep the full coverage locally for undo and for another tool.
    const area = movedArea(asked.area, by);
    const made = await request(
      {
        path: target,
        revision,
        area: area.kind === "outlines" ? { kind: area.kind, outlines: area.outlines } : area,
        above,
        prompt: asked.prompt,
        ...(asked.model && { model: asked.model }),
        ...(asked.references.length && { references: [...asked.references] }),
      },
      signal,
    );
    return { ...made, place: { ...made.place, x: made.place.x - by.x, y: made.place.y - by.y } };
  }

  // A made picture is paid for, so a canvas that is busy is asked again
  // rather than the picture dropped; so is one whose save failed, a few times.
  const refused = new Map<number, number>();
  let landing = false;
  let retry = 0;
  async function land(): Promise<void> {
    window.clearTimeout(retry);
    if (landing || path === undefined) return;
    const fill = fills.of(path).findLast(({ state }) => state.stage === "made");
    if (fill?.state.stage !== "made") return;
    const { id, ask } = fill;
    const { made } = fill.state;
    const by = since(ask.origin);
    const followed = subject?.kind === "fill" && subject.id === id;
    landing = true;
    try {
      const added = await view.land({
        picture: pictureFile(made.data),
        mask: made.mask === undefined ? undefined : pictureFile(made.mask),
        name: fillName(ask.prompt),
        place: { ...made.place, x: made.place.x + by.x, y: made.place.y + by.y },
        above: ask.above,
        replaces: ask.replaces,
        select: followed,
        ...(followed && ask.replaces === undefined && { area: movedArea(ask.area, by) }),
      });
      if (added) fills.settle(id, { stage: "added", ...added });
    } catch (failure) {
      const tries = (refused.get(id) ?? 0) + 1;
      refused.set(id, tries);
      if (tries >= LANDING_TRIES) {
        const message = failure instanceof Error ? failure.message : "The layer couldn't be added.";
        fills.settle(id, { stage: "failed", message });
      }
    } finally {
      landing = false;
    }
    drawCard();
    if (going().some(({ state }) => state.stage === "made")) {
      window.clearTimeout(retry);
      retry = window.setTimeout(() => void land(), RETRY_MS);
    }
  }

  // The card follows its own fill to how it ended. One stopped or failed
  // gives back what it was asked for: the area, or the layer it would have
  // replaced.
  function ended(): void {
    const fill = subject?.kind === "fill" ? fills.get(subject.id) : undefined;
    if (!fill || isGoing(fill)) return;
    const { ask, state } = fill;
    if (state.stage === "added") {
      subject = { kind: "layer", layer: state.layer, ask };
      return;
    }
    error =
      state.stage === "failed"
        ? { message: state.need ? state.message : `${state.message} Your picture hasn't changed.`, need: state.need }
        : undefined;
    if (ask.replaces !== undefined && view.select(ask.replaces)) {
      subject = { kind: "layer", layer: ask.replaces, ask };
      return;
    }
    subject = { kind: "area" };
    view.area.set(movedArea(ask.area, since(ask.origin)));
  }

  // ---- The Tools tab ----

  const tools = el("div", "flow-jobs");
  tools.toggleAttribute("data-empty", true);
  // Each going fill's line that counts, changed in place: a row drawn again
  // each second would drop a selection in it.
  const stages = new Map<number, HTMLElement>();
  let drawn: readonly unknown[] = [];

  const settingsOf = (ask: FillAsk) => (ask.model ? modelNameOf(ask.model, list()) : "Default image model");
  const shapeOf = (ask: FillAsk) => {
    const { width, height } = areaBox(ask.area);
    return `${Math.max(1, Math.round(width))}:${Math.max(1, Math.round(height))}`;
  };
  const stageOf = (fill: CanvasFill) => `Filling · ${elapsed(Date.now() - fill.startedAt)}`;
  const titleOf = (fill: CanvasFill) => `Generative fill · started ${versionWhen(fill.startedAt)}`;

  function goingRow(fill: CanvasFill): HTMLElement {
    const { ask } = fill;
    const parts: LiveParts = {
      title: titleOf(fill),
      detail: ask.prompt,
      settings: settingsOf(ask),
      aspectRatio: shapeOf(ask),
      stage: stageOf(fill),
      problem: false,
    };
    const row = liveRow(parts);
    const stage = row.querySelector<HTMLElement>(".flow-jobs-stage");
    if (stage) stages.set(fill.id, stage);
    row.append(cancelButton("Cancel this fill", async () => fills.cancel(fill.id)));
    return row;
  }

  function endedParts(fill: CanvasFill): EndedParts {
    const { ask, state } = fill;
    const parts = { kind: "image" as const, settings: settingsOf(ask), aspectRatio: shapeOf(ask) };
    if (state.stage === "added") {
      const { layer, name, file } = state;
      return {
        ...parts,
        look: "saved",
        title: name,
        stage: `Added at ${versionWhen(fill.endedAt ?? fill.startedAt)}`,
        file,
        opens: {
          tooltip: "Select its layer",
          run() {
            if (!view.select(layer)) view.announce("That layer isn't on the canvas any more.");
          },
        },
      };
    }
    const title = titleOf(fill);
    if (state.stage === "failed") return { ...parts, look: "failed", title, stage: state.message };
    return { ...parts, look: "cancelled", title, stage: "Cancelled" };
  }

  function drawTools(): void {
    const all = path === undefined ? [] : fills.of(path);
    const next = [list(), ...all];
    if (next.length === drawn.length && next.every((each, index) => each === drawn[index])) return;
    drawn = next;
    if (all.length > 0) models.load("image");
    stages.clear();
    const running = all.filter(isGoing);
    const done = all.filter((fill) => !isGoing(fill));
    const parts: HTMLElement[] = [];
    if (running.length > 0) parts.push(section("Running", running.map(goingRow)));
    if (done.length > 0) {
      parts.push(
        section(
          "Finished",
          done.map((fill) => endedRow(endedParts(fill), pictures)),
        ),
      );
    }
    tools.replaceChildren(...parts);
    tools.toggleAttribute("data-empty", parts.length === 0);
    if (running.length > 0) tools.dataset.running = String(running.length);
    else delete tools.dataset.running;
  }

  // ---- The seconds ----

  let ticking = 0;
  function tick(): void {
    window.clearInterval(ticking);
    if (going().length === 0) return;
    ticking = window.setInterval(() => {
      for (const fill of going()) {
        const stage = stages.get(fill.id);
        if (stage) stage.textContent = stageOf(fill);
      }
      if (subject?.kind === "fill") card.show(showing());
    }, 1000);
  }

  store.add(models.subscribe(() => update()));
  store.add(picked.subscribe(() => update()));
  store.add(
    fills.subscribe(() => {
      ended();
      update();
    }),
  );
  store.add(() => {
    window.clearInterval(ticking);
    window.clearTimeout(retry);
  });

  return {
    elements: [card.buttons, card.element],
    marks: marks.element,
    tools,
    update,
    moved,
    isOpen: () => subject !== undefined || repair.isOpen(),
    cancelRepair() {
      if (!repair.isOpen()) return false;
      close();
      return true;
    },
    close,
    dispose() {
      repair.clear();
      store.dispose();
    },
  };
}
