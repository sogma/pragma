// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AWAY_DELAY, createAwayFade } from "../../../web/lib/awayFade.ts";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});

afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

function setup() {
  const group = document.createElement("div");
  const box = document.createElement("div");
  box.className = "fades-when-away";
  const button = document.createElement("button");
  const field = document.createElement("input");
  box.append(button, field);
  group.append(box);
  document.body.append(group);
  const fade = createAwayFade(group);
  const pointer = (type: "pointerenter" | "pointerleave", pointerType = "mouse") =>
    group.dispatchEvent(new PointerEvent(type, { pointerType }));
  const away = () => group.classList.contains("pointer-away");
  return { group, button, field, fade, pointer, away };
}

describe("createAwayFade", () => {
  it("fades the controls a moment after the pointer leaves, and shows them as it returns", () => {
    const { fade, pointer, away } = setup();
    fade.enable(true);
    pointer("pointerenter");
    pointer("pointerleave");
    vi.advanceTimersByTime(AWAY_DELAY - 1);
    expect(away()).toBe(false);
    vi.advanceTimersByTime(1);
    expect(away()).toBe(true);
    pointer("pointerenter");
    expect(away()).toBe(false);
  });

  it("keeps them while the pane doesn't ask for it, and shows them when a pane that does leaves", () => {
    const { fade, pointer, away } = setup();
    pointer("pointerleave");
    vi.advanceTimersByTime(AWAY_DELAY);
    expect(away()).toBe(false);
    fade.enable(true);
    vi.advanceTimersByTime(AWAY_DELAY);
    expect(away()).toBe(true);
    fade.enable(false);
    expect(away()).toBe(false);
    vi.advanceTimersByTime(AWAY_DELAY);
    expect(away()).toBe(false);
  });

  it("fades them for a pane opened while the pointer is elsewhere", () => {
    const { fade, away } = setup();
    fade.enable(true);
    vi.advanceTimersByTime(AWAY_DELAY);
    expect(away()).toBe(true);
  });

  it("never fades them when a finger leaves", () => {
    const { fade, pointer, away } = setup();
    fade.enable(true);
    pointer("pointerenter", "touch");
    pointer("pointerleave", "touch");
    vi.advanceTimersByTime(AWAY_DELAY * 2);
    expect(away()).toBe(false);
  });

  it("holds them while a menu is open from one, and fades them a moment after it closes", () => {
    const { fade, pointer, button, away } = setup();
    fade.enable(true);
    pointer("pointerenter");
    button.setAttribute("aria-expanded", "true");
    pointer("pointerleave");
    vi.advanceTimersByTime(AWAY_DELAY * 3);
    expect(away()).toBe(false);
    button.setAttribute("aria-expanded", "false");
    vi.advanceTimersByTime(AWAY_DELAY);
    expect(away()).toBe(true);
  });

  it("holds them while a scrollbar is dragged past the group's edge", () => {
    const { fade, pointer, button, away } = setup();
    fade.enable(true);
    pointer("pointerenter");
    button.classList.add("is-dragging");
    pointer("pointerleave");
    vi.advanceTimersByTime(AWAY_DELAY * 2);
    expect(away()).toBe(false);
    button.classList.remove("is-dragging");
    vi.advanceTimersByTime(AWAY_DELAY);
    expect(away()).toBe(true);
  });

  it("holds them while a field in one is being typed into", () => {
    const { fade, pointer, field, away } = setup();
    fade.enable(true);
    pointer("pointerenter");
    field.focus();
    pointer("pointerleave");
    vi.advanceTimersByTime(AWAY_DELAY * 2);
    expect(away()).toBe(false);
    field.blur();
    vi.advanceTimersByTime(AWAY_DELAY);
    expect(away()).toBe(true);
  });

  it("shows them and stops listening once disposed", () => {
    const { fade, pointer, away } = setup();
    fade.enable(true);
    vi.advanceTimersByTime(AWAY_DELAY);
    fade.dispose();
    expect(away()).toBe(false);
    pointer("pointerleave");
    vi.advanceTimersByTime(AWAY_DELAY);
    expect(away()).toBe(false);
  });
});
