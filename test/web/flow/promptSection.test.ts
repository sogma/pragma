// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PortValue } from "../../../src/protocol/flowExecutors.ts";
import { inlineMedia } from "../../../src/protocol/mediaValue.ts";
import type { FlowEdgeInstance, FlowGraph, FlowNodeInstance } from "../../../src/protocol/types.ts";
import { broughtWires } from "../../../web/flow/broughtWires.ts";
import { createPromptSection } from "../../../web/flow/promptSection.ts";
import { openPromptSections } from "../../../web/services/settings.ts";

// A Generate card's Prompt section: folded until opened, what it shows of the
// wires, and where the fold is kept.

const wire = (source: string, sourcePort: string, targetPort: string): FlowEdgeInstance => ({
  id: `${source}>${targetPort}`,
  source,
  sourcePort,
  target: "gen-1",
  targetPort,
});
const PROMPT = wire("prompt-1", "prompt", "prompt");
const says = (text: string, rest: object = {}): Record<string, PortValue> => ({
  prompt: { type: "prompt", text, images: [], ...rest } as PortValue,
});
const picture: Record<string, PortValue> = { image: { type: "image", ...inlineMedia("image/png", "BBBB") } };

function build(edges: FlowEdgeInstance[] = [PROMPT], type = "generateVideo") {
  const node: FlowNodeInstance = { id: "gen-1", type, position: { x: 0, y: 0 }, config: {} };
  const graph: FlowGraph = { nodes: [node], edges };
  const deps = {
    graph: () => graph,
    flowPath: () => "a.flow.html",
    openChipMenu: vi.fn(),
    previewResult: vi.fn(),
    opened: vi.fn(),
    layoutChanged: vi.fn(),
  };
  const section = createPromptSection(node, deps);
  section.setWired(edges.some((edge) => edge.targetPort === "prompt"));
  const { el } = section;
  const toggle = el.querySelector(".flow-fold-toggle") as HTMLButtonElement;
  const box = () => el.querySelector(".flow-prompt-received");
  return {
    node,
    graph,
    deps,
    section,
    el,
    toggle,
    text: () => box()?.textContent,
    // Drawn only while the box is empty.
    hint: () => (box()?.textContent ? undefined : box()?.getAttribute("aria-placeholder")),
    thumbs: () => [...el.querySelectorAll<HTMLElement>(".flow-media-thumb")].map((thumb) => thumb.dataset.tooltip),
    problem: () => {
      const line = el.querySelector<HTMLElement>(".inline-warning");
      return line?.hidden ? undefined : line?.textContent;
    },
  };
}

beforeEach(() => openPromptSections.set([]));

describe("a Generate card's Prompt section", () => {
  it("is folded until opened, asks to be filled then, and keeps the fold out of the Flow", () => {
    const { deps, el, node, section, toggle, hint } = build();
    expect([el.hidden, toggle.getAttribute("aria-expanded"), section.showing()]).toEqual([false, "false", false]);
    expect(deps.opened).not.toHaveBeenCalled();
    toggle.click();
    expect([toggle.getAttribute("aria-expanded"), section.showing()]).toEqual(["true", true]);
    expect(deps.opened).toHaveBeenCalledOnce();
    expect(hint()).toBe("Waiting for a node before this one");
    expect(node).toEqual({ id: "gen-1", type: "generateVideo", position: { x: 0, y: 0 }, config: {} });

    // The card drawn again, as on every tab switch.
    const again = build();
    expect([again.section.showing(), again.deps.opened.mock.calls.length]).toEqual([true, 1]);
    again.toggle.click();
    expect([openPromptSections.get(), build().section.showing()]).toEqual([[], false]);
  });

  it("shows the text, and the prompt's files and the pins' by the numbers it names them with", () => {
    const { deps, el, section, text, thumbs, toggle, problem } = build([PROMPT, wire("load-1", "image", "image_2")]);
    toggle.click();
    const own = { ...inlineMedia("image/png", "AAAA"), path: "/cast/lina.png" };
    section.show(
      new Map([
        ["prompt-1", says("@image_1 meets @image_3", { images: [own] })],
        ["load-1", picture],
      ]),
    );
    expect(text()).toBe("@image_1 meets @image_3");
    expect(thumbs()).toEqual(["@image_1\ncast/lina.png", "@image_3"]);
    const chips = [...el.querySelectorAll<HTMLElement>(".flow-prompt-chip")];
    expect(chips.map((chip) => chip.dataset.tooltip)).toEqual([
      "From the prompt\n/cast/lina.png",
      "Wired into image_2",
    ]);
    expect(problem()).toBeUndefined();
    chips[0].click();
    expect(deps.previewResult).toHaveBeenCalledWith("cast/lina.png");
  });

  it("says what a run would refuse, once every file is in, and takes it back", () => {
    const { section, toggle, problem } = build([PROMPT, wire("load-1", "image", "image_1")]);
    toggle.click();
    const prompt = says("@image_2 walks");
    section.show(new Map([["prompt-1", prompt]]));
    expect(problem()).toBeUndefined();
    section.show(
      new Map([
        ["prompt-1", prompt],
        ["load-1", picture],
      ]),
    );
    expect(problem()).toBe("The prompt names @image_2, but no image is connected to image_2");
    section.show(
      new Map([
        ["prompt-1", says("@image_1 walks")],
        ["load-1", picture],
      ]),
    );
    expect(problem()).toBeUndefined();
  });

  it("keeps what it shows when a run stops before the prompt, and empties when the prompt has none", () => {
    const { section, toggle, text, hint } = build();
    toggle.click();
    section.show(new Map([["prompt-1", says("a kite")]]));
    section.show(new Map());
    expect(text()).toBe("a kite");
    section.show(undefined);
    expect(hint()).toBe("Waiting for a node before this one");
    section.show(new Map([["prompt-1", says("")]]));
    expect(hint()).toBe("The prompt has no text");
  });

  it("goes with the prompt's wire", () => {
    const { deps, el, section, toggle, hint } = build();
    toggle.click();
    section.show(new Map([["prompt-1", says("a kite")]]));
    section.setWired(false);
    expect([el.hidden, section.showing()]).toEqual([true, false]);
    section.setWired(true);
    expect([section.showing(), hint()]).toEqual([true, "Waiting for a node before this one"]);
    expect(deps.opened).toHaveBeenCalledTimes(2);
  });

  it("follows only the wires that bring what is sent", () => {
    const sent = [
      PROMPT,
      wire("a", "image", "start_frame"),
      wire("b", "image", "image_4"),
      wire("c", "video", "video_1"),
    ];
    const { graph, node } = build([...sent, wire("d", "text", "model"), wire("e", "text", "folder")]);
    expect(broughtWires(graph, node)).toEqual(sent);
  });
});
