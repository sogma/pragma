// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PortValue } from "../../../src/protocol/flowExecutors.ts";
import { adjustMedia } from "../../../src/protocol/mediaSteps.ts";
import { fileMedia, type Media } from "../../../src/protocol/mediaValue.ts";
import type { FlowEdgeInstance, FlowNodeInstance } from "../../../src/protocol/types.ts";
import { changeVolume, type VolumeSettings } from "../../../src/protocol/volume.ts";
import { playThrough } from "../../../web/lib/soundThrough.ts";
import { shownOn } from "../support/livePictures.ts";
import { node, setup } from "../support/nodeCards.ts";
import { fakePlayers, stateOf } from "../support/players.ts";

vi.mock("../../../web/flow/livePictures.ts", async () =>
  (await import("../support/livePictures.ts")).fakeLivePictures(),
);
vi.mock("../../../web/lib/soundThrough.ts", async (original) => ({
  ...(await original<typeof import("../../../web/lib/soundThrough.ts")>()),
  playThrough: vi.fn(),
}));
vi.mock("../../../web/services/waveforms.ts", () => ({
  audioWaveforms: () => ({ peek: () => undefined, load: async () => undefined }),
}));

const SONG = fileMedia("space:song.wav", "a".repeat(64), "audio/wav", { duration: 12 });
const CLIP = fileMedia("space:clip.mp4", "b".repeat(64), "video/mp4", { width: 1280, height: 720, duration: 12 });
const NONE: VolumeSettings = { gain: 0, fadeIn: 0, fadeOut: 0 };

const wire = (source: string, target: string, sourcePort = "media"): FlowEdgeInstance => ({
  id: `${source}>${target}`,
  source,
  sourcePort,
  target,
  targetPort: "media",
});

// What a test built, for its end to clear: a playback lives as long as a card
// that follows it.
const built: ReturnType<typeof setup>["cards"][] = [];

/** A loader of `kind`, then each of `nodes` in turn, their cards built. */
function chain(kind: "audio" | "video", ...nodes: FlowNodeInstance[]) {
  const edges = nodes.map((each, at) => (at ? wire(nodes[at - 1].id, each.id) : wire("load", each.id, kind)));
  const made = setup(edges);
  built.push(made.cards);
  made.graph.nodes.push(node(kind === "audio" ? "loadAudio" : "loadVideo", {}, { id: "load" }), ...nodes);
  const els = new Map(nodes.map((each) => [each.id, made.cards.build(each)]));
  const card = (id: string) => els.get(id) as HTMLElement;
  return {
    ...made,
    card,
    rebuild: (each: FlowNodeInstance) => els.set(each.id, made.cards.build(each)),
    play: (id: string) => card(id).querySelector<HTMLButtonElement>(".video-player-play") as HTMLButtonElement,
    results(source: Media, ...gave: Media[]) {
      const value = (media: Media) => ({ type: kind, ...media }) as PortValue;
      made.cards.showRunResult({
        outputs: new Map<string, Record<string, PortValue>>([
          ["load", { [kind]: value(source) }],
          ...nodes.map((each, at) => [each.id, { media: value(gave[at]) }] as const),
        ]),
        errors: new Map(),
      });
    },
  };
}

const slider = (el: HTMLElement, label: string) =>
  el.querySelector(`.slider-row-slider[aria-label="${label}"]`) as HTMLInputElement;
const move = (el: HTMLElement, label: string, value: number, type = "input") => {
  slider(el, label).value = String(value);
  slider(el, label).dispatchEvent(new Event(type, { bubbles: true }));
};
/** The element last played, and the steps it is heard through. */
const heard = () => vi.mocked(playThrough).mock.calls.at(-1)?.slice(0, 2) as [HTMLMediaElement, VolumeSettings[]];

beforeEach(fakePlayers);
afterEach(() => {
  for (const cards of built.splice(0)) cards.clear();
  vi.restoreAllMocks();
  vi.mocked(playThrough).mockClear();
});

