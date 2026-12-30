// What a node's card shows of its media: a picture drawn live, a clip drawn
// the same way under the player every clip has, or a sound's waveform over
// that player. App mode's tiles show media by it too.
import { nodeLabel } from "../../src/protocol/flowInputs.ts";
import { kindOf, soundSteps, stepsOf } from "../../src/protocol/mediaSteps.ts";
import { type Media, ownFile } from "../../src/protocol/mediaValue.ts";
import type { FlowNodeInstance } from "../../src/protocol/types.ts";
import { volumeOf } from "../../src/protocol/volume.ts";
import type { Waveform } from "../../src/protocol/waveform.ts";
import { treePath } from "../core/paths.ts";
import type { PreviewDrawing } from "../filePreview.ts";
import { DisposableStore, listen } from "../lib/disposable.ts";
import { actionable, el } from "../lib/dom.ts";
import { putOnCard } from "../lib/pictureDrawer.ts";
import { type SoundSteps, waveformThrough } from "../lib/soundThrough.ts";
import { createVideoPlayer, type VideoPlayerOptions } from "../lib/videoPlayer.ts";
import { createWaveformView } from "../lib/waveformView.ts";
import { videoLoop, videoVolume } from "../services/settings.ts";
import { audioWaveforms } from "../services/waveforms.ts";
import { fullCanvasPicture } from "./canvasPreviews.ts";
import { livePicture, mediaName } from "./livePictures.ts";
import { joinPlayback } from "./playback.ts";

/** Media on a card, hidden while there is none, and in its place why it
 * couldn't be shown. The card lays out the two. */
export interface CardMedia {
  el: HTMLElement;
  problem: HTMLElement;
  /** What a picture or a clip is drawn on. */
  canvas: HTMLCanvasElement;
  show(media: Media | undefined): void;
  /** Shows what the one it replaces does, on a card built again: blank, it
   * would flash until its own is drawn. */
  goOnFrom(before: CardMedia): void;
  dispose(): void;
}

/** The card of a node that changes media, which shows what it makes of it as
 * its settings change. */
export interface MediaCard {
  el: HTMLElement;
  /** What its wire brings, or none. `gave` is what a run or a refresh made of
   * it. */
  receive(media: Media | undefined, gave?: Media): void;
  received(): Media | undefined;
  /** What it makes of that as set now, a setting being dragged included. */
  gives(): Media | undefined;
  /** Goes on from the card it replaces, which Undo builds again. */
  goOnFrom(before: MediaCard): void;
  media: CardMedia;
  /** What Levels counts its histogram from. */
  sampled?: HTMLCanvasElement;
  dispose(): void;
}

export interface MediaResult {
  name: string;
  media: Media;
}

export function cardPreview(node: FlowNodeInstance, open: (result: MediaResult) => void) {
  return (picture: HTMLElement, current: () => Media | undefined) => {
    picture.classList.add("is-previewable");
    picture.setAttribute("aria-label", `Preview ${nodeLabel(node)}`);
    actionable(picture, () => {
      const media = current();
      if (media && document.fullscreenElement !== picture.parentElement) open({ name: nodeLabel(node), media });
    });
  };
}

interface CardMediaOptions {
  fileMenu?(path: string): VideoPlayerOptions["moreOptions"];
  preview?: ReturnType<typeof cardPreview>;
}

export function createCardMedia({ fileMenu, preview }: CardMediaOptions = {}): CardMedia {
  let shown: Media | undefined;
  let playing: Playing | undefined;
  const problem = el("p", "flow-node-detail");
  const frame = el("div", "flow-card-media media-frame");
  const picture = livePicture((failed) => {
    if (failed !== undefined) fail(failed);
  });
  picture.el.classList.add("flow-card-picture");
  preview?.(picture.el, () => shown);
  frame.append(picture.el);
  frame.hidden = problem.hidden = true;

  function fail(message: string): void {
    problem.textContent = message;
    problem.hidden = false;
    frame.hidden = true;
    // Let go of, so the same media given again is tried again.
    picture.show(undefined);
    stop();
    shown = undefined;
  }

  function stop(): void {
    playing?.dispose();
    playing = undefined;
  }

  function show(media: Media | undefined): void {
    const same = media && media.id === shown?.id;
    shown = media;
    if (same) {
      if (!picture.el.hidden) picture.show(media);
      return;
    }
    problem.hidden = true;
    frame.hidden = !media;
    const chain = media && stepsOf(media);
    if (playing && playing.source !== chain?.source) stop();
    if (!media || !chain) return;
    const kind = kindOf(media);
    const sound = kind === "audio";
    // A press on the controls plays; in the graph it would drag the node.
    frame.classList.toggle("nodrag", kind !== "image" || !!preview);
    frame.classList.toggle("flow-card-sound", sound);
    frame.classList.toggle("media-frame", !sound);
    picture.el.hidden = sound;
    if (!sound) picture.show(media);
    if (kind === "image") return;
    playing ??= createPlaying(media, chain.source, frame, sound ? undefined : picture.el, {
      pictureClick: preview ? false : undefined,
      fileMenu,
      fail,
    });
    playing.through(volumeSteps(chain));
  }

  return {
    el: frame,
    problem,
    canvas: picture.el,
    show,
    goOnFrom({ canvas }) {
      if (canvas.hidden) return;
      putOnCard(picture.el, canvas.width, canvas.height, (context) => context.drawImage(canvas, 0, 0));
    },
    dispose: stop,
  };
}

