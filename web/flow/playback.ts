// Plays a Flow's clips and sounds. Every card that shows a file, or what nodes
// made of it, follows one element, so a chain plays in step and its stages can
// be compared: the card last played is the one heard, through its own Volume
// steps.
import { kindOf, stepsOf } from "../../src/protocol/mediaSteps.ts";
import type { MediaGraph } from "../../src/protocol/mediaValue.ts";
import type { LoadedPicture } from "../lib/mediaRenderer.ts";
import { playThrough, type SoundSteps } from "../lib/soundThrough.ts";
import type { PlayerTurn } from "../lib/videoPlayer.ts";
import { sourceUrl } from "./imageUrl.ts";

type Player = HTMLVideoElement | HTMLAudioElement;

/** A card's part in a file's playback. */
export interface PlaybackPart {
  /** The element it follows, for its player, its waveform and its frames. */
  readonly element: Player;
  readonly turn: PlayerTurn;
  /** The Volume steps its sound goes through. One that never says so has no
   * sound to be heard. */
  through(steps: SoundSteps): void;
  leave(): void;
}

interface Part {
  /** None for one that only looks. */
  steps?: SoundSteps;
  /** A card's own element, which the others can follow. */
  lent?: Player;
  /** Hears that the playback went over to another element. */
  moved?: () => void;
  /** Hears that what is heard changed. */
  turned: Set<() => void>;
}

interface Playback {
  element: Player;
  /** One out of the page, followed while no card lends its own. */
  own?: Player;
  makeOwn?: () => Player;
  parts: Set<Part>;
  heard?: Part;
}

// By the digest of the file.
const playbacks = new Map<string, Playback>();

const sameSound = (one: Part, other: Part) => JSON.stringify(one.steps) === JSON.stringify(other.steps);
const changesSound = ({ steps = [] }: Part) => steps.length > 0;

/** Joins the playback of the file `media` starts from. `moved` hears each time
 * it goes over to another element. */
export function joinPlayback(media: MediaGraph, moved: () => void): PlaybackPart {
  const id = stepsOf(media).source;
  const makeOwn = () => elementFor(media, id);
  let playback = playbacks.get(id);
  if (!playback) {
    const own = makeOwn();
    playback = { element: own, own, parts: new Set() };
    playbacks.set(id, playback);
  }
  playback.makeOwn = makeOwn;
  return partOf(id, playback, { moved, turned: new Set() });
}

/** Lends a card's own element to every card that shows the file `id` names. The
 * newest is followed unless another plays, and one that plays is followed. */
export function lendPlayback(id: string, element: Player): PlaybackPart {
  const playback = playbacks.get(id) ?? { element, parts: new Set() };
  playbacks.set(id, playback);
  const part: Part = { steps: [], lent: element, turned: new Set() };
  const lent = partOf(id, playback, part);
  if (playback.element.paused) follow(playback, element);
  const played = () => {
    if (playback.element !== element) lent.turn.take();
  };
  element.addEventListener("play", played);
  return {
    ...lent,
    leave() {
      element.removeEventListener("play", played);
      lent.leave();
    },
  };
}

function partOf(id: string, playback: Playback, part: Part): PlaybackPart {
  playback.parts.add(part);
  return {
    get element() {
      return part.lent ?? playback.element;
    },
    turn: {
      mine() {
        const alone = part.lent !== undefined && part.lent !== playback.element;
        return alone || !playback.heard || sameSound(playback.heard, part);
      },
      take() {
        playback.heard = part;
        if (part.lent) follow(playback, part.lent);
        hear(playback, true);
      },
      subscribe(listener) {
        part.turned.add(listener);
        return () => part.turned.delete(listener);
      },
    },
    through(steps) {
      part.steps = steps;
      hear(playback, !playback.element.paused);
    },
    leave: () => leave(id, playback, part),
  };
}

function follow(playback: Playback, element: Player): void {
  const { element: before, own } = playback;
  if (before === element) return;
  playback.element = element;
  before.pause();
  playThrough(before, [], false);
  if (own && own !== element) {
    close(own);
    playback.own = undefined;
  }
  for (const part of playback.parts) part.moved?.();
}