describe("a Volume card", () => {
  it("shows the sound its wire brings, and nothing until one does", () => {
    const { card, results } = chain("audio", node("volume", { gain: "-6" }));
    const frame = () => card("volume-1").querySelector(".flow-card-media") as HTMLElement;
    expect(frame().hidden).toBe(true);
    results(SONG, changeVolume(SONG, { ...NONE, gain: -6 }));
    expect(frame().hidden).toBe(false);
    expect(
      [...frame().children].filter((part) => !(part as HTMLElement).hidden).map((part) => part.classList[0]),
    ).toEqual(["audio-track", "video-player"]);
    expect(frame().querySelector(".video-player-more")).toBeNull();
    // Under the gain and the fades.
    expect(frame().previousElementSibling?.querySelectorAll(".slider-row")).toHaveLength(3);
    // A press there plays; elsewhere on the card it drags the node.
    expect(frame().classList.contains("nodrag")).toBe(true);
  });

  it("plays through its own settings and those before it", () => {
    const [quiet, faded] = [node("volume", { gain: "-6" }), node("volume", { fadeIn: "2" }, { id: "faded" })];
    const { play, results } = chain("audio", quiet, faded);
    const softer = changeVolume(SONG, { ...NONE, gain: -6 });
    results(SONG, softer, changeVolume(softer, { ...NONE, fadeIn: 2 }));
    play("faded").click();
    const [element, steps] = heard();
    expect(steps).toEqual([
      { ...NONE, gain: -6 },
      { ...NONE, fadeIn: 2 },
    ]);
    expect(stateOf(element).paused).toBe(false);
    play("volume-1").click();
    expect(heard()).toEqual([element, [{ ...NONE, gain: -6 }]]);
    expect(["volume-1", "faded"].map((id) => play(id).getAttribute("aria-label"))).toEqual(["Pause", "Play"]);
  });

  it("is heard as a slider moves, on every card after it too, and kept when it is let go", () => {
    const volume = node("volume", { gain: "-6" });
    const { card, play, results, deps } = chain("audio", volume, node("volume", {}, { id: "after" }));
    const softer = changeVolume(SONG, { ...NONE, gain: -6 });
    results(SONG, softer, softer);
    play("after").click();
    move(card("volume-1"), "Gain", -20.5);
    expect(heard()[1]).toEqual([{ ...NONE, gain: -20.5 }]);
    expect(volume.config).toEqual({ gain: "-6" });
    expect(deps.persistGraph).not.toHaveBeenCalled();
    move(card("volume-1"), "Gain", -20.5, "change");
    expect(volume.config).toEqual({ gain: "-20.5" });
    expect(deps.persistGraph).toHaveBeenCalledTimes(1);
    move(card("volume-1"), "Fade out", 3, "change");
    expect(volume.config).toEqual({ gain: "-20.5", fadeOut: "3" });
    expect(heard()[1]).toEqual([{ gain: -20.5, fadeIn: 0, fadeOut: 3 }]);
  });

  it("plays on when Undo builds it again", () => {
    const volume = node("volume", { gain: "-6" });
    const { play, rebuild, results } = chain("audio", volume);
    results(SONG, changeVolume(SONG, { ...NONE, gain: -6 }));
    play("volume-1").click();
    const [element] = heard();
    volume.config = { gain: "-6", fadeIn: "0" };
    rebuild(volume);
    expect(stateOf(element).paused).toBe(false);
    expect(play("volume-1").getAttribute("aria-label")).toBe("Pause");
  });

  it("stops what it plays when its Flow closes", () => {
    const { cards, play, results } = chain("audio", node("volume"));
    results(SONG, SONG);
    play("volume-1").click();
    const [element] = heard();
    cards.clear();
    expect(stateOf(element).paused).toBe(true);
    expect(element.hasAttribute("src")).toBe(false);
  });

  it("shows a clip as the nodes before it leave it", () => {
    const { card, results } = chain(
      "video",
      node("sepia", { mediaKind: "video" }),
      node("volume", { mediaKind: "video", gain: "6" }),
    );
    const brown = adjustMedia(CLIP, { filter: "sepia", amount: 100 });
    const louder = changeVolume(brown, { ...NONE, gain: 6 });
    results(CLIP, brown, louder);
    expect([shownOn(card("sepia-1")), shownOn(card("volume-1"))]).toEqual([brown.id, louder.id]);
    expect(card("volume-1").querySelector(".audio-track")).toBeNull();
    expect(card("volume-1").querySelector(".video-player-full-screen")).not.toBeNull();
    (card("sepia-1").querySelector(".flow-card-picture") as HTMLElement).click();
    expect(heard()[1]).toEqual([]);
    (card("volume-1").querySelector(".flow-card-picture") as HTMLElement).click();
    expect(heard()[1]).toEqual([{ ...NONE, gain: 6 }]);
  });

  it("offers no settings where this version can't read them, or in a locked Flow", () => {
    const { card, results } = chain("audio", node("volume", { gain: "loud" }));
    results(SONG, SONG);
    expect(slider(card("volume-1"), "Gain").disabled).toBe(true);
    const locked = setup();
    built.push(locked.cards);
    locked.deps.fileLocked = () => true;
    expect(slider(locked.cards.build(node("volume")), "Gain").disabled).toBe(true);
  });
});
