// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTilePlayer } from "../../../web/lib/tilePlayer.ts";
import type { Volume, VolumeChoice } from "../../../web/lib/videoPlayer.ts";

// jsdom plays nothing: a play and a pause flip the element's state and say
// so, as a browser's do.
let paused = true;
let audio: HTMLMediaElement | undefined;
const played: string[] = [];

beforeEach(() => {
  paused = true;
  audio = undefined;
  played.length = 0;
  vi.spyOn(HTMLMediaElement.prototype, "paused", "get").mockImplementation(() => paused);
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(async function (this: HTMLMediaElement) {
    audio = this;
    played.push(this.getAttribute("src") ?? "");
    paused = false;
    this.dispatchEvent(new Event("play"));
  });
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(function (this: HTMLMediaElement) {
    if (paused) return;
    paused = true;
    this.dispatchEvent(new Event("pause"));
  });
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
});

afterEach(() => vi.restoreAllMocks());

function volumeChoice(start: Volume): VolumeChoice {
  let volume = start;
  const listeners = new Set<(volume: Volume) => void>();
  return {
    get: () => volume,
    set(next) {
      volume = next;
      for (const listener of listeners) listener(next);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

function setup(volume = volumeChoice({ level: 1, muted: false })) {
  const changed = vi.fn();
  const progressed = vi.fn();
  const player = createTilePlayer({ url: (path) => `/raw?path=${path}`, volume, changed, progressed });
  return { player, changed, progressed, volume };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const frames = () => new Promise((resolve) => setTimeout(resolve, 50));

describe("the tile player", () => {
  it("plays a file, pauses it, and plays it on from there", async () => {
    const { player, changed } = setup();
    player.toggle("a.wav");
    expect(player.path()).toBe("a.wav");
    expect(player.playing()).toBe(true);
    expect(played).toEqual(["/raw?path=a.wav"]);

    player.toggle("a.wav");
    expect(player.playing()).toBe(false);
    expect(player.path()).toBe("a.wav");

    const source = audio?.getAttribute("src");
    player.toggle("a.wav");
    expect(player.playing()).toBe(true);
    expect(audio?.getAttribute("src")).toBe(source);
    await settle();
    expect(changed).toHaveBeenCalledTimes(3);
  });

  it("pauses the file playing, which plays on from there", () => {
    const { player } = setup();
    player.pause();
    player.toggle("a.wav");
    player.pause();
    expect(player.playing()).toBe(false);
    expect(player.path()).toBe("a.wav");
    player.toggle("a.wav");
    expect(player.playing()).toBe(true);
    expect(played).toEqual(["/raw?path=a.wav", "/raw?path=a.wav"]);
  });

  it("says where the play is each frame while it plays, and its length once known", async () => {
    const { player, progressed } = setup();
    player.toggle("a.wav");
    const element = audio as HTMLMediaElement;
    Object.defineProperties(element, {
      currentTime: { value: 3, configurable: true },
      duration: { value: 14, configurable: true },
    });
    await frames();
    expect(progressed).toHaveBeenCalled();
    expect(player.position()).toEqual({ current: 3, duration: 14 });

    player.pause();
    await frames();
    progressed.mockClear();
    await frames();
    expect(progressed).not.toHaveBeenCalled();

    Object.defineProperty(element, "duration", { value: Number.NaN, configurable: true });
    expect(player.position()).toEqual({ current: 3 });
  });

  it("plays one file at a time", () => {
    const { player } = setup();
    player.toggle("a.wav");
    player.toggle("b.wav");
    expect(player.path()).toBe("b.wav");
    expect(played).toEqual(["/raw?path=a.wav", "/raw?path=b.wav"]);
  });

  it("stops and lets the file go", () => {
    const { player, changed } = setup();
    player.stop();
    expect(changed).not.toHaveBeenCalled();

    player.toggle("a.wav");
    player.stop();
    expect(player.path()).toBeUndefined();
    expect(player.playing()).toBe(false);
    expect(audio?.hasAttribute("src")).toBe(false);
    expect(changed).toHaveBeenLastCalledWith();
  });

  it("plays at the volume every player shares, and follows it until disposed", () => {
    const volume = volumeChoice({ level: 0.5, muted: false });
    const { player } = setup(volume);
    player.toggle("a.wav");
    expect(audio?.volume).toBe(0.5);

    volume.set({ level: 0.25, muted: true });
    expect(audio?.volume).toBe(0.25);
    expect(audio?.muted).toBe(true);

    player.dispose();
    volume.set({ level: 1, muted: false });
    expect(audio?.volume).toBe(0.25);
  });

  // A format the browser can't decode refuses the play.
  it("shows a refused play as not playing", async () => {
    vi.mocked(HTMLMediaElement.prototype.play).mockImplementation(() => Promise.reject(new Error("refused")));
    const { player, changed } = setup();
    player.toggle("a.flac");
    await settle();
    expect(player.playing()).toBe(false);
    expect(changed).toHaveBeenCalled();
  });
});
