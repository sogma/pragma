// Shows on a window's cards the pictures their pins carry, a clip's frame by
// frame. Each step is drawn once, however many cards show it, and only for the
// cards on screen.
import { parseAdjustments } from "../../src/protocol/canvasFile.ts";
import type { Lut } from "../../src/protocol/lutFile.ts";
import { lutFilesOf, pictureSteps, stepChange, stepsOf } from "../../src/protocol/mediaSteps.ts";
import type { Media, MediaFacts, MediaGraph, MediaStep } from "../../src/protocol/mediaValue.ts";
import { createGpuDrawer } from "./gpuPictures.ts";
import { createCpuDrawer, type PictureDrawer, putOnCard } from "./pictureDrawer.ts";
import { DRAFT_PIXELS, previewScale } from "./previewScale.ts";

export interface LoadedPicture {
  /** A clip's holds the frame it stands at. */
  readonly image: CanvasImageSource;
  width: number;
  height: number;
  /** A smaller source still measures Film grain in the original's pixels. */
  scale?: number;
  /** Lets go of a clip, which tells of its frames until then. */
  close?(): void;
}

/** How the sources in a graph are read, by their ids. */
export interface MediaFiles {
  /** `moved` hears each time a clip shows another frame. */
  picture(media: MediaGraph, id: string, moved: () => void): Promise<LoadedPicture>;
  lut(media: MediaGraph, id: string): Promise<Lut>;
}

export interface LivePicture {
  el: HTMLCanvasElement;
  show(media: Media | undefined): void;
}

export type PictureSettled = (problem?: string, size?: { width: number; height: number; draft: boolean }) => void;

export interface MediaRenderer {
  /** A canvas that shows the media it is given while it is on screen, as sharp
   * as its place on the page. `settled` hears each time that is drawn, or why
   * it can't be. It needs no closing: one that left the page is let go. */
  livePicture(settled?: PictureSettled, options?: { stillPreview: boolean; decoded?(): void }): LivePicture;
}

interface Card {
  el: HTMLCanvasElement;
  stillPreview: boolean;
  decoded?(): void;
  media?: Media;
  settled?: PictureSettled;
  /** What it last drew, or couldn't. */
  drawn?: { id: string; frame: number; place: string; draft: boolean; failed?: boolean };
}

/** Media on screen: the cards that show it, and those yet to draw it. */
interface Chain extends ReturnType<typeof stepsOf> {
  media: MediaGraph;
  cards: Card[];
  due: Card[];
}

/** A chain with all it takes to draw it. */
interface Ready extends Chain {
  picture: LoadedPicture;
  luts: ReadonlyMap<string, Lut>;
  scale: number;
  draft: boolean;
}

interface Fetched<T> {
  value?: T;
  problem?: string;
  /** How often a clip has moved on since. */
  frame: number;
}

// A pass that takes longer than this would make a drag stutter, so the drag
// goes on with small pictures until it has rested for the time below.
const SLOW_MS = 50;
const REST_MS = 200;
// A clip plays for longer than a drag lasts, so one late frame isn't enough to
// draw the rest of it small.
const LATE_FRAMES = 3;
// How long the GPU may stay away before the processor takes over.
const RESET_MS = 3000;
// A graph can be zoomed in to several times a card's size. Twice as sharp
// keeps that from looking soft, with nothing to draw again.
const SHARPNESS = 2;

const said = (error: unknown): string => (error instanceof Error ? error.message : String(error));

// Draw grain and local contrast before shrinking onto a card, or both
// are measured in the card's coarser pixels.
function needsPreviewScale({ step, settings }: MediaStep): boolean {
  if (step !== "color-grading") return step === "film";
  const look = parseAdjustments(settings)?.[0];
  return look?.filter === "color-grading" && look.grading.detail !== 0;
}

