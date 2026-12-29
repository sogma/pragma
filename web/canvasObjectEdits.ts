// The changes to a canvas's 3D objects that need new pictures. Each waits
// here, shown live on the stage, till every picture it needs is drawn, and
// then lands as one edit: one Undo step and one save, or none at all.
import type { CanvasLayerModel } from "../src/protocol/api.ts";
import type { CanvasLayer, CanvasObjectLayer } from "../src/protocol/canvasFile.ts";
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
import type { ObjectLook } from "./lib/objectStage.ts";
import { ModelClosed, No3D, type ObjectDrawings } from "./services/objectDrawings.ts";
import type { DrawnPicture, PaintedImages } from "./services/paintedImages.ts";

/** What a picture is drawn from: a canvas's layers and its light. */
export interface ObjectScene {
  layers: readonly CanvasLayer[];
  light: ObjectLight;
}

export interface ObjectChange {
  /** Changes with one key set the same thing: a later one replaces one that
   * is still waiting for its turn. */
  key?: string;
  /** Makes the change on the canvas as it is by now. Undefined where nothing
   * is left to change. */
  apply(scene: ObjectScene): ObjectScene | undefined;
  /** Draws what is out of date or has no picture. */
  redraws?: boolean;
  /** Adds an object, which shows only once it has its picture. */
  adds?: boolean;
  /** Hears that the change has landed. */
  landed?(): void;
}

export interface ObjectEditsDeps {
  drawings: ObjectDrawings;
  painted: Pick<PaintedImages, "addPicture">;
  /** The open canvas as its file has it, or none that takes a change. */
  scene(): (ObjectScene & { path: string }) | undefined;
  model(src: string): CanvasLayerModel | undefined;
  hasPicture(layer: CanvasObjectLayer): boolean;
  /** Asks the server for these models' files as they are now. */
  lookUp(srcs: readonly string[]): Promise<void>;
  /** The folder of the images the canvas owns, as a layer writes it. */
  folder(): string | undefined;
  /** Resolves once no press is under way, which a redraw would cut off. With
   * `adding`, text being typed in is kept first: a new layer moves its place. */
  still(adding: boolean): Promise<void>;
  /** Makes one edit of it, or says it couldn't. */
  land(next: ObjectScene): boolean;
  /** An edit is on its way, which a save has to wait for. */
  expect(path: string, made: Promise<unknown>): void;
  /** What `shown` answers has changed, or with `tried` only what `live` does,
   * which leaves an edit being tried out as it is. */
  changed(tried: boolean): void;
  announce(text: string): void;
}

export interface ObjectEdits {
  /** Lands a change, after those before it. */
  land(change: ObjectChange): Promise<boolean>;
  /** The canvas with every change still on its way. */
  shown(scene: ObjectScene): ObjectScene;
  /** `tree`, an edit of the canvas's layers being tried out, with every change
   * still on its way. */
  over(tree: readonly CanvasLayer[]): readonly CanvasLayer[];
  /** The object drawn in 3D as `layer` has it, while its picture shows it
   * otherwise. None at rest, and none till its model is open. */
  live(layer: CanvasObjectLayer, light: ObjectLight, owner: string, scale: number): HTMLCanvasElement | undefined;
  busy(): boolean;
  /** Resolves once nothing is on its way: whether the last of it landed. */
  settled(): Promise<boolean>;
  /** Another canvas is open: what is on its way for this one is dropped. */
  drop(): void;
}

// The new pictures of one change, together: what the server takes for one
// painted image.
const MAX_CHANGE_BYTES = 192 * 1024 * 1024;
// The side of the largest square a painted image may be, 40 megapixels.
const MAX_SIDE = 6324;
// How often a change is drawn again because a model's file changed meanwhile.
const MAX_ROUNDS = 5;

type ObjectNode = LayerNode & { layer: CanvasObjectLayer };

const objectNodes = (layers: readonly CanvasLayer[]): ObjectNode[] =>
  layerNodes(layers).filter((node): node is ObjectNode => node.layer.kind === "object");

const pictureSide = (width: number): number => Math.max(1, Math.min(MAX_SIDE, Math.round(width)));

const lookOf = (layer: CanvasObjectLayer, light: ObjectLight): ObjectLook => ({
  view: layer.view,
  light: lightInUse(layer, light),
  groundShadow: shownGroundShadow(layer),
  rotation: layer.rotation,
});

