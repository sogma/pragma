// The changes to a canvas's 3D objects, and to the layers it gives
// depth, that need new pictures. Each waits here, shown live on the stage, till
// every picture it needs is drawn, and then lands as one edit: one Undo step
// and one save, or none at all.
import type { CanvasLayerModel } from "../src/protocol/api.ts";
import {
  drawsSnapshot,
  type ExtrudedLayer,
  extrudedPaths,
  extrusionLook,
  extrusionMark,
  flatSize,
  type SnapshotBox,
  type SnapshotLayer,
  shownExtrusion,
  snapshotOf,
} from "../src/protocol/canvasExtrusion.ts";
import type { CanvasLayer, CanvasObjectLayer, CanvasTextLayer } from "../src/protocol/canvasFile.ts";
import {
  DEFAULT_LIGHT,
  lightInUse,
  lightValue,
  type ObjectLight,
  shownGroundShadow,
  snapshotMark,
} from "../src/protocol/canvasObject.ts";
import { basenameOf } from "../src/protocol/rootedPath.ts";
import { type LayerNode, type LayerPath, layerNodes, replaceAt } from "./core/canvasLayerTree.ts";
import { isOutOfDate } from "./core/canvasObjects.ts";
import { el } from "./lib/dom.ts";
import { UnreadableModel } from "./lib/modelFile.ts";
import type { ObjectDetail } from "./lib/objectDetail.ts";
import type { ObjectLook } from "./lib/objectStage.ts";
import { ModelClosed, No3D, type ObjectDrawings, type SolidSource } from "./services/objectDrawings.ts";
import type { DrawnPicture, PaintedImages } from "./services/paintedImages.ts";

type Size = { width: number; height: number };

/** What pictures are drawn from: a canvas's size, its layers and its light. */
export interface ObjectScene extends Size {
  layers: readonly CanvasLayer[];
  light: ObjectLight;
  /** What a change of the canvas's size gives it besides. Left out, it keeps
   * its own. */
  ppi?: number | null;
  infinite?: boolean;
}

export interface ObjectChange {
  label: string;
  /** Changes with one key set the same thing: a later one replaces one that
   * is still waiting for its turn. */
  key?: string;
  /** Makes the change on the canvas as it is by now. Undefined where nothing
   * is left to change. */
  apply(scene: ObjectScene): ObjectScene | undefined;
  /** Draws what is out of date or has no picture. */
  redraws?: boolean;
  /** Shows only once it lands: an object with no picture of it so far, or
   * another size of the canvas. */
  waits?: boolean;
  /** Hears that the change has landed. */
  landed?(): void;
  /** A Pen edit changes the picked point between the two views Undo keeps. */
  beforeApply?(): void;
  /** Hears why its pictures can't be drawn, in place of the user: the change
   * is dropped by then. */
  refused?(why: string): void;
}

/** What a layer is made solid from. */
export interface LayerSolid {
  source: SolidSource;
  /** What names its file's contents in a mark. Undefined until the server has
   * told them. */
  contents?: string;
}

export interface ObjectEditsDeps {
  drawings: ObjectDrawings;
  painted: Pick<PaintedImages, "addPicture">;
  /** The open canvas as its file has it, or none that takes a change. */
  scene(): (ObjectScene & { path: string }) | undefined;
  model(src: string): CanvasLayerModel | undefined;
  /** Undefined where the image isn't there. */
  solid(layer: ExtrudedLayer, canvas: Size): LayerSolid | undefined;
  /** The size an image is drawn at on a canvas of this size. */
  flat(layer: ExtrudedLayer, canvas: Size): Size | undefined;
  hasPicture(snapshot: string): boolean;
  /** Asks the server for these files as they are now. */
  lookUp(srcs: readonly string[]): Promise<void>;
  /** The folder of the images the canvas owns, as a layer writes it. */
  folder(): string | undefined;
  /** Resolves once no press is under way, which a redraw would cut off. With
   * `waits`, text being typed in is kept first: its layer may move. */
  still(waits: boolean): Promise<void>;
  /** Makes one edit of it, or says it couldn't. */
  land(next: ObjectScene, change: ObjectChange): boolean;
  /** An edit is on its way, which a save has to wait for. */
  expect(path: string, made: Promise<unknown>): void;
  /** What `shown` answers has changed, or with `tried` only what `live` does,
   * which leaves an edit being tried out as it is. */
  changed(tried: boolean): void;
  announce(text: string): void;
}

