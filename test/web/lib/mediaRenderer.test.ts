// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AdjustmentLayerLook } from "../../../src/protocol/canvasFile.ts";
import { DEFAULT_FILM } from "../../../src/protocol/canvasFilm.ts";
import { DEFAULT_GRADING } from "../../../src/protocol/colorGrading.ts";
import { adjustMedia, throughLutFile } from "../../../src/protocol/mediaSteps.ts";
import { fileMedia, type Media, mediaAfter } from "../../../src/protocol/mediaValue.ts";
import { changeVolume } from "../../../src/protocol/volume.ts";
import { createMediaRenderer, type LivePicture, type MediaFiles } from "../../../web/lib/mediaRenderer.ts";
import type { PictureDrawer } from "../../../web/lib/pictureDrawer.ts";

const PHOTO = fileMedia("space:photo.jpg", "a".repeat(64), "image/jpeg", { width: 4000, height: 3000 });
const OTHER = fileMedia("space:other.jpg", "b".repeat(64), "image/jpeg", { width: 4000, height: 3000 });
const CUBE = fileMedia("space:look.cube", "c".repeat(64), "text/plain");

const brighter = (brightness: number): AdjustmentLayerLook => ({
  filter: "brightness-contrast",
  brightness,
  contrast: 100,
});
const film = (grain: number): AdjustmentLayerLook => ({ filter: "film", film: { ...DEFAULT_FILM, grain } });
/** A chain's value after each of its steps. */
function chain(base: Media, looks: readonly AdjustmentLayerLook[]): Media[] {
  const stages: Media[] = [];
  for (const look of looks) stages.push(adjustMedia(stages.at(-1) ?? base, look));
  return stages;
}

let entered: (entries: { target: Element; isIntersecting: boolean }[]) => void;
let resized: () => void;
/** How long drawing has held up the page. */
let blocked = 0;

/** The widest a picture gets while a drag can't keep up. */
const SMALL = 591;

/** Everything asked of the drawer, a picture named by its size. It answers after
 * `took` milliseconds, and each full-size change holds up the page for `blocks`. */
function fakeDrawer({ took = 1, most = 2048 * 2048, blocks = 0 } = {}) {
  const calls: string[] = [];
  const state = { ready: true, took, blocks, live: new Set<object>(), reset: () => {} };
  type Fake = { width: number; height: number };
  const make = (width: number, height: number): Fake => {
    const picture = { width, height };
    state.live.add(picture);
    return picture;
  };
  const drawer: PictureDrawer<Fake> = {
    most,
    ready: () => state.ready,
    load: (_image, width, height) => {
      calls.push(`load ${width}×${height}`);
      return make(width, height);
    },
    change: ({ width, height }, change) => {
      calls.push(`change ${Object.keys(change)[0]} ${width}×${height}`);
      if (width > SMALL) blocked += state.blocks;
      return make(width, height);
    },
    show: (picture, card, width, height) => {
      if (!state.live.has(picture)) throw new Error("Shown after it was let go");
      calls.push(`show ${card.id} ${width}×${height}`);
      return true;
    },
    free: (picture) => {
      state.live.delete(picture);
    },
    finished: () => new Promise((resolve) => setTimeout(resolve, state.took)),
    rest() {},
  };
  return { calls, state, drawer };
}

const files: MediaFiles = {
  picture: vi.fn(async () => ({ image: document.createElement("canvas"), width: 4000, height: 3000 })),
  lut: vi.fn(async () => ({
    size: 2,
    domainMin: [0, 0, 0] as [number, number, number],
    domainMax: [1, 1, 1] as [number, number, number],
    table: new Float32Array(24),
  })),
};