// The element is taken into the audio graph as soon as any card changes its
// sound, so going from one card to another leaves no gap.
function hear({ element, heard, parts }: Playback, pressed: boolean): void {
  playThrough(element, heard?.steps ?? [], pressed && [...parts].some(changesSound));
  for (const { turned } of parts) for (const listener of turned) listener();
}

function leave(id: string, playback: Playback, part: Part): void {
  const { parts, makeOwn } = playback;
  if (!parts.delete(part)) return;
  if (parts.size === 0) {
    playbacks.delete(id);
    if (playback.own) close(playback.own);
    return;
  }
  if (playback.element === part.lent) {
    const [another] = [...parts].flatMap(({ lent }) => (lent ? [lent] : [])).reverse();
    const next = another ?? makeOwn?.();
    if (next) follow(playback, next);
    if (!another) playback.own = next;
  }
  if (playback.heard !== part) return;
  // A card built again joins before the one it replaces leaves, and its sound
  // goes on.
  playback.heard = [...parts].find((other) => sameSound(other, part));
  if (!playback.heard) playback.element.pause();
  hear(playback, false);
}

function elementFor(media: MediaGraph, id: string): Player {
  const element = document.createElement(kindOf(media) === "video" ? "video" : "audio");
  element.preload = "metadata";
  element.src = sourceUrl(media, id) ?? "";
  return element;
}

// Dropping the source is what releases the decoder and the connection.
function close(element: Player): void {
  element.pause();
  element.removeAttribute("src");
  element.load();
}

/** A clip's picture for the renderer, and each frame it shows from then on. */
export async function clipPicture(media: MediaGraph, moved: () => void): Promise<LoadedPicture> {
  let unwatch = () => {};
  const watch = () => {
    unwatch();
    unwatch = watchFrames(part.element as HTMLVideoElement, moved);
  };
  const part = joinPlayback(media, () => {
    watch();
    // Its cards keep the frame they show until the other element has one.
    void firstFrame(part).then(moved, () => undefined);
  });
  const close = () => {
    unwatch();
    part.leave();
  };
  try {
    const { videoWidth: width, videoHeight: height } = await firstFrame(part);
    watch();
    return {
      get image() {
        return part.element as HTMLVideoElement;
      },
      width,
      height,
      close,
    };
  } catch (error) {
    close();
    throw error;
  }
}

/** The clip once it has a frame to draw. */
async function firstFrame(part: PlaybackPart): Promise<HTMLVideoElement> {
  for (;;) {
    const video = part.element as HTMLVideoElement;
    if (video.error) throw video.error;
    if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) return video;
    // A browser may stop at the header until it is asked for more.
    video.preload = "auto";
    // Emptied, it was closed as the playback went over to another element.
    await new Promise((settle) => {
      for (const type of ["loadeddata", "emptied", "error"]) video.addEventListener(type, settle, { once: true });
    });
  }
}

/** Tells of each frame a clip shows, playing or sought to. */
function watchFrames(video: HTMLVideoElement, seen: () => void): () => void {
  let request = 0;
  if ("requestVideoFrameCallback" in video) {
    const next = () => {
      request = video.requestVideoFrameCallback(() => {
        seen();
        next();
      });
    };
    next();
    // It may tell nothing of the frame a pause leaves the clip on.
    video.addEventListener("pause", seen);
    return () => {
      video.cancelVideoFrameCallback(request);
      video.removeEventListener("pause", seen);
    };
  }
  // A browser that can't tell of them is asked on every page frame. A seek
  // moves the time first and shows its frame only once it ends.
  let at = "";
  const look = () => {
    const { currentTime, seeking } = video as HTMLVideoElement;
    const now = `${currentTime} ${seeking}`;
    if (now !== at) seen();
    at = now;
    request = requestAnimationFrame(look);
  };
  look();
  return () => cancelAnimationFrame(request);
}