// All a picture is drawn from but the model's contents, which only a digest
// says.
const drawnFrom = (layer: CanvasObjectLayer, light: ObjectLight): string => snapshotMark(layer, light, layer.model);

const versionOf = ({ path, version }: CanvasLayerModel): string => `${path}\0${version}`;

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
  const canvases = new Map<string, HTMLCanvasElement>();
  let serial = 0;
  // The models asked for since the canvas opened, so a drag asks for each one
  // once: how often it turned out to have changed, or that it can't be opened.
  const asked = new Map<string, "opening" | "refused" | number>();

  function changed(): void {
    version++;
    deps.changed(false);
  }

  // Opens a model for a live drawing, looked up anew if its file has changed.
  function open(src: string, model: CanvasLayerModel): void {
    const key = versionOf(model);
    const tries = asked.get(key) ?? 0;
    if (typeof tries !== "number" || tries >= MAX_ROUNDS) return;
    const opened = canvas;
    asked.set(key, "opening");
    const done = (state: "refused" | number) => {
      if (opened !== canvas) return;
      asked.set(key, state);
      deps.changed(true);
    };
    drawings.open(model).then(
      () => done(0),
      async (error: unknown) => {
        if (!(error instanceof ModelClosed)) return done("refused");
        await deps.lookUp([src]).catch(() => undefined);
        done(tries + 1);
      },
    );
  }

  // The object of the file that `layer`, of an edit not yet made, comes from.
  function savedOf(layer: CanvasObjectLayer): CanvasObjectLayer | undefined {
    const { key } = layer;
    const layers = deps.scene()?.layers;
    if (key === undefined || !layers) return undefined;
    return objectNodes(layers).find((node) => node.layer.key === key)?.layer;
  }

  interface Due {
    path: LayerPath;
    layer: CanvasObjectLayer;
    light: ObjectLight;
    model: CanvasLayerModel;
    mark: string;
  }

  interface Plan {
    next: ObjectScene;
    due: Due[];
    /** Why each object left out, which keeps the picture it has, can't be
     * drawn. */
    left: string[];
  }

  // The objects `change` needs a new picture of, on the canvas as it is now.
  // `skip` says what is wrong with each model that couldn't be opened.
  function planOf(change: ObjectChange, skip: ReadonlyMap<string, string>): Plan | undefined {
    const now = deps.scene();
    const next = now && change.apply(now);
    if (!now || !next) return undefined;
    const left: string[] = [];
    const due = objectNodes(next.layers).flatMap(({ layer, path }): Due[] => {
      const saved = savedOf(layer);
      const model = deps.model(layer.model);
      const pictured = saved !== undefined && deps.hasPicture(saved);
      const differs = !saved || drawnFrom(layer, next.light) !== drawnFrom(saved, now.light);
      const redraws = change.redraws && (!pictured || isOutOfDate(layer, next.light, model));
      if (!differs && !redraws) return [];
      const why = model ? skip.get(versionOf(model)) : `“${basenameOf(layer.model)}” is missing.`;
      if (!model || why !== undefined) {
        left.push(why as string);
        return [];
      }
      const mark = snapshotMark(layer, next.light, model.digest ?? "");
      return pictured && mark === layer.mark ? [] : [{ path, layer, light: next.light, model, mark }];
    });
    return { next, due, left };
  }

  // Whether every object the change is for was left out. A new light for the
  // whole canvas is a change all the same.
  function isLeftOut({ next, due, left }: Plan): boolean {
    const now = deps.scene();
    return !!left.length && !due.length && lightValue(next.light) === lightValue(now?.light ?? next.light);
  }

  // Draws whatever the first change still needs, until what is drawn is what
  // the canvas and its files ask for, and lands it.
  async function makeFirst(): Promise<boolean> {
    const opened = canvas;
    const made = new Map<string, DrawnPicture>();
    const skip = new Map<string, string>();
    let drawing: string | undefined;
    const drop = (why?: string) => {
      for (const { url } of made.values()) URL.revokeObjectURL(url);
      if (why !== undefined && opened === canvas) deps.announce(why);
      return false;
    };
    try {
      for (let round = 0; round < MAX_ROUNDS; round++) {
        // Till the press ends, so its next frames aren't held up either.
        await deps.still(!!waiting[0]?.adds);
        if (opened !== canvas) return drop();
        const [change] = waiting;
        started = change;
        if (!deps.scene()) return drop("The canvas can't be changed now, so nothing changed.");
        const plan = planOf(change, skip);
        if (!plan) return drop();
        const missing = plan.due.filter(({ mark }) => !made.has(mark));
        if (!missing.length) return isLeftOut(plan) ? drop(plan.left[0]) : finish(change, plan, made);
        for (const { layer, light, model, mark } of missing) {
          if (made.has(mark)) continue;
          drawing = layer.name;
          try {
            await drawings.open(model);
            made.set(mark, await drawings.picture(model, lookOf(layer, light), pictureSide(layer.width)));
          } catch (error) {
            // One whose file changed is asked for again before anything lands.
            if (error instanceof UnreadableModel) skip.set(versionOf(model), error.message);
            else if (!(error instanceof ModelClosed)) throw error;
          }
          if (opened !== canvas) return drop();
        }
        if (sum([...made.values()].map(({ blob }) => blob.size)) > MAX_CHANGE_BYTES)
          return drop("The new pictures would take more than 192 MB, so nothing changed.");
        await deps.lookUp([...new Set(plan.due.map(({ layer }) => layer.model))]);
      }
      return drop(`“${drawing}” couldn't be drawn, so nothing changed.`);
    } catch (error) {
      return drop(error instanceof No3D ? error.message : `“${drawing}” couldn't be drawn, so nothing changed.`);
    }
  }

  function finish(change: ObjectChange, { next, due }: Plan, made: ReadonlyMap<string, DrawnPicture>): boolean {
    const folder = deps.folder();
    if (due.length && folder === undefined) return false;
    const names = new Map<string, string>();
    let { layers } = next;
    for (const { path, layer, mark } of due) {
      const name = names.get(mark) ?? deps.painted.addPicture(made.get(mark) as DrawnPicture);
      names.set(mark, name);
      layers = replaceAt(layers, path, { ...layer, snapshot: `${folder}/${name}`, mark });
    }
    for (const [mark, { url }] of made) if (!names.has(mark)) URL.revokeObjectURL(url);
    // No longer on its way, or the stage would draw it twice over.
    waiting = waiting.filter((each) => each !== change);
    version++;
    const landed = deps.land({ ...next, layers });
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
    if (memo?.version === version && memo.scene.layers === scene.layers && memo.scene.light === scene.light)
      return memo.shown;
    const all = waiting.reduce((now, change) => (change.adds ? now : (change.apply(now) ?? now)), scene);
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
          deps.announce(plan.left[0]);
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
      const pending = objectNodes(shown(scene).layers);
      return objectNodes(tree).reduce((all, { layer, path }) => {
        const saved = savedOf(layer);
        const next = pending.find((node) => node.layer.key === layer.key)?.layer;
        if (!saved || !next || next === saved) return all;
        const tried = Object.entries(layer).filter(([name, value]) => value !== saved[name as keyof typeof saved]);
        return replaceAt(all, path, { ...next, ...Object.fromEntries(tried) });
      }, tree);
    },
    live(layer, light, owner, scale) {
      const scene = deps.scene();
      const saved = savedOf(layer);
      if (!scene || !saved || drawnFrom(layer, light) === drawnFrom(saved, scene.light)) return undefined;
      const model = deps.model(layer.model);
      if (!model?.digest) return undefined;
      const key = `${owner}/${layer.key}`;
      let target = canvases.get(key);
      if (!target) {
        target = el("canvas", "canvas-object-live");
        target.setAttribute("aria-hidden", "true");
      }
      // As it shows on screen, and never finer than the picture will be.
      const side = Math.max(1, Math.min(pictureSide(layer.width), Math.ceil(layer.width * scale)));
      if (!drawings.draw(target, model, lookOf(layer, light), side)) {
        open(layer.model, model);
        return undefined;
      }
      canvases.set(key, target);
      target.style.width = target.style.height = `${layer.width}px`;
      // What copies the stage hears of new pixels by an attribute alone.
      target.dataset.drawn = String(++serial);
      return target;
    },
    busy: () => waiting.length > 0,
    settled: () => running ?? Promise.resolve(true),
    drop() {
      canvas++;
      waiting = [];
      canvases.clear();
      asked.clear();
      memo = undefined;
    },
  };
}

const sum = (numbers: readonly number[]): number => numbers.reduce((all, each) => all + each, 0);

/** The light a scene is lit by. */
export const sceneLight = (light: ObjectLight | undefined): ObjectLight => light ?? DEFAULT_LIGHT;