interface Playing {
  source: string;
  through(steps: SoundSteps): void;
  pause(): void;
  dispose(): void;
}

const volumeSteps = ({ steps }: ReturnType<typeof stepsOf>) =>
  soundSteps(steps).flatMap((step) => volumeOf(step) ?? []);

/** Draw at the preview's size and follow the card's playback. The file at
 * the start of the chain has neither the adjusted pixels nor its sound. */
export function mediaDrawing(media: Media): PreviewDrawing {
  const kind = kindOf(media);
  const draw: PreviewDrawing["draw"] = (settled, progress) => {
    const picture = livePicture(
      settled,
      kind === "image" ? { stillPreview: true, decoded: () => progress("decoded") } : undefined,
    );
    picture.show(media);
    const full = fullCanvasPicture(media);
    if (full) {
      void full.then(
        (original) => {
          progress("loaded");
          picture.show(original);
        },
        (error) => settled(error instanceof Error ? error.message : String(error)),
      );
    }
    return picture.el;
  };
  if (kind !== "video") return { draw };
  return {
    draw,
    play(frame, canvas, guides) {
      const chain = stepsOf(media);
      const playing = createPlaying(media, chain.source, frame, canvas, { guides });
      playing.through(volumeSteps(chain));
      return playing;
    },
  };
}

interface PlaybackOptions extends Pick<VideoPlayerOptions, "pictureClick" | "guides"> {
  fileMenu?: CardMediaOptions["fileMenu"];
  fail?(message: string): void;
}

// A clip's player over `canvas`, or a sound's waveform and its player under
// it. Both are built on the element the chain plays, and again on each it goes
// over to.
function createPlaying(
  media: Media,
  source: string,
  frame: HTMLElement,
  canvas: HTMLCanvasElement | undefined,
  { fail, fileMenu, pictureClick, guides }: PlaybackOptions,
): Playing {
  const file = media.files.find(({ id }) => id === source);
  const path = file && treePath(file.path);
  const part = joinPlayback(media, build);
  let built = new DisposableStore();
  let steps: SoundSteps = [];
  let waveform: Waveform | "none" | undefined;
  let draw = () => {};

  function build(): void {
    built.dispose();
    built = new DisposableStore();
    const { element, turn } = part;
    const player = createVideoPlayer(element, {
      layout: "pill",
      loop: videoLoop,
      volume: videoVolume,
      turn,
      shownOn: canvas,
      pictureClick,
      guides,
      moreOptions: path && ownFile(media) ? fileMenu?.(path) : undefined,
    });
    if (!canvas) {
      const wave = createWaveformView({
        media: element,
        seek: player.seek,
        lanes: { get: () => false, subscribe: () => () => undefined },
      });
      draw = () => wave.show(typeof waveform === "object" ? waveformThrough(waveform, steps) : waveform);
      draw();
      frame.append(wave.element);
      built.add(listen(element, "error", () => fail?.(`Couldn't play ${mediaName(media, source)}`)));
      built.add(() => wave.element.remove());
      built.add(wave);
    }
    frame.append(player.element);
    built.add(() => player.element.remove());
    built.add(player);
  }

  build();
  if (!canvas && path) {
    audioWaveforms()
      .load(path)
      .catch(() => undefined)
      .then((made) => {
        waveform = made ?? "none";
        draw();
      });
  }
  return {
    source,
    pause: () => part.element.pause(),
    through(next) {
      steps = next;
      part.through(next);
      draw();
    },
    dispose() {
      draw = () => {};
      built.dispose();
      part.leave();
    },
  };
}

/** The picture one of a card's wires brings, in a box of its own that is gone
 * while there is none. */
export interface PictureBox {
  el: HTMLElement;
  picture: CardMedia;
  receive(media: Media | undefined): void;
  received(): Media | undefined;
  goOnFrom(before: PictureBox): void;
  dispose(): void;
}

export function createPictureBox(layoutChanged: () => void, preview: ReturnType<typeof cardPreview>): PictureBox {
  let received: Media | undefined;
  const picture = createCardMedia({ preview });
  const box = el("div", "flow-picture-box");
  box.hidden = true;
  box.append(picture.el, picture.problem);
  // The picture coming, going or changing shape changes the card's height.
  const sizes = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(layoutChanged);
  sizes?.observe(box);
  function receive(media: Media | undefined): void {
    received = media;
    box.hidden = !media;
    picture.show(media);
  }
  return {
    el: box,
    picture,
    receive,
    received: () => received,
    goOnFrom(before) {
      const media = before.received();
      if (!media) return;
      picture.goOnFrom(before.picture);
      receive(media);
    },
    dispose() {
      sizes?.disconnect();
      picture.dispose();
    },
  };
}
