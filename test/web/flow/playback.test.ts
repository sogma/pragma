// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { adjustMedia } from "../../../src/protocol/mediaSteps.ts";
import { fileMedia, type Media } from "../../../src/protocol/mediaValue.ts";
import { changeVolume, type VolumeSettings } from "../../../src/protocol/volume.ts";
import { clipPicture, joinPlayback, lendPlayback, type PlaybackPart } from "../../../web/flow/playback.ts";
import { playThrough } from "../../../web/lib/soundThrough.ts";
import { fakePlayers, stateOf } from "../support/players.ts";

vi.mock("../../../web/lib/soundThrough.ts", () => ({ playThrough: vi.fn() }));

const CLIP = fileMedia("space:clip.mp4", "a".repeat(64), "video/mp4", { width: 1280, height: 720, duration: 12 });
const SONG = fileMedia("space:song.wav", "b".repeat(64), "audio/wav", { duration: 12 });
const QUIET: VolumeSettings = { gain: -6, fadeIn: 0, fadeOut: 0 };
const LOUD: VolumeSettings = { gain: 6, fadeIn: 0, fadeOut: 0 };

// Every part a test joined or lent, which it leaves at its end.
const joined: PlaybackPart[] = [];
const kept = (part: PlaybackPart) => {
  joined.push(part);
  return part;
};
/** A card that plays `media` through `steps`. */
function card(media: Media, steps: VolumeSettings[] = [], moved: () => void = () => {}): PlaybackPart {
  const part = kept(joinPlayback(media, moved));
  part.through(steps);
  return part;
}
const lend = (id: string, element = document.createElement("video")) => ({
  element,
  part: kept(lendPlayback(id, element)),
});

/** What a press on a card's Play does (web/lib/videoPlayer.ts). */
async function press(part: PlaybackPart): Promise<void> {
  part.turn.take();
  await part.element.play();
}

/** The steps the last sound asked for goes through, by its element. */
const heardThrough = (element: Element) =>
  vi.mocked(playThrough).mock.calls.findLast(([media]) => media === element)?.[1];

beforeEach(fakePlayers);
afterEach(() => {
  vi.unstubAllGlobals();
  for (const part of joined.splice(0)) part.leave();
  vi.restoreAllMocks();
  vi.mocked(playThrough).mockClear();
});

describe("a file's playback", () => {
  it("is one element for every card of its chain", () => {
    const film = adjustMedia(CLIP, { filter: "sepia", amount: 80 });
    const [first, second] = [card(CLIP), card(film)];
    expect(first.element).toBeInstanceOf(HTMLVideoElement);
    expect(first.element.src).toContain("clip.mp4");
    expect(second.element).toBe(first.element);
    const sound = card(changeVolume(SONG, QUIET), [QUIET]);
    expect(sound.element).toBeInstanceOf(HTMLAudioElement);
    expect(sound.element).not.toBe(first.element);
  });

  it("lets go of its file with the last card", () => {
    const [first, second] = [card(CLIP), card(CLIP)];
    const { element } = first;
    first.leave();
    expect(element.hasAttribute("src")).toBe(true);
    second.leave();
    expect(element.hasAttribute("src")).toBe(false);
    expect(card(CLIP).element).not.toBe(element);
  });

  it("is heard as the card last played gives it", async () => {
    const [plain, quiet, alike, loud] = [card(SONG), card(SONG, [QUIET]), card(SONG, [QUIET]), card(SONG, [LOUD])];
    const heard = vi.fn();
    loud.turn.subscribe(heard);
    await press(quiet);
    expect(heardThrough(quiet.element)).toEqual([QUIET]);
    expect([plain, quiet, alike, loud].map(({ turn }) => turn.mine())).toEqual([false, true, true, false]);
    expect(heard).toHaveBeenCalled();

    await press(loud);
    expect(heardThrough(quiet.element)).toEqual([LOUD]);
    expect([plain, quiet, alike, loud].map(({ turn }) => turn.mine())).toEqual([false, false, false, true]);
    expect(stateOf(quiet.element).paused).toBe(false);
  });

  it("follows a setting that changes while it plays", async () => {
    const quiet = card(SONG, [QUIET]);
    await press(quiet);
    quiet.through([LOUD]);
    expect(heardThrough(quiet.element)).toEqual([LOUD]);
  });

  // Taken into the graph while it plays, a sound skips for a moment.
  it("takes a sound into the audio graph at the first press if any card changes it", async () => {
    const plain = card(SONG);
    await press(plain);
    expect(playThrough).toHaveBeenLastCalledWith(plain.element, [], false);
    plain.element.pause();
    card(SONG, [QUIET]);
    expect(playThrough).toHaveBeenLastCalledWith(plain.element, [], false);
    await press(plain);
    expect(playThrough).toHaveBeenLastCalledWith(plain.element, [], true);
  });

  it("goes on with a card that sounds the same when the one heard goes, and else stops", async () => {
    const [quiet, alike] = [card(SONG, [QUIET]), card(SONG, [QUIET])];
    card(SONG, [LOUD]);
    const { element } = quiet;
    await press(quiet);
    quiet.leave();
    expect(stateOf(element).paused).toBe(false);
    alike.leave();
    expect(stateOf(element).paused).toBe(true);
  });

  it("plays on when a card that isn't heard goes", async () => {
    const [quiet, loud] = [card(SONG, [QUIET]), card(SONG, [LOUD])];
    await press(quiet);
    loud.leave();
    expect(stateOf(quiet.element).paused).toBe(false);
  });
});