/** A layer as it is drawn while it is changed. */
export interface LiveDrawing {
  /** None while what it is made of opens: its last picture stands in. */
  canvas?: HTMLCanvasElement;
  /** The box the solid or its picture takes. */
  box?: SnapshotBox;
  /** False where the box is that of other words or lines, which tells nothing
   * of the size its layer has flat. */
  sized: boolean;
}

export interface ObjectEdits {
  /** Lands a change, after those before it. */
  land(change: ObjectChange): Promise<boolean>;
  /** The canvas with every change still on its way. */
  shown(scene: ObjectScene): ObjectScene;
  /** `tree`, an edit of the canvas's layers being tried out, with every change
   * still on its way. */
  over(tree: readonly CanvasLayer[]): readonly CanvasLayer[];
  /** The layer drawn in 3D as `layer` has it, while its picture shows it
   * otherwise. None at rest, and none till what it is made of is open. */
  live(layer: CanvasLayer, light: ObjectLight, owner: string, scale: number): LiveDrawing | undefined;
  /** The saved drawing at a finer scale. Never picks up a changed source. */
  detail(layer: SnapshotLayer, scene: Omit<ObjectScene, "layers">): ObjectDetail | undefined;
  /** What a picture of the layer drawn now is marked with. Undefined where no
   * one can say, as with a file that isn't there. */
  markOf(layer: SnapshotLayer, scene: Omit<ObjectScene, "layers">): string | undefined;
  busy(): boolean;
  /** Resolves once nothing is on its way: whether the last of it landed. */
  settled(): Promise<boolean>;
  /** Another canvas is open: what is on its way for this one is dropped. */
  drop(): void;
}

// The new pictures of one change, together: what the server takes for one
// painted image.
const MAX_CHANGE_BYTES = 192 * 1024 * 1024;
const TOO_LARGE = "The new pictures would take more than 192 MB.";
// The side of the largest square a painted image may be, 40 megapixels.
const MAX_SIDE = 6324;
// How often a change is drawn again because a file it draws from changed
// meanwhile.
const MAX_ROUNDS = 5;
// How long a layer keeps still before the solid that stood in for its own is
// made anew, in milliseconds: each step of a drag has another size.
const QUIET = 150;

type SnapshotNode = LayerNode & { layer: SnapshotLayer };

const snapshotNodes = (layers: readonly CanvasLayer[]): SnapshotNode[] =>
  layerNodes(layers).filter((node): node is SnapshotNode => drawsSnapshot(node.layer));

const pictureSide = (width: number): number => Math.max(1, Math.min(MAX_SIDE, Math.round(width)));

const lookOf = (layer: CanvasObjectLayer, light: ObjectLight): ObjectLook => {
  return {
    view: layer.view,
    light: lightInUse(layer, light),
    unlit: layer.unlit,
    shine: layer.shine,
    groundShadow: shownGroundShadow(layer),
    rotation: layer.rotation,
  };
};

const versionOf = ({ path, version }: CanvasLayerModel): string => `${path}\0${version}`;

/** The file a layer in 3D is made of, as the canvas's file writes it: none for
 * a text in a font of the computer. */
const filesOf = (layer: SnapshotLayer): string[] => (layer.kind === "object" ? [layer.model] : extrudedPaths([layer]));

interface Drawn {
  picture: DrawnPicture;
  box?: SnapshotBox;
}

interface LiveFrame extends Size {
  live: LiveDrawing & { canvas: HTMLCanvasElement };
  version: string;
  mark: string | undefined;
  scale: number;
  ending?: boolean;
}