function setup(options?: Parameters<typeof fakeDrawer>[0], given: Partial<MediaFiles> = {}) {
  const { calls, state, drawer } = fakeDrawer(options);
  const renderer = createMediaRenderer({ ...files, ...given }, (reset) => {
    state.reset = reset;
    return drawer;
  });
  const card = (
    id: string,
    width = 300,
    height = 225,
    ...args: Parameters<typeof renderer.livePicture>
  ): LivePicture => {
    const picture = renderer.livePicture(...args);
    picture.el.id = id;
    for (const [side, value] of [
      ["clientWidth", width],
      ["clientHeight", height],
    ] as const) {
      Object.defineProperty(picture.el, side, { value, configurable: true });
    }
    entered([{ target: picture.el, isIntersecting: true }]);
    return picture;
  };
  const said = async (ms = 100) => {
    await vi.advanceTimersByTimeAsync(ms);
    return calls.splice(0);
  };
  return { card, said, state };
}

const count = (calls: readonly string[], kind: string) => calls.filter((call) => call.startsWith(kind)).length;

beforeEach(() => {
  vi.useFakeTimers();
  blocked = 0;
  const now = performance.now.bind(performance);
  vi.spyOn(performance, "now").mockImplementation(() => now() + blocked);
  vi.stubGlobal("devicePixelRatio", 1);
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: typeof entered) {
        entered = callback;
      }
      observe() {}
    },
  );
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        resized = callback;
      }
      observe() {}
      unobserve() {}
    },
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("live pictures", () => {
  it("draws a chain of ten once, on ten cards and one more", async () => {
    const { card, said } = setup();
    const stages = chain(
      PHOTO,
      Array.from({ length: 10 }, (_, i) => brighter(101 + i)),
    );
    for (const [i, stage] of [...stages, stages[9]].entries()) card(`card${i}`).show(stage);
    const calls = await said();
    expect(count(calls, "load")).toBe(1);
    expect(count(calls, "change")).toBe(10);
    expect(count(calls, "show")).toBe(11);
    expect(await said()).toEqual([]);
  });

  it("redraws a changed step and what follows it, and nothing before", async () => {
    const { card, said, state } = setup();
    const looks = [brighter(110), brighter(120), brighter(130)];
    const cards = chain(PHOTO, looks).map((stage, i) => {
      const each = card(`card${i}`);
      each.show(stage);
      return each;
    });
    await said();
    const held = state.live.size;
    const next = chain(PHOTO, [looks[0], brighter(90), looks[2]]);
    for (const [i, each] of cards.entries()) each.show(next[i]);
    expect(await said()).toEqual([
      "change matrices 1182×887",
      "show card1 600×450",
      "change matrices 1182×887",
      "show card2 600×450",
    ]);
    expect(state.live.size).toBe(held);
  });

  it("lets branches read one picture", async () => {
    const { card, said } = setup();
    const base = adjustMedia(PHOTO, brighter(110));
    card("left").show(adjustMedia(base, brighter(120)));
    card("right").show(adjustMedia(base, { filter: "sepia", amount: 50 }));
    const calls = await said();
    expect([count(calls, "load"), count(calls, "change")]).toEqual([1, 3]);
  });

  it("draws for the cards on screen alone, and lets the rest go", async () => {
    const { card, said, state } = setup();
    const [first, second] = chain(PHOTO, [brighter(110), brighter(120)]);
    const near = card("near");
    const far = card("far");
    entered([{ target: near.el, isIntersecting: false }]);
    near.show(first);
    far.show(second);
    expect(await said()).toEqual([
      "load 1182×887",
      "change matrices 1182×887",
      "change matrices 1182×887",
      "show far 600×450",
    ]);
    entered([{ target: far.el, isIntersecting: false }]);
    expect(await said()).toEqual([]);
    expect(state.live.size).toBe(0);
    // Its canvas still holds what it drew.
    entered([{ target: far.el, isIntersecting: true }]);
    expect(await said()).toEqual([]);
  });

  it("draws at the preview's size once a Film shows, and shrinks it onto the card", async () => {
    const { card, said } = setup();
    const [plain, filmed] = chain(PHOTO, [brighter(110), film(40)]);
    card("plain").show(plain);
    expect(await said()).toEqual(["load 1182×887", "change matrices 1182×887", "show plain 600×450"]);
    card("filmed").show(filmed);
    expect(await said()).toEqual([
      "load 2365×1774",
      "change matrices 2365×1774",
      "change film 2365×1774",
      "show filmed 600×450",
    ]);
  });

  it("grades at the card's size until the adjustment needs neighboring pixels", async () => {
    const { card, said } = setup();
    const grade = (detail: number) =>
      adjustMedia(PHOTO, { filter: "color-grading", grading: { ...DEFAULT_GRADING, temperature: 10, detail } });
    const shown = card("grade");
    shown.show(grade(0));
    expect(await said()).toEqual(["load 1182×887", "change grading 1182×887", "show grade 600×450"]);
    shown.show(grade(50));
    expect(await said()).toEqual(["load 2365×1774", "change grading 2365×1774", "show grade 600×450"]);
  });

  it("follows a card that grows", async () => {
    const { card, said } = setup();
    const only = card("only");
    only.show(adjustMedia(PHOTO, brighter(110)));
    await said();
    for (const [side, value] of [
      ["clientWidth", 800],
      ["clientHeight", 600],
    ] as const) {
      Object.defineProperty(only.el, side, { value, configurable: true });
    }
    resized();
    expect(await said()).toEqual(["load 2365×1774", "change matrices 2365×1774", "show only 1600×1200"]);
  });

  it("goes on with small pictures while a drag can't keep up, and draws the last in full", async () => {
    const { card, said } = setup({ took: 80 });
    const settled = vi.fn();
    const only = card("only", 300, 225, settled);
    const at = (grain: number) => only.show(adjustMedia(PHOTO, film(grain)));
    at(10);
    await said(1000);
    // The first drawing also loads and compiles, so the second is what tells.
    at(11);
    expect(await said(1000)).toEqual(["change film 2365×1774", "show only 600×450"]);
    at(12);
    expect(await said(120)).toEqual(["load 591×443", "change film 591×443", "show only 591×443"]);
    at(13);
    expect(await said(120)).toEqual(["change film 591×443", "show only 591×443"]);
    expect(settled).toHaveBeenLastCalledWith(undefined, { width: 4000, height: 3000, draft: true });
    expect(await said(1000)).toEqual(["change film 2365×1774", "show only 600×450"]);
    expect(settled).toHaveBeenLastCalledWith(undefined, { width: 4000, height: 3000, draft: false });
    expect(await said(1000)).toEqual([]);
  });

  it("opens a still preview sharp while a drag on the same source keeps using drafts", async () => {
    const { card, said } = setup({ blocks: 60 });
    const slider = card("slider");
    const original = adjustMedia(PHOTO, brighter(110));
    slider.show(original);
    await said(1000);

    const settled = vi.fn();
    slider.show(adjustMedia(PHOTO, brighter(120)));
    card("preview", 800, 600, settled, { stillPreview: true }).show(original);
    const first = await said(100);
    expect(first).toContain("show slider 591×443");
    expect(first).toContain("show preview 1600×1200");
    expect(settled).toHaveBeenCalledExactlyOnceWith(undefined, { width: 4000, height: 3000, draft: false });
    expect(await said(1000)).toEqual(["change matrices 2365×1774", "show slider 600×450"]);
  });

  it("shows the matching card while a slow preview opens without rendering another draft", async () => {
    const { card, said } = setup({ blocks: 60 });
    const photo = card("photo");
    const graded = adjustMedia(PHOTO, brighter(110));
    photo.show(graded);
    await said(1000);
    const drawImage = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      drawImage,
    } as unknown as CanvasRenderingContext2D);
    const settled = vi.fn();
    const preview = card("preview", 800, 600, settled, { stillPreview: true });
    preview.show(graded);
    document.body.append(preview.el);
    await Promise.resolve();
    preview.el.remove();
    expect(drawImage).toHaveBeenCalledExactlyOnceWith(photo.el, 0, 0);
    expect(settled).toHaveBeenLastCalledWith(undefined, { width: 4000, height: 3000, draft: true });
    expect(await said(100)).toEqual(["load 2365×1774", "change matrices 2365×1774", "show preview 1600×1200"]);
    expect(settled).toHaveBeenLastCalledWith(undefined, { width: 4000, height: 3000, draft: false });
    expect(await said(1000)).toEqual([]);
  });

  it("keeps a smaller canvas source a draft until the preview gets its original", async () => {
    const { card, said } = setup(
      {},
      {
        picture: async (media) => ({
          ...(await files.picture(media, media.id, () => {})),
          scale: media === PHOTO ? 0.1 : 1,
        }),
      },
    );
    const settled = vi.fn();
    const decoded = vi.fn();
    const preview = card("preview", 800, 600, settled, { stillPreview: true, decoded });
    preview.show(PHOTO);
    await said();
    expect(decoded).not.toHaveBeenCalled();
    expect(settled).toHaveBeenLastCalledWith(undefined, { width: 4000, height: 3000, draft: true });
    settled.mockClear();
    preview.show(OTHER);
    await said();
    expect(decoded).toHaveBeenCalledBefore(settled);
    expect(settled).toHaveBeenLastCalledWith(undefined, { width: 4000, height: 3000, draft: false });
  });

  it("lets the page go on between the pictures of a Flow that opens, each sharp at once", async () => {
    const { card, said } = setup({ blocks: 30 });
    for (let i = 0; i < 6; i++) card(`branch${i}`).show(adjustMedia(PHOTO, brighter(101 + i)));
    const passes: number[] = [];
    const all: string[] = [];
    while (all.length < 13 && passes.length < 20) {
      const calls = await said(17);
      all.push(...calls);
      if (calls.length) passes.push(count(calls, "show"));
    }
    expect(passes).toEqual([2, 2, 2]);
    expect(all.filter((call) => call.startsWith("load"))).toEqual(["load 1182×887"]);
    expect(count(all, "show")).toBe(6);
  });

  it("draws the rest of a chain small once a drag falls behind, and sharpens it a few cards at a time", async () => {
    const { card, said, state } = setup();
    const cards = Array.from({ length: 5 }, (_, i) => card(`card${i}`));
    const show = (first: number) => {
      const stages = chain(
        PHOTO,
        cards.map((_, i) => brighter(i ? 100 + i : first)),
      );
      for (const [i, stage] of stages.entries()) cards[i].show(stage);
    };
    show(110);
    await said(1000);
    state.blocks = 30;
    show(120);
    const drag = await said(100);
    const shown = (calls: string[]) => calls.filter((call) => call.startsWith("show")).map((call) => call.slice(5));
    expect(shown(drag)).toEqual(["card0 600×450", "card1 600×450", "card2 591×443", "card3 591×443", "card4 591×443"]);
    expect(shown(await said(1000))).toEqual(["card2 600×450", "card3 600×450", "card4 600×450"]);
    expect(await said(1000)).toEqual([]);
  });

  it("starts a drag small once a picture has held up the page, not after a mere wait for many", async () => {
    for (const [options, first] of [
      [{ blocks: 60 }, "591×443"],
      [{ took: 100 }, "600×450"],
    ] as const) {
      const { card, said } = setup(options);
      const cards = ["a", "b", "c"].map((id) => card(id));
      const show = (brightness: number) => {
        for (const [i, each] of cards.entries()) each.show(adjustMedia(PHOTO, brighter(brightness + i)));
      };
      const shown = (calls: string[]) =>
        calls.filter((call) => call.startsWith("show")).map((call) => call.split(" ").slice(1) as [string, string]);
      show(110);
      expect(Object.fromEntries(shown(await said(2000)))).toEqual({ a: "600×450", b: "600×450", c: "600×450" });
      show(120);
      expect(shown(await said(20))[0]).toEqual(["a", first]);
    }
  });

  it("starts no drawing before the last is done", async () => {
    const { card, said } = setup({ took: 400 });
    const only = card("only");
    only.show(adjustMedia(PHOTO, brighter(110)));
    await said(100);
    for (const brightness of [111, 112, 113]) only.show(adjustMedia(PHOTO, brighter(brightness)));
    expect(await said(200)).toEqual([]);
    expect(await said(200)).toEqual(["change matrices 1182×887", "show only 600×450"]);
  });

  it("reads a LUT file once for the chains that take it", async () => {
    const { card, said } = setup();
    card("one").show(throughLutFile(PHOTO, CUBE));
    card("two").show(throughLutFile(adjustMedia(PHOTO, brighter(110)), CUBE));
    const calls = await said();
    expect(count(calls, "change lut")).toBe(2);
    expect(files.lut).toHaveBeenCalledTimes(1);
  });

  it("reads a picture from the file that gave it last", async () => {
    const picture = vi.fn(files.picture);
    const { card, said } = setup({}, { picture });
    const only = card("only");
    const from = (path: string) => adjustMedia(fileMedia(path, PHOTO.id, "image/jpeg"), brighter(110));
    only.show(from("space:photo.jpg"));
    await said();
    only.show(from("space:copy.jpg"));
    expect(await said()).toEqual([]);
    entered([{ target: only.el, isIntersecting: false }]);
    await said();
    Object.defineProperty(only.el, "clientWidth", { value: 400 });
    entered([{ target: only.el, isIntersecting: true }]);
    await said();
    expect(
      picture.mock.calls.map(
        ([
          {
            files: [file],
          },
        ]) => file.path,
      ),
    ).toEqual(["space:photo.jpg", "space:copy.jpg"]);
  });

  it("says why a picture can't be shown, and goes on with the others", async () => {
    const gone = vi.fn(async (media: Media) => {
      if (media.id === PHOTO.id || PHOTO.id in media.parts) throw new Error("photo.jpg is gone");
      return { image: document.createElement("canvas"), width: 4000, height: 3000 };
    });
    const { card, said } = setup({}, { picture: gone as MediaFiles["picture"] });
    const heard: Record<string, (string | undefined)[]> = { missing: [], unknown: [], fine: [] };
    const listen = (name: string) => (problem?: string) => heard[name].push(problem);
    card("missing", 300, 225, listen("missing")).show(adjustMedia(PHOTO, brighter(110)));
    card("unknown", 300, 225, listen("unknown")).show(mediaAfter("glow", "glow(4)", [OTHER]));
    card("fine", 300, 225, listen("fine")).show(adjustMedia(OTHER, brighter(110)));
    await said();
    expect(heard).toEqual({
      missing: ["photo.jpg is gone"],
      unknown: [`This version of Pragma can't draw the step "glow(4)"`],
      fine: [undefined],
    });
    await said();
    expect(gone).toHaveBeenCalledTimes(2);
  });

  it("reads a picture again once a card lets go of it and is given it again", async () => {
    const picture = vi.fn(files.picture).mockRejectedValueOnce(new Error("photo.jpg is gone"));
    const { card, said } = setup({}, { picture });
    const heard: (string | undefined)[] = [];
    const only = card("only", 300, 225, (problem) => heard.push(problem));
    const media = adjustMedia(PHOTO, brighter(110));
    only.show(media);
    expect(await said()).toEqual([]);
    only.show(undefined);
    only.show(media);
    expect(count(await said(), "show")).toBe(1);
    expect(heard).toEqual(["photo.jpg is gone", undefined]);
  });

  describe("of a clip", () => {
    const CLIP = fileMedia("space:clip.mp4", "d".repeat(64), "video/mp4", { width: 4000, height: 3000, duration: 12 });
    /** A clip to be moved on a frame, and how often it was closed. */
    function clip() {
      const close = vi.fn();
      let moved = () => {};
      const picture: MediaFiles["picture"] = async (_media, _id, next) => {
        moved = next;
        return { image: document.createElement("canvas"), width: 4000, height: 3000, close };
      };
      return { close, picture, next: () => moved() };
    }

    it("draws each frame once for all its cards, and keeps none of the last", async () => {
      const { picture, next } = clip();
      const { card, said, state } = setup({}, { picture });
      const [first, second] = chain(CLIP, [brighter(110), brighter(120)]);
      card("first").show(first);
      card("second").show(second);
      const drawn = await said();
      expect([count(drawn, "load"), count(drawn, "change"), count(drawn, "show")]).toEqual([1, 2, 2]);
      const held = state.live.size;
      for (let frame = 0; frame < 3; frame++) {
        next();
        expect(await said()).toEqual(drawn);
        expect(state.live.size).toBe(held);
      }
      expect(await said()).toEqual([]);
    });

    it("draws the frames of one that a change of its steps left where it was", async () => {
      const { picture, next } = clip();
      const { card, said } = setup({}, { picture });
      const only = card("only");
      only.show(adjustMedia(CLIP, brighter(110)));
      next();
      await said();
      only.show(adjustMedia(CLIP, brighter(120)));
      expect(await said()).toEqual(["change matrices 1182×887", "show only 600×450"]);
    });

    it("leaves its sound's steps to what plays it", async () => {
      const { picture } = clip();
      const { card, said } = setup({}, { picture });
      card("only").show(changeVolume(adjustMedia(CLIP, brighter(110)), { gain: -6, fadeIn: 0, fadeOut: 0 }));
      expect(await said()).toEqual(["load 1182×887", "change matrices 1182×887", "show only 600×450"]);
    });

    it("is closed once no card on screen shows it", async () => {
      const { close, picture } = clip();
      const { card, said } = setup({}, { picture });
      const [near, far] = [card("near"), card("far")];
      near.show(adjustMedia(CLIP, brighter(110)));
      far.show(adjustMedia(CLIP, brighter(120)));
      await said();
      entered([{ target: near.el, isIntersecting: false }]);
      await said();
      expect(close).not.toHaveBeenCalled();
      far.show(undefined);
      await said();
      expect(close).toHaveBeenCalledTimes(1);
    });

    it("is closed when it comes too late", async () => {
      const { close, picture } = clip();
      let open = () => {};
      const slow: MediaFiles["picture"] = async (...given) => {
        await new Promise<void>((resolve) => {
          open = resolve;
        });
        return picture(...given);
      };
      const { card, said } = setup({}, { picture: slow });
      const only = card("only");
      only.show(adjustMedia(CLIP, brighter(110)));
      await said();
      only.show(undefined);
      await said();
      open();
      expect(await said()).toEqual([]);
      expect(close).toHaveBeenCalledTimes(1);
    });

    it("goes small after three late frames in a row, and sharp once it rests", async () => {
      const { picture, next } = clip();
      const { card, said, state } = setup({}, { picture });
      card("only").show(adjustMedia(CLIP, film(10)));
      await said(1000);
      const sizes: string[] = [];
      const play = async (...took: number[]) => {
        for (const ms of took) {
          state.took = ms;
          next();
          sizes.push(...(await said(150)).filter((call) => call.startsWith("load")));
        }
      };
      const [full, small] = ["load 2365×1774", "load 591×443"];
      await play(80, 80, 10, 80, 80, 80, 80, 80);
      expect(sizes).toEqual([full, full, full, full, full, full, small, small]);
      expect((await said(1000)).filter((call) => call.startsWith("load"))).toEqual([full]);
    });
  });

  it("draws everything again after the GPU was reset", async () => {
    const { card, said, state } = setup();
    card("only").show(adjustMedia(PHOTO, brighter(110)));
    const drawn = await said();
    state.ready = false;
    state.reset();
    expect(await said()).toEqual([]);
    state.ready = true;
    state.reset();
    expect(await said()).toEqual(drawn);
    expect(await said(5000)).toEqual([]);
  });

  it("leaves it to the processor when the GPU stays away", async () => {
    const { card, said, state } = setup();
    const heard: (string | undefined)[] = [];
    card("only", 300, 225, (problem) => heard.push(problem)).show(adjustMedia(PHOTO, brighter(110)));
    await said();
    // The processor draws on a page's own canvas, which jsdom has none of.
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    state.ready = false;
    state.reset();
    await said(2900);
    expect(heard).toEqual([undefined]);
    expect(await said(200)).toEqual([]);
    expect(heard).toEqual([undefined, "This browser can't draw pictures"]);
  });

  it("waits for a card to have a size, and shows nothing for none", async () => {
    const { card, said } = setup();
    const only = card("only", 0, 0);
    only.show(adjustMedia(PHOTO, brighter(110)));
    expect(await said()).toEqual([]);
    only.show(undefined);
    expect(await said()).toEqual([]);
    expect(files.picture).not.toHaveBeenCalled();
  });
});