describe("a card's own element, lent to its chain", () => {
  it("takes the place of the hidden one, which is closed", () => {
    const moved = vi.fn();
    const shown = card(CLIP, [], moved);
    const hidden = shown.element;
    const { element } = lend(CLIP.id);
    expect(shown.element).toBe(element);
    expect(moved).toHaveBeenCalledTimes(1);
    expect(hidden.hasAttribute("src")).toBe(false);
  });

  it("is there for the cards that come after it", () => {
    const { element } = lend(CLIP.id);
    expect(card(CLIP).element).toBe(element);
  });

  it("gives way to a hidden one when it goes", () => {
    const { element, part } = lend(CLIP.id);
    const moved = vi.fn();
    const shown = card(CLIP, [], moved);
    part.leave();
    expect(shown.element).not.toBe(element);
    expect(shown.element.src).toContain("clip.mp4");
    expect(moved).toHaveBeenCalledTimes(1);
  });

  it("is followed over another once it plays, which stops", async () => {
    const [one, other] = [lend(CLIP.id), lend(CLIP.id)];
    const shown = card(CLIP);
    expect(shown.element).toBe(other.element);
    await press(other.part);
    await one.element.play();
    expect(shown.element).toBe(one.element);
    expect(stateOf(other.element).paused).toBe(true);
    expect([one.part.turn.mine(), other.part.turn.mine()]).toEqual([true, true]);
  });

  it("isn't followed over one that plays", async () => {
    const one = lend(CLIP.id);
    const shown = card(CLIP);
    await press(one.part);
    lend(CLIP.id);
    expect(shown.element).toBe(one.element);
    expect(stateOf(one.element).paused).toBe(false);
  });
});

describe("a clip's picture", () => {
  /** The frames an element is asked to tell of. */
  function frames() {
    const asked = new Map<HTMLVideoElement, () => void>();
    Object.assign(HTMLVideoElement.prototype, {
      requestVideoFrameCallback(this: HTMLVideoElement, told: () => void) {
        asked.set(this, told);
        return 1;
      },
      cancelVideoFrameCallback(this: HTMLVideoElement) {
        asked.delete(this);
      },
    });
    for (const [side, size] of [
      ["videoWidth", 1280],
      ["videoHeight", 720],
    ] as const) {
      vi.spyOn(HTMLVideoElement.prototype, side, "get").mockReturnValue(size);
    }
    return asked;
  }

  it("is the element's, with every frame it shows told of until it is closed, the one it pauses on too", async () => {
    const asked = frames();
    const moved = vi.fn();
    const picture = await clipPicture(CLIP, moved);
    const element = picture.image as HTMLVideoElement;
    expect([picture.width, picture.height]).toEqual([1280, 720]);
    expect(card(CLIP).element).toBe(element);
    asked.get(element)?.();
    asked.get(element)?.();
    expect(moved).toHaveBeenCalledTimes(2);
    element.dispatchEvent(new Event("pause"));
    expect(moved).toHaveBeenCalledTimes(3);
    picture.close?.();
    expect(asked.has(element)).toBe(false);
    element.dispatchEvent(new Event("pause"));
    expect(moved).toHaveBeenCalledTimes(3);
  });

  it("waits for the first frame, asking for more than the header", async () => {
    frames();
    const element = document.createElement("video");
    stateOf(element).readyState = 1;
    lend(CLIP.id, element);
    let given = false;
    const picture = clipPicture(CLIP, () => {}).then((made) => {
      given = true;
      return made;
    });
    await Promise.resolve();
    expect([given, element.preload]).toEqual([false, "auto"]);
    stateOf(element).readyState = 2;
    element.dispatchEvent(new Event("loadeddata"));
    (await picture).close?.();
  });

  it("goes over to the element the chain plays, once that has a frame", async () => {
    const asked = frames();
    const moved = vi.fn();
    const picture = await clipPicture(CLIP, moved);
    const hidden = picture.image as HTMLVideoElement;
    const element = document.createElement("video");
    stateOf(element).readyState = 1;
    lend(CLIP.id, element);
    await Promise.resolve();
    expect(picture.image).toBe(element);
    expect([asked.has(hidden), asked.has(element)]).toEqual([false, true]);
    expect(moved).not.toHaveBeenCalled();
    stateOf(element).readyState = 2;
    element.dispatchEvent(new Event("loadeddata"));
    await vi.waitFor(() => expect(moved).toHaveBeenCalledTimes(1));
    picture.close?.();
  });

  it("is looked at on every page frame where the browser tells of none, and again as a seek ends", async () => {
    frames();
    Reflect.deleteProperty(HTMLVideoElement.prototype, "requestVideoFrameCallback");
    let pageFrame = () => {};
    vi.stubGlobal("requestAnimationFrame", (asked: () => void) => {
      pageFrame = asked;
      return 1;
    });
    vi.stubGlobal("cancelAnimationFrame", () => {
      pageFrame = () => {};
    });
    const moved = vi.fn();
    const picture = await clipPicture(CLIP, moved);
    const state = stateOf(picture.image as HTMLVideoElement);
    const told = (change: Partial<typeof state>) => {
      Object.assign(state, change);
      pageFrame();
      pageFrame();
      return moved.mock.calls.length;
    };
    expect([told({}), told({ currentTime: 3, seeking: true }), told({ seeking: false })]).toEqual([1, 2, 3]);
    picture.close?.();
    expect(told({ currentTime: 4 })).toBe(3);
  });

  it("isn't one of the cards that can be heard", async () => {
    frames();
    const picture = await clipPicture(CLIP, () => {});
    const quiet = card(CLIP, [QUIET]);
    await press(quiet);
    const { element } = quiet;
    quiet.leave();
    expect(stateOf(element).paused).toBe(true);
    picture.close?.();
  });
});
