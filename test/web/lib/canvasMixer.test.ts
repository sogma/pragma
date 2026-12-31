// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChannelMixer } from "../../../src/protocol/channelMixer.ts";
import { createMixerEditor } from "../../../web/lib/canvasMixer.ts";
import { must } from "../../../web/lib/dom.ts";

afterEach(() => {
  document.body.replaceChildren();
});

// Keeps what it is given, as a layer and a node do.
function setup(mixer: ChannelMixer = {}, editable = true) {
  const preview = vi.fn();
  const cancel = vi.fn();
  const change = vi.fn((next: ChannelMixer) => editor.show(next, editable));
  const editor = createMixerEditor({ preview, change, cancel });
  document.body.append(editor.element);
  editor.show(mixer, editable);
  const slider = (name: string) => must<HTMLInputElement>(`input[type=range][aria-label="${name}"]`);
  const field = (name: string) => must<HTMLInputElement>(`input[type=text][aria-label="${name}"]`);
  const values = () => ["Red", "Green", "Blue", "Constant"].map((name) => field(name).value);
  const total = () => must(".canvas-mixer-total").textContent;
  const segments = [...editor.element.querySelectorAll<HTMLButtonElement>(".segmented-option")];
  const pressed = () => segments.filter((each) => each.ariaPressed === "true").map((each) => each.textContent);
  const marked = () => segments.filter((each) => each.classList.contains("edited")).map((each) => each.textContent);
  const pick = (name: string) => segments.find((each) => each.textContent === name)?.click();
  const reset = must<HTMLButtonElement>('button[aria-label="Reset all channels"]');
  const monochrome = must<HTMLButtonElement>('button[role="switch"][aria-label="Monochrome"]');
  return {
    editor,
    preview,
    change,
    cancel,
    slider,
    field,
    values,
    total,
    segments,
    pressed,
    marked,
    pick,
    reset,
    monochrome,
  };
}

function drag(slider: HTMLInputElement, value: number) {
  slider.value = String(value);
  slider.dispatchEvent(new Event("input"));
}

describe("Channel mixer's settings", () => {
  it("open on red as it is, its sliders running both ways from the middle", () => {
    const { editor, slider, values, pressed, marked, reset } = setup();
    expect([pressed(), marked(), values()]).toEqual([["R"], [], ["100%", "0%", "0%", "0%"]]);
    expect([slider("Green").min, slider("Green").max]).toEqual(["-200", "200"]);
    expect(editor.element.querySelectorAll(".number-box.centered")).toHaveLength(4);
    const tracks = ["Red", "Green", "Blue", "Constant"].map((name) => slider(name).dataset.track);
    expect(tracks).toEqual(["black-red-white", "black-green-white", "black-blue-white", "black-white"]);
    expect(reset.disabled).toBe(true);
  });

  it("draw a drag and save it once, on the channel chosen alone", () => {
    const { preview, change, slider, values, marked, pick, reset } = setup({ r: [80, 20, 0, 0] });
    pick("B");
    expect(values()).toEqual(["0%", "0%", "100%", "0%"]);
    drag(slider("Red"), 40);
    expect(preview).toHaveBeenLastCalledWith({ r: [80, 20, 0, 0], b: [40, 0, 100, 0] });
    expect(change).not.toHaveBeenCalled();
    slider("Red").dispatchEvent(new Event("change"));
    expect(change).toHaveBeenCalledExactlyOnceWith({ r: [80, 20, 0, 0], b: [40, 0, 100, 0] });
    expect(marked()).toEqual(["R", "B"]);
    reset.click();
    expect(change).toHaveBeenLastCalledWith({});
    expect([marked(), reset.disabled]).toEqual([[], true]);
  });

  it("add up the red, green and blue of what is shown, the constant left out, as they are dragged", () => {
    const { slider, total, pick, cancel, monochrome } = setup({ r: [100, 13, 0, 40], b: [-60, 0, 20, 0] });
    expect(total()).toBe("Total113%");
    pick("G");
    expect(total()).toBe("Total100%");
    pick("B");
    expect(total()).toBe("Total\u221240%");
    drag(slider("Green"), 90);
    expect(total()).toBe("Total50%");
    slider("Green").dispatchEvent(new Event("pointercancel"));
    expect(cancel).toHaveBeenCalledOnce();
    expect(total()).toBe("Total\u221240%");
    drag(slider("Constant"), 25);
    expect(total()).toBe("Total\u221240%");
    slider("Constant").dispatchEvent(new Event("change"));
    monochrome.click();
    expect(total()).toBe("Total100%");
    drag(slider("Red"), 41);
    slider("Red").dispatchEvent(new Event("change"));
    expect(total()).toBe("Total120%");
  });

  it("start with Monochrome, which turns the channels under it off, and end with the constant under the total", () => {
    const { editor } = setup();
    const names = [...editor.element.children].map(
      (row) => row.querySelector("[aria-label]")?.getAttribute("aria-label") ?? row.firstChild?.textContent,
    );
    expect(names).toEqual(["Monochrome", "Output channel", "Red", "Green", "Blue", "Total", "Constant"]);
  });

  it("put a source back to the channel's own share with a double click, and forget one back as it came", () => {
    const { change, slider, pick } = setup({ g: [30, 60, 0, 0] });
    pick("G");
    slider("Green").dispatchEvent(new MouseEvent("dblclick"));
    expect(change).toHaveBeenLastCalledWith({ g: [30, 100, 0, 0] });
    slider("Red").dispatchEvent(new MouseEvent("dblclick"));
    expect(change).toHaveBeenLastCalledWith({});
  });

  it("mix one gray for all three in Monochrome, and give their own mixes back after it", () => {
    const own: ChannelMixer = { r: [0, 0, 100, 0] };
    const { change, slider, values, segments, pressed, monochrome } = setup(own);
    monochrome.click();
    expect(change).toHaveBeenLastCalledWith({ ...own, gray: [21, 72, 7, 0] });
    expect([pressed(), values()]).toEqual([[], ["21%", "72%", "7%", "0%"]]);
    expect(segments.every((each) => each.disabled)).toBe(true);
    drag(slider("Constant"), -5);
    slider("Constant").dispatchEvent(new Event("change"));
    expect(change).toHaveBeenLastCalledWith({ ...own, gray: [21, 72, 7, -5] });
    slider("Constant").dispatchEvent(new MouseEvent("dblclick"));
    expect(change).toHaveBeenLastCalledWith({ ...own, gray: [21, 72, 7, 0] });
    monochrome.click();
    expect(change).toHaveBeenLastCalledWith(own);
    expect([pressed(), values(), monochrome.ariaChecked]).toEqual([["R"], ["0%", "0%", "100%", "0%"], "false"]);
  });

  it("save a number typed before another channel is picked on the one it was typed for", () => {
    const { change, field, pick } = setup();
    field("Green").focus();
    field("Green").value = "35";
    field("Green").dispatchEvent(new Event("input"));
    field("Green").blur();
    pick("G");
    expect(change).toHaveBeenCalledExactlyOnceWith({ r: [100, 35, 0, 0] });
  });

  it("can be read channel by channel on a locked layer, and not changed", () => {
    const { slider, field, values, pick, reset, monochrome } = setup({ g: [10, 90, 0, 0] }, false);
    pick("G");
    expect(values()).toEqual(["10%", "90%", "0%", "0%"]);
    expect([slider("Red"), field("Red"), reset, monochrome].every((each) => each.disabled)).toBe(true);
  });
});