export function createMediaRenderer(
  files: MediaFiles,
  gpuDrawer: (reset: () => void) => PictureDrawer | undefined = createGpuDrawer,
): MediaRenderer {
  // Held weakly, so a card goes with the page's last reference to it.
  const cards = new WeakMap<Element, Card>();
  const onScreen = new Set<Card>();
  const pictures = new Map<string, Fetched<LoadedPicture>>();
  const tables = new Map<string, Fetched<Lut>>();
  // What is drawn of the media on screen, by its scale, frame and part.
  const parts = new Map<string, unknown>();
  // The scale each source is drawn at, which only goes up while it shows.
  const scales = new Map<string, number>();
  // The steps drawn before: the first of each also waits for its shader.
  const compiled = new Set<string>();
  let drawer: PictureDrawer | undefined;
  let asked = false;
  let busy = false;
  let slow = false;
  let late = 0;
  let changedAt = Number.NEGATIVE_INFINITY;
  let resting: ReturnType<typeof setTimeout> | undefined;
  let resets = 0;

  const sized = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(schedule);
  const seen =
    typeof IntersectionObserver === "undefined"
      ? undefined
      : new IntersectionObserver((entries) => {
          for (const { target, isIntersecting } of entries) {
            const card = cards.get(target);
            if (!card) continue;
            if (isIntersecting) {
              onScreen.add(card);
              sized?.observe(target);
            } else {
              onScreen.delete(card);
              sized?.unobserve(target);
            }
          }
          schedule();
        });

  // Show the matching card once the preview is mounted. Leave the preview
  // due so its first render draws the sharp picture straight away.
  function showCard(preview: Card, media: Media) {
    if (preview.media !== media || !preview.el.isConnected) return;
    const picture = pictures.get(stepsOf(media).source)?.value;
    if (!picture) return;
    for (const { drawn, el } of onScreen) {
      if (drawn?.id !== media.id || drawn.failed) continue;
      if (putOnCard(preview.el, el.width, el.height, (context) => context.drawImage(el, 0, 0))) {
        preview.settled?.(undefined, { width: picture.width, height: picture.height, draft: true });
      }
      return;
    }
  }

  function schedule(): void {
    if (asked) return;
    asked = true;
    if (!busy) requestAnimationFrame(pass);
  }

  function pass(): void {
    asked = false;
    busy = true;
    const drawn = draw();
    const rest = () => {
      busy = false;
      if (asked) requestAnimationFrame(pass);
    };
    if (drawn) void drawn.then(rest);
    else rest();
  }

  // The GPU dropped everything drawn, perhaps what the cards hold too.
  function reset(): void {
    parts.clear();
    compiled.clear();
    resets++;
    schedule();
    const lost = drawer;
    setTimeout(() => {
      if (drawer !== lost || lost?.ready()) return;
      drawer = createCpuDrawer();
      schedule();
    }, RESET_MS);
  }

  function fetched<T>(from: Map<string, Fetched<T>>, id: string, load: (made: Fetched<T>) => Promise<T>): Fetched<T> {
    const known = from.get(id);
    if (known) return known;
    const made: Fetched<T> = { frame: 0 };
    from.set(id, made);
    load(made)
      .then(
        (value) => {
          made.value = value;
        },
        (error) => {
          made.problem = said(error);
        },
      )
      .then(schedule);
    return made;
  }

  const pictureOf = (media: MediaGraph, source: string): Fetched<LoadedPicture> =>
    fetched(pictures, source, async (made) => {
      const picture = await files.picture(media, source, () => {
        made.frame++;
        changedAt = performance.now();
        schedule();
      });
      // No card wants it by now.
      if (pictures.get(source) !== made) picture.close?.();
      return picture;
    });

  const frameOf = (source: string): number => pictures.get(source)?.frame ?? 0;

  const placeOf = ({ el }: Card): string => [el.clientWidth, el.clientHeight, devicePixelRatio, resets].join();

  // Until it is drawn, a canvas has a shape of its own, and would be measured
  // by that.
  function shape({ el }: Card, { width, height }: MediaFacts): void {
    if (width && height) el.style.aspectRatio = `${width} / ${height}`;
  }

  /** The scale at which a card has a pixel for each of the picture's. */
  const room = ({ el }: Card, { width, height }: LoadedPicture): number =>
    Math.min(el.clientWidth / width, el.clientHeight / height) * devicePixelRatio * SHARPNESS;

  // The media on screen, each once, by the source it starts from.
  function shownNow(drafting: boolean): Map<string, Chain[]> {
    const chains = new Map<string, Chain>();
    for (const card of onScreen) {
      const { media, el, drawn } = card;
      if (!media || !el.clientWidth || !el.clientHeight) continue;
      let chain = chains.get(media.id);
      if (!chain) {
        const { source, steps } = stepsOf(media);
        chain = { source, steps: pictureSteps(steps), media, cards: [], due: [] };
        chains.set(media.id, chain);
      }
      chain.cards.push(card);
      const same = drawn?.id === media.id && drawn.frame === frameOf(chain.source);
      if (!same || drawn.place !== placeOf(card) || (drawn.draft && !drafting)) chain.due.push(card);
    }
    const bySource = new Map<string, Chain[]>();
    for (const chain of chains.values()) {
      bySource.set(chain.source, [...(bySource.get(chain.source) ?? []), chain]);
    }
    return bySource;
  }

  function scaleFor(source: string, chains: readonly Chain[], picture: LoadedPicture, most: number): number {
    const top = Math.min(picture.scale ?? 1, previewScale(picture.width, picture.height, most));
    let scale = top;
    if (!chains.some(({ steps }) => steps.some(needsPreviewScale))) {
      const needed = Math.max(...chains.flatMap((chain) => chain.cards.map((card) => room(card, picture))));
      while (scale / 2 >= needed) scale /= 2;
    }
    return Math.min(top, Math.max(scale, scales.get(source) ?? 0));
  }

  function fail({ due, media, source }: Chain, problem: string): void {
    for (const card of due) {
      card.drawn = { id: media.id, frame: frameOf(source), place: placeOf(card), draft: false, failed: true };
      card.settled?.(problem);
    }
  }

  const partKey = (source: string, scale: number, id: string): string => `${scale} ${frameOf(source)} ${id}`;

  // What is ready to be drawn, and the parts to keep: each one on screen, so a
  // drag redraws only what comes after it.
  function plan(sources: ReadonlyMap<string, Chain[]>, drafting: boolean): { ready: Ready[]; kept: Set<string> } {
    const ready: Ready[] = [];
    const kept = new Set<string>();
    for (const [source, chains] of sources) {
      if (!scales.has(source) && chains.every(({ due }) => !due.length)) continue;
      const { value: picture, problem } = pictureOf(chains[0].media, source);
      if (problem !== undefined) for (const chain of chains) fail(chain, problem);
      if (!picture) continue;
      for (const { due } of chains) {
        for (const card of due) {
          shape(card, picture);
          if ((picture.scale ?? 1) >= 1) card.decoded?.();
        }
      }
      drawer ??= gpuDrawer(reset) ?? createCpuDrawer();
      const full = scaleFor(source, chains, picture, drawer.most);
      const small = drafting ? Math.min(full, previewScale(picture.width, picture.height, DRAFT_PIXELS)) : full;
      scales.set(source, full);
      for (const id of [source, ...chains.flatMap(({ steps }) => steps.map((step) => step.id))]) {
        kept.add(partKey(source, full, id));
        kept.add(partKey(source, small, id));
      }
      for (const chain of chains) {
        if (!chain.due.length) continue;
        // A still preview needs its sharp frame to enable zoom. A drag on
        // another chain can keep using drafts even with the same source.
        const scale = chain.due.some((card) => card.stillPreview) ? full : small;
        const luts = new Map<string, Lut>();
        const wanted = lutFilesOf(chain.steps);
        for (const id of wanted) {
          const { value, problem } = fetched(tables, id, () => files.lut(chain.media, id));
          if (value) luts.set(id, value);
          if (problem !== undefined) fail(chain, problem);
        }
        if (wanted.every((id) => luts.has(id))) ready.push({ ...chain, picture, luts, scale, draft: scale < full });
      }
    }
    return { ready, kept };
  }

  function draw(): Promise<void> | undefined {
    const started = performance.now();
    const drafting = slow && started - changedAt < REST_MS;
    const sources = shownNow(drafting);
    const { ready, kept } = plan(sources, drafting);
    const used = new Set([...sources.values()].flat().flatMap(({ source, steps }) => [source, ...lutFilesOf(steps)]));
    for (const [id, { value }] of pictures) if (!used.has(id)) value?.close?.();
    for (const from of [pictures, tables, scales]) {
      for (const id of from.keys()) if (!used.has(id)) from.delete(id);
    }
    // One that couldn't be read is read again when a card next asks for it.
    for (const from of [pictures, tables]) {
      for (const [id, { problem }] of from) if (problem !== undefined) from.delete(id);
    }
    const drawing = drawer;
    if (!drawing?.ready()) return undefined;
    // Before anything is drawn, so that can take over the memory.
    for (const [key, part] of parts) {
      if (kept.has(key)) continue;
      parts.delete(key);
      drawing.free(part);
    }

    let first = false;
    let playing = false;
    for (const chain of ready) {
      const { source, steps, media, due, picture, luts, scale, draft } = chain;
      const { width, height } = picture;
      const size = (side: number, by: number) => Math.max(1, Math.round(side * by));
      const frame = frameOf(source);
      if (frame) playing = true;
      // A Flow that opens draws many at once, which says nothing of a drag.
      if (due.some(({ drawn }) => !drawn)) first = true;
      const part = (id: string, make: () => unknown): unknown => {
        const key = partKey(source, scale, id);
        if (!parts.has(key)) parts.set(key, make());
        return parts.get(key);
      };
      try {
        let drawn = part(source, () => {
          if (!frame) first = true;
          return drawing.load(picture.image, size(width, scale), size(height, scale));
        });
        const loaded = performance.now();
        for (const step of steps) {
          const before = drawn;
          drawn = part(step.id, () => {
            if (!compiled.has(step.step)) first = true;
            compiled.add(step.step);
            const change = stepChange(step, (id) => luts.get(id) as Lut);
            return drawing.change(before, change, { x: 0, y: 0, width, height, scale });
          });
        }
        for (const card of due) {
          const place = placeOf(card);
          const shown = Math.min(scale, room(card, picture));
          if (!drawing.show(drawn, card.el, size(width, shown), size(height, shown))) continue;
          card.drawn = { id: media.id, frame, place, draft };
          card.settled?.(undefined, { width, height, draft: draft || (picture.scale ?? 1) < 1 });
        }
        // The page itself waited, as it does without a GPU, and would in a drag.
        if (!frame && performance.now() - loaded > SLOW_MS) slow = true;
      } catch (error) {
        fail(chain, said(error));
      }
      // The page goes on between the pictures of a Flow that opens and of a
      // drag that rests, and a drag that can't keep up goes on with small ones.
      // A clip's cards stay in step.
      if ((first || (!drafting && !playing)) && performance.now() - started > SLOW_MS) {
        asked = true;
        break;
      }
    }
    drawing.rest();
    if (!ready.length) return undefined;
    return drawing.finished().then(() => {
      if (!first && !drafting) {
        late = performance.now() - started > SLOW_MS ? late + 1 : 0;
        slow = late >= (playing ? LATE_FRAMES : 1);
      }
      if (!drafting) return;
      clearTimeout(resting);
      resting = setTimeout(schedule, REST_MS);
    });
  }

  return {
    livePicture(settled, options) {
      const card: Card = {
        el: document.createElement("canvas"),
        settled,
        stillPreview: options?.stillPreview ?? false,
        decoded: options?.decoded,
      };
      cards.set(card.el, card);
      seen?.observe(card.el);
      return {
        el: card.el,
        show(media) {
          const same = media?.id === card.media?.id;
          // The same picture can have come from another file.
          card.media = media;
          if (same) return;
          if (media) {
            shape(card, media);
            if (!card.stillPreview) changedAt = performance.now();
            else if (slow && !card.drawn) queueMicrotask(() => showCard(card, media));
          } else card.drawn = undefined;
          // With nothing to show, the pass still lets go of what it held.
          schedule();
        },
      };
    },
  };
}
