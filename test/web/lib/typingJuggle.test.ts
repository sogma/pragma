// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type DotPlace, dotsAt, startJuggle } from "../../../web/lib/typingJuggle.ts";

const FLIGHT = 1.8;
const HIGH_FLIGHT = FLIGHT * Math.SQRT2;
const normal = (): number => FLIGHT;

function expectAt(place: DotPlace, x: number, y: number): void {
  expect(place.x).toBeCloseTo(x, 2);
  expect(place.y).toBeCloseTo(y, 2);
}

describe("where the dots are", () => {
  it("throws a ball over the top into the other hand, scoops it and throws it back", () => {
    const at = (beat: number) => dotsAt(beat, 1, normal)[0];
    expectAt(at(0), 13.5, 18.2);
    expectAt(at(0.9), 7, 6.2);
    expectAt(at(1.8), 0.5, 18.2);
    expect(at(2.4).y).toBeCloseTo(22.6, 2);
    expectAt(at(3), 7.5, 18.2);
    expectAt(at(3.9), 14, 6.2);
    expectAt(at(6), 13.5, 18.2);
  });

  it("keeps the balls two beats apart on the one path", () => {
    for (const beat of [0, 0.7, 1.9, 2.5, 4.2]) {
      const [, second, third] = dotsAt(beat, 1, normal);
      const later = (by: number) => dotsAt(beat + by, 1, normal)[0];
      expectAt(second, later(2).x, later(2).y);
      expectAt(third, later(4).x, later(4).y);
    }
  });

  it("raises every throw with the arc", () => {
    expect(dotsAt(0.9, 1.5, normal)[0].y).toBeCloseTo(18.2 - 18, 2);
  });

  it("throws a high ball twice as high, still into the other hand, on the same beat", () => {
    const flightOf = (thrown: number) => (thrown === 0 ? HIGH_FLIGHT : FLIGHT);
    const at = (beat: number) => dotsAt(beat, 1, flightOf)[0];
    expectAt(at(HIGH_FLIGHT / 2), 7, 18.2 - 24);
    expectAt(at(HIGH_FLIGHT), 0.5, 18.2);
    expectAt(at(3), 7.5, 18.2);
    expectAt(at(3.9), 14, 6.2);
  });
});

// Frames run by hand, each at the time a test gives it.
let frames: FrameRequestCallback[] = [];
function runFrame(now: number): void {
  const due = frames;
  frames = [];
  for (const frame of due) frame(now);
}

function dotsBox(): HTMLElement {
  const dots = document.createElement("div");
  dots.append(...[0, 1, 2].map(() => document.createElement("span")));
  return dots;
}

const placesOf = (dots: HTMLElement): string[] =>
  [...dots.children].map((ball) => (ball as HTMLElement).style.getPropertyValue("translate"));

// The highest any dot reaches (the smallest y) between two times, a frame
// every 4ms.
function topBetween(dots: HTMLElement, from: number, to: number): number {
  let top = Number.POSITIVE_INFINITY;
  for (let now = from; now <= to; now += 4) {
    runFrame(now);
    for (const place of placesOf(dots)) top = Math.min(top, Number.parseFloat(place.split(" ")[1]));
  }
  return top;
}

beforeEach(() => {
  frames = [];
  vi.stubGlobal("requestAnimationFrame", (frame: FrameRequestCallback) => frames.push(frame));
  vi.stubGlobal("cancelAnimationFrame", () => {});
  vi.spyOn(performance, "now").mockReturnValue(0);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the juggle while a reply is on its way", () => {
  it("places the dots before the first frame", () => {
    const dots = dotsBox();
    startJuggle(dots);
    expect(placesOf(dots)[0]).toBe("13.5px 18.2px");
    expect(frames).toHaveLength(1);
  });

  it("quickens to a 1.2s loop over ten seconds with throws risen by half, then holds", () => {
    const dots = dotsBox();
    // The first burst comes at 8.5s and the next not before 20s.
    startJuggle(dots, () => 0.999);
    expect(topBetween(dots, 0, 1000)).toBeGreaterThan(18.2 - 12.3);
    topBetween(dots, 1004, 10_996);
    expect(topBetween(dots, 11_000, 14_000)).toBeCloseTo(18.2 - 18, 1);
    runFrame(15_000);
    const then = placesOf(dots);
    runFrame(16_200);
    const parse = (places: string[]) => places.flatMap((place) => place.split(" ").map(Number.parseFloat));
    for (const [i, value] of parse(placesOf(dots)).entries()) expect(value).toBeCloseTo(parse(then)[i], 1);
  });

  it("throws a burst twice as high no sooner than 2.5s in, then picks the cascade up again", () => {
    const dots = dotsBox();
    startJuggle(dots, () => 0);
    const arcAt = (ms: number) => {
      const t = ms / 10_000;
      return 1 + 0.5 * t * t * (3 - 2 * t);
    };
    expect(topBetween(dots, 0, 2496)).toBeGreaterThan(18.2 - 12 * arcAt(2500) - 0.01);
    expect(topBetween(dots, 2500, 5000)).toBeLessThan(18.2 - 2 * 12 * arcAt(2500) + 0.5);
    expect(topBetween(dots, 5600, 8400)).toBeGreaterThan(18.2 - 12 * arcAt(8400) - 0.01);
  });

  it("stops when told to, handing the dots back to the stylesheet", () => {
    const dots = dotsBox();
    const stop = startJuggle(dots);
    runFrame(500);
    expect(frames).toHaveLength(1);

    stop();
    expect(placesOf(dots)).toEqual(["", "", ""]);
    runFrame(600);
    expect(frames).toHaveLength(0);
    expect(placesOf(dots)).toEqual(["", "", ""]);
  });

  it("leaves the dots at rest under reduced motion", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === "(prefers-reduced-motion: reduce)" }));
    const dots = dotsBox();
    startJuggle(dots);
    expect(frames).toHaveLength(0);
    expect(placesOf(dots)).toEqual(["", "", ""]);
  });
});