/** How one layer is drawn, from the files as they are now. */
interface Drawer extends Pick<ObjectDetail, "open" | "drawRegion"> {
  /** Names what it is drawn from, for what can't be opened. */
  version: string;
  /** What a picture of it is marked with, once that is known. */
  mark: string | undefined;
  /** `exact` is false for a drawing of another size that stands in for it. */
  draw(target: HTMLCanvasElement, scale: number): { size: Size; box?: SnapshotBox; exact: boolean } | undefined;
  picture(): Promise<Drawn>;
}

export function createObjectEdits(deps: ObjectEditsDeps): ObjectEdits {
  const { drawings } = deps;
  let waiting: ObjectChange[] = [];
  let running: Promise<boolean> | undefined;
  // The first of those waiting, once its pictures are being drawn.
  let started: ObjectChange | undefined;
  // Counts the canvases opened, so work begun for one never lands on another.
  let canvas = 0;
  let version = 0;
  let memo: { scene: ObjectScene; version: number; shown: ObjectScene } | undefined;
  const canvases = new Map<string, LiveFrame>();
  let offLoss: (() => void) | undefined;
  let serial = 0;
  // What was asked for since the canvas opened, so a drag asks for each file
  // once: how often it turned out to have changed, or that it can't be opened.
  const asked = new Map<string, "opening" | "refused" | number>();
  // The live drawings waiting for a solid of their own, each for one at a time.
  const opening = new Set<string>();
  const quiet = new Map<string, { version: string; timer: number }>();

  function changed(): void {
    version++;
    deps.changed(false);
  }

  function frameAt(at: string): LiveFrame | undefined {
    const held = canvases.get(at);
    if (held && held.width === held.live.canvas.width && held.height === held.live.canvas.height) return held;
    canvases.delete(at);
  }

  // All a picture is drawn from but the contents of its file, which only a
  // digest says.
  function drawnFrom(layer: CanvasLayer, scene: Omit<ObjectScene, "layers">): string | undefined {
    if (!drawsSnapshot(layer)) return undefined;
    if (layer.kind === "object") return snapshotMark(layer, scene.light, layer.model);
    const named =
      layer.kind === "text" ? (layer.font ?? layer.fontFamily ?? "") : layer.kind === "shape" ? "" : layer.src;
    return extrusionMark(layer, deps.flat(layer, scene), scene.light, named);
  }

  // Undefined where the file it is made of isn't there. The server has been
  // asked for the files in `told`: a text whose font isn't among them is set in
  // the default one.
  function drawerOf(
    layer: SnapshotLayer,
    scene: Omit<ObjectScene, "layers">,
    told?: ReadonlySet<string>,
  ): Drawer | undefined {
    const { light } = scene;
    if (layer.kind === "object") {
      const model = deps.model(layer.model);
      if (!model) return undefined;
      const look = lookOf(layer, light);
      const side = pictureSide(layer.width);
      return {
        version: versionOf(model),
        mark: model.digest === undefined ? undefined : snapshotMark(layer, light, model.digest),
        open: () => drawings.open(model, look),
        drawRegion: (region) => drawings.detail({ model, look }, region),
        draw(target, scale) {
          const pixels = Math.max(1, Math.ceil(layer.width * scale));
          const drawn = drawings.draw(target, model, look, pixels);
          return drawn ? { size: { width: layer.width, height: layer.width }, exact: true } : undefined;
        },
        picture: async () => ({ picture: await drawings.picture(model, look, side) }),
      };
    }
    const solid = deps.solid(layer, scene);
    if (!solid) return undefined;
    const { source } = solid;
    const look = extrusionLook(layer, light);
    const lost = layer.kind === "text" && filesOf(layer).some((src) => told?.has(src));
    const contents = solid.contents ?? (lost ? "" : undefined);
    return {
      version: source.key,
      mark: contents === undefined ? undefined : extrusionMark(layer, deps.flat(layer, scene), light, contents),
      open: () => drawings.openSolid(source, look),
      drawRegion: (region) => drawings.detail({ source, look }, region),
      draw(target, scale) {
        const drawn = drawings.drawSolid(target, source, look, scale);
        return drawn && { size: drawn.box, ...drawn };
      },
      picture: () => drawings.pictureSolid(source, look),
    };
  }

  // Opens what a live drawing needs, its file looked up anew if it has changed.
  function open(at: string, layer: SnapshotLayer, drawer: Drawer): void {
    const key = drawer.version;
    const tries = asked.get(key) ?? 0;
    if (opening.has(at) || typeof tries !== "number" || tries >= MAX_ROUNDS) return;
    const opened = canvas;
    asked.set(key, "opening");
    opening.add(at);
    const done = (state: "refused" | number) => {
      if (opened !== canvas) return;
      asked.set(key, state);
      opening.delete(at);
      deps.changed(true);
    };
    drawer.open().then(
      () => done(0),
      async (error: unknown) => {
        if (!(error instanceof ModelClosed)) return done("refused");
        await deps.lookUp(filesOf(layer)).catch(() => undefined);
        done(tries + 1);
      },
    );
  }

  // The same once the layer has kept still for a moment.
  function openSoon(at: string, layer: SnapshotLayer, drawer: Drawer): void {
    const held = quiet.get(at);
    if (held?.version === drawer.version) return;
    window.clearTimeout(held?.timer);
    const opened = canvas;
    const timer = window.setTimeout(() => {
      quiet.delete(at);
      if (opened === canvas) open(at, layer, drawer);
    }, QUIET);
    quiet.set(at, { version: drawer.version, timer });
  }

  // The layer of the file that `layer`, of an edit not yet made, comes from.
  function savedOf(layer: CanvasLayer): CanvasLayer | undefined {
    const { key } = layer;
    const layers = deps.scene()?.layers;
    if (key === undefined || !layers) return undefined;
    return layerNodes(layers).find((node) => node.layer.key === key)?.layer;
  }

  // The last picture of a solid, grown with its layer.
  function standIn(layer: ExtrudedLayer, saved: CanvasLayer, scene: ObjectScene): LiveDrawing | undefined {
    const held = shownExtrusion(saved);
    if (!held?.snapshot || layer.kind !== saved.kind) return undefined;
    let by = { x: 1, y: 1 };
    let alike = true;
    if (layer.kind === "text" && saved.kind === "text") {
      by = { x: layer.size / saved.size, y: layer.size / saved.size };
      alike = wordsOf(layer) === wordsOf(saved);
    } else {
      const [now, before] = [deps.flat(layer, scene), deps.flat(saved as ExtrudedLayer, scene)];
      if (now && before) by = { x: now.width / before.width, y: now.height / before.height };
    }
    const { left, top, width, height } = held.box;
    const box = { left: left * by.x, top: top * by.y, width: width * by.x, height: height * by.y };
    return { box, sized: alike && keepsLines(layer, box) };
  }

  interface Due {
    path: LayerPath;
    layer: SnapshotLayer;
    drawer: Drawer;
  }

  interface Plan {
    next: ObjectScene;
    due: Due[];
    /** Why each layer left out, which keeps the picture it has, can't be
     * drawn. */
    left: string[];
  }

  // The layers `change` needs a new picture of, on the canvas as it is now.
  // `skip` says what is wrong with each one that couldn't be opened.
  function planOf(
    change: ObjectChange,
    skip: ReadonlyMap<string, string>,
    told?: ReadonlySet<string>,
  ): Plan | undefined {
    const now = deps.scene();
    const next = now && change.apply(now);
    if (!now || !next) return undefined;
    const left: string[] = [];
    const due = snapshotNodes(next.layers).flatMap(({ layer, path }): Due[] => {
      const saved = savedOf(layer);
      const held = saved && snapshotOf(saved);
      const drawer = drawerOf(layer, next, told);
      const pictured = held !== undefined && deps.hasPicture(held.snapshot);
      const mark = snapshotOf(layer)?.mark;
      const differs = !saved || drawnFrom(layer, next) !== drawnFrom(saved, now);
      const redraws = change.redraws && (!pictured || isOutOfDate(mark, drawer?.mark));
      if (!differs && !redraws) return [];
      const why = drawer ? skip.get(drawer.version) : `“${basenameOf(filesOf(layer)[0])}” is missing.`;
      if (!drawer || why !== undefined) {
        left.push(why as string);
        return [];
      }
      return pictured && mark !== undefined && drawer.mark === mark ? [] : [{ path, layer, drawer }];
    });
    return { next, due, left };
  }

  // Whether every layer the change is for was left out. A new light for the
  // whole canvas is a change all the same.
  function isLeftOut({ next, due, left }: Plan): boolean {
    const now = deps.scene();
    return !!left.length && !due.length && lightValue(next.light) === lightValue(now?.light ?? next.light);
  }

  // Dropped before anyone hears why, so what is done about it finds the canvas
  // without it.
  function refuse(change: ObjectChange, why: string, said = why): false {
    waiting = waiting.filter((each) => each !== change);
    version++;
    if (change.refused) change.refused(why);
    else deps.announce(said);
    return false;
  }

  // Draws whatever the first change still needs, until what is drawn is what
  // the canvas and its files ask for, and lands it.
  async function makeFirst(): Promise<boolean> {
    const opened = canvas;
    const made = new Map<string, Drawn>();
    const skip = new Map<string, string>();
    const told = new Set<string>();
    let drawing: string | undefined;
    const drop = () => {
      for (const { picture } of made.values()) URL.revokeObjectURL(picture.url);
      return false;
    };
    const refused = (why: string, said?: string) => {
      drop();
      return opened === canvas && refuse(started ?? waiting[0], why, said);
    };
    const undrawn = () =>
      refused(`“${drawing}” couldn't be drawn.`, `“${drawing}” couldn't be drawn, so nothing changed.`);
    try {
      for (let round = 0; round < MAX_ROUNDS; round++) {
        // Till the press ends, so its next frames aren't held up either.
        await deps.still(!!waiting[0]?.waits);
        if (opened !== canvas) return drop();
        const [change] = waiting;
        started = change;
        if (!deps.scene()) {
          deps.announce("The canvas can't be changed now, so nothing changed.");
          return drop();
        }
        const plan = planOf(change, skip, told);
        if (!plan) return drop();
        const missing = plan.due.filter(({ drawer: { mark } }) => mark === undefined || !made.has(mark));
        if (!missing.length) return isLeftOut(plan) ? refused(plan.left[0]) : finish(change, plan, made);
        for (const { layer, drawer } of missing) {
          const { mark } = drawer;
          if (mark !== undefined && made.has(mark)) continue;
          drawing = layer.name;
          try {
            await drawer.open();
            if (opened !== canvas) return drop();
            if (mark !== undefined) made.set(mark, await drawer.picture());
            // Asked for and still not told: the file is there, and can't be read.
            else if (filesOf(layer).some((src) => told.has(src)))
              throw new UnreadableModel(`“${basenameOf(filesOf(layer)[0])}” couldn't be read.`);
          } catch (error) {
            // One whose file changed is asked for again before anything lands.
            if (error instanceof UnreadableModel) skip.set(drawer.version, error.message);
            else if (!(error instanceof ModelClosed)) throw error;
          }
          if (opened !== canvas) return drop();
        }
        if (sum([...made.values()].map(({ picture }) => picture.blob.size)) > MAX_CHANGE_BYTES)
          return refused(TOO_LARGE, `${TOO_LARGE.slice(0, -1)}, so nothing changed.`);
        const files = new Set(plan.due.flatMap(({ layer }) => filesOf(layer)));
        if (files.size) await deps.lookUp([...files]);
        for (const src of files) told.add(src);
      }
      return undrawn();
    } catch (error) {
      return error instanceof No3D ? refused(error.message) : undrawn();
    }
  }

  function finish(change: ObjectChange, { next, due }: Plan, made: ReadonlyMap<string, Drawn>): boolean {
    const folder = deps.folder();
    if (due.length && folder === undefined) return false;
    const names = new Map<string, string>();
    let { layers } = next;
    for (const { path, layer, drawer } of due) {
      const mark = drawer.mark as string;
      const { picture, box } = made.get(mark) as Drawn;
      const name = names.get(mark) ?? deps.painted.addPicture(picture);
      names.set(mark, name);
      const drawn = { snapshot: `${folder}/${name}`, mark };
      layers = replaceAt(layers, path, withSnapshot(layer, drawn, box));
    }
    for (const [mark, { picture }] of made) if (!names.has(mark)) URL.revokeObjectURL(picture.url);
    // No longer on its way, or the stage would draw it twice over.
    waiting = waiting.filter((each) => each !== change);
    version++;
    const landed = deps.land({ ...next, layers }, change);
    if (landed) change.landed?.();
    return landed;
  }

  // One after another, so each is made on what the one before it left.
  async function run(): Promise<boolean> {
    let landed = true;
    while (waiting.length) {
      landed = await makeFirst();
      waiting = waiting.filter((each) => each !== started);
      started = undefined;
      changed();
    }
    running = undefined;
    drawings.rest();
    canvases.clear();
    return landed;
  }

  function shown(scene: ObjectScene): ObjectScene {
    if (!waiting.length) return scene;
    const alike = (["width", "height", "layers", "light"] as const).every((key) => memo?.scene[key] === scene[key]);
    if (memo?.version === version && alike) return memo.shown;
    const all = waiting.reduce((now, change) => (change.waits ? now : (change.apply(now) ?? now)), scene);
    memo = { scene, version, shown: all };
    return all;
  }

  return {
    land(change) {
      // One that needs no drawing is an edit like any other.
      if (!waiting.length) {
        const plan = planOf(change, new Map());
        if (!plan) return Promise.resolve(false);
        if (!plan.due.length) {
          if (!isLeftOut(plan)) return Promise.resolve(finish(change, plan, new Map()));
          refuse(change, plan.left[0]);
          // Settings that show the value refused go back.
          changed();
          return Promise.resolve(false);
        }
      }
      const last = waiting.at(-1);
      if (last && last !== started && change.key !== undefined && last.key === change.key)
        waiting[waiting.length - 1] = change;
      else waiting.push(change);
      running ??= run();
      const at = deps.scene()?.path;
      if (at !== undefined) deps.expect(at, running);
      changed();
      return running;
    },
    shown,
    over(tree) {
      const scene = deps.scene();
      if (!waiting.length || !scene) return tree;
      const pending = layerNodes(shown(scene).layers);
      return layerNodes(tree).reduce((all, { layer, path }) => {
        // What changes in a group is on the layers in it.
        const saved = layer.kind === "group" ? undefined : savedOf(layer);
        const next = pending.find((node) => node.layer.key === layer.key)?.layer;
        if (!saved || !next || next === saved) return all;
        const tried = Object.entries(layer).filter(([name, value]) => value !== saved[name as keyof typeof saved]);
        return replaceAt(all, path, { ...next, ...Object.fromEntries(tried) } as CanvasLayer);
      }, tree);
    },
    live(layer, light, owner, scale) {
      const scene = deps.scene();
      const saved = savedOf(layer);
      if (!scene || !saved || !drawsSnapshot(layer)) return undefined;
      const at = `${owner}/${layer.key}`;
      const settings = drawnFrom(layer, { ...scene, light });
      const held = frameAt(at);
      if (settings === drawnFrom(saved, scene)) {
        // Picking a menu item ends its preview just before applying it.
        // Keep the pixels for that same choice only, never as a stand-in.
        if (held && !held.ending) {
          held.ending = true;
          queueMicrotask(() => {
            if (held.ending && canvases.get(at) === held) canvases.delete(at);
          });
        }
        return undefined;
      }
      const drawer = drawerOf(layer, { ...scene, light });
      if (!drawer) return undefined;
      // A solid's source key already identifies its contents while the
      // digest for its saved picture is on the way.
      const mark = layer.kind === "object" ? drawer.mark : settings;
      if (held && mark !== undefined && held.mark === mark && held.version === drawer.version && held.scale === scale) {
        held.ending = false;
        return held.live;
      }
      if (held?.ending) canvases.delete(at);
      let target = held?.live.canvas;
      if (!target) {
        target = el("canvas", "canvas-object-live");
        target.setAttribute("aria-hidden", "true");
      }
      offLoss ??= drawings.onLoss(() => canvases.clear());
      // Even a failed draw can have overwritten the previous pixels.
      if (held) held.mark = undefined;
      const drawn = drawer.draw(target, scale);
      if (!drawn?.exact) (drawn ? openSoon : open)(at, layer, drawer);
      if (!drawn) {
        if (layer.kind === "object") return undefined;
        // Its last drawing stays while new words are made solid.
        const last = frameAt(at)?.live;
        return last ? { ...last, sized: false } : standIn(layer, saved, scene);
      }
      const { box, exact } = drawn;
      const sized = exact || layer.kind === "object" || !box || keepsLines(layer, box);
      const live = { canvas: target, box, sized };
      // A solid of another size must give way as soon as the exact one opens.
      canvases.set(at, {
        live,
        version: drawer.version,
        mark: exact ? mark : undefined,
        scale,
        width: target.width,
        height: target.height,
      });
      target.style.width = `${drawn.size.width}px`;
      target.style.height = `${drawn.size.height}px`;
      // What copies the stage hears of new pixels by an attribute alone.
      target.dataset.drawn = String(++serial);
      return live;
    },
    detail(layer, scene) {
      const picture = snapshotOf(layer);
      if (!picture?.mark || !deps.hasPicture(picture.snapshot)) return;
      const drawer = drawerOf(layer, scene);
      if (drawer?.mark !== picture.mark) return;
      return { mark: drawer.mark, open: drawer.open, drawRegion: drawer.drawRegion };
    },
    markOf: (layer, scene) => drawerOf(layer, scene)?.mark,
    busy: () => waiting.length > 0,
    settled: () => running ?? Promise.resolve(true),
    drop() {
      canvas++;
      waiting = [];
      offLoss?.();
      offLoss = undefined;
      canvases.clear();
      asked.clear();
      opening.clear();
      for (const { timer } of quiet.values()) window.clearTimeout(timer);
      quiet.clear();
      memo = undefined;
    },
  };
}

function withSnapshot(
  layer: SnapshotLayer,
  drawn: Pick<CanvasObjectLayer, "snapshot" | "mark">,
  box: SnapshotBox | undefined,
): CanvasLayer {
  if (layer.kind === "object") return { ...layer, ...drawn };
  return { ...layer, extrusion: { ...layer.extrusion, ...drawn, ...(box ? { box } : {}) } };
}

// What a text says and how it is set, but for its size and its box's width.
const wordsOf = (layer: CanvasTextLayer): string => {
  const { text, font, fontFamily, weight, thicken, lineHeight, tracking, width } = layer;
  return JSON.stringify([text, font, fontFamily, weight, thicken, lineHeight, tracking, width === undefined]);
};

// Whether the lines of a text break as they do in a solid with this box, one of
// the same words.
const keepsLines = (layer: ExtrudedLayer, box: SnapshotBox): boolean =>
  layer.kind !== "text" || layer.width === undefined || Math.abs(flatSize(box).width - layer.width) <= 1;

const sum = (numbers: readonly number[]): number => numbers.reduce((all, each) => all + each, 0);

/** The light a scene is lit by. */
export const sceneLight = (light: ObjectLight | undefined): ObjectLight => light ?? DEFAULT_LIGHT;
