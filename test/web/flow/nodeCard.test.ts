// @vitest-environment jsdom
import { EditorView } from "@codemirror/view";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FLOW_NODE_REGISTRY } from "../../../src/protocol/flowNodes.ts";
import { fileMedia, inlineMedia } from "../../../src/protocol/mediaValue.ts";
import { MEDIA_FORMAT } from "../../../src/protocol/resolveReferencesNode.ts";
import type { FlowEdgeInstance, FlowGraph, FlowNodeInstance, FlowPort } from "../../../src/protocol/types.ts";
import { ApiError } from "../../../web/core/apiClient.ts";
import { DRAGGED_ENTRY_TYPE, noteDragInFlight } from "../../../web/core/paths.ts";
import { markLeftOut, type NodeCardDeps } from "../../../web/flow/nodeCard.ts";
import { takesTyping } from "../../../web/lib/dom.ts";
import { chipRemoveOf } from "../../../web/lib/fileChip.ts";
import type { CommandContext } from "../../../web/services/commands.ts";
import { spellcheck } from "../../../web/services/settings.ts";
import { MEDIA_MENU } from "../../../web/services/videoMenu.ts";
import { drop } from "../support/drag.ts";
import { node, setup } from "../support/nodeCards.ts";

const contextMenuOn = (el: Element) =>
  el.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 5, clientY: 6 }));

// What the last pin or field menu a card opened offers.
const lastPinMenu = (deps: NodeCardDeps) => vi.mocked(deps.menus.openPinMenu).mock.calls.at(-1)?.[2];

describe("an output a For Each zone gives per item", () => {
  it("is offered no Expose, but an old exposure can still be taken back", () => {
    const { cards, deps, graph } = setup([
      { id: "e1", source: "forEach-1", sourcePort: "item", target: "joinText-1", targetPort: "list" },
    ]);
    const field = node("joinText", { separator: ", " });
    graph.nodes.push(node("forEach"), field);
    const label = cards.build(field).querySelector(".flow-node-outputs .flow-port-label") as HTMLElement;
    contextMenuOn(label);
    expect(lastPinMenu(deps)?.field?.onToggle).toBeUndefined();

    field.exposed = ["text"];
    contextMenuOn(label);
    expect(lastPinMenu(deps)?.field?.onToggle).toEqual(expect.any(Function));
  });
});

describe("For Each End's slots", () => {
  const slots = (el: HTMLElement) => [...el.querySelectorAll<HTMLElement>(".flow-collect-row")];
  // Each slot's row: its two pins, its way, and its output dot's first line.
  const rows = (el: HTMLElement) =>
    slots(el).map((row) => [
      row.querySelector<HTMLElement>(".handle.target")?.dataset.handleid,
      row.querySelector(".flow-collect-picker .picker-choice.current")?.textContent,
      row.querySelector<HTMLElement>(".handle.source")?.dataset.handleid,
      row.querySelector<HTMLElement>(".handle.source")?.dataset.tooltip?.split("\n")[0],
    ]);

  it("holds a slot's pin, name, way and output on one row, the output named on its dot, a list's in the plural", () => {
    const { cards, deps } = setup();
    const flowNode = node("forEachEnd", { forEach: "forEach-1", value1Name: "path" });
    const el = cards.build(flowNode);
    expect(rows(el)).toEqual([["value_1", "List", "list_1", "paths"]]);
    expect(el.querySelectorAll(".flow-node-outputs .flow-port-row")).toHaveLength(0);

    const input = el.querySelector(".flow-variable-name-input") as HTMLInputElement;
    input.value = "text";
    input.dispatchEvent(new Event("input"));
    expect(rows(el)[0]?.[3]).toBe("texts");
    expect(flowNode.config.value1Name).toBe("text");
    expect(deps.persistGraph).toHaveBeenCalledTimes(1);
    input.value = "";
    input.dispatchEvent(new Event("input"));
    expect(rows(el)[0]?.[3]).toBe("list_1");

    const summed = cards.build(node("forEachEnd", { value1Name: "duration", value1Collect: "sum" }));
    expect(rows(summed)).toEqual([["value_1", "Sum", "list_1", "duration"]]);
  });

  it("shows both pins for an output wire, a collection setting or an exposed output alone", () => {
    const { cards } = setup([
      { id: "out", source: "forEachEnd-1", sourcePort: "list_3", target: "joinText-1", targetPort: "list" },
    ]);
    const el = cards.build(node("forEachEnd", { value4Collect: "sum" }, { exposed: ["list_6"] }));
    expect(rows(el)).toEqual([
      ["value_1", "List", "list_1", "list_1"],
      ["value_3", "List", "list_3", "list_3"],
      ["value_4", "Sum", "list_4", "list_4"],
      ["value_6", "List", "list_6", "list_6"],
    ]);
  });

  it("grows a slot with +, and removal clears its wires, setting and output exposure", () => {
    const { cards, graph } = setup();
    const flowNode = node("forEachEnd", { forEach: "forEach-1" });
    const el = cards.build(flowNode);
    const plus = el.querySelector(".flow-add-reference") as HTMLElement;
    expect([plus.textContent, plus.getAttribute("aria-label")]).toEqual(["New value", "Add value"]);
    plus.click();
    expect(rows(el).map(([, , output]) => output)).toEqual(["list_1", "list_2"]);

    flowNode.config.value2Name = "caption";
    flowNode.config.value2Collect = "join";
    flowNode.exposed = ["list_1", "list_2"];
    graph.edges.push(
      { id: "in", source: "p", sourcePort: "text", target: "forEachEnd-1", targetPort: "value_2" },
      { id: "out", source: "forEachEnd-1", sourcePort: "list_2", target: "j", targetPort: "text_1" },
    );
    const second = slots(el)[1] as HTMLElement;
    (second.querySelector(".flow-remove-variable-button") as HTMLElement).click();
    expect(rows(el).map(([, , output]) => output)).toEqual(["list_1"]);
    expect(graph.edges).toEqual([]);
    expect(flowNode.config.valueSlots).toEqual([]);
    expect(flowNode.config.value2Name).toBeUndefined();
    expect(flowNode.config.value2Collect).toBeUndefined();
    expect(flowNode.exposed).toEqual(["list_1"]);
  });

  it("picks how a slot is handed on, dropping the output's wires its new type can't feed", () => {
    const { cards, deps, graph, opened } = setup([
      { id: "list", source: "forEachEnd-1", sourcePort: "list_1", target: "joinText-1", targetPort: "list" },
      { id: "number", source: "forEachEnd-1", sourcePort: "list_1", target: "numberToText-1", targetPort: "number" },
    ]);
    const flowNode = node("forEachEnd", { forEach: "forEach-1" });
    graph.nodes.push(flowNode, node("joinText"), node("numberToText"));
    const el = cards.build(flowNode);
    (el.querySelector(".flow-collect-picker") as HTMLElement).click();
    const items = opened.at(-1)?.items ?? [];
    expect(items.map((item) => [item.label, item.detail])).toEqual([
      ["List", "a list"],
      ["Join", "one text"],
      ["Sum", "a number"],
      ["Last", "one item's text"],
    ]);

    items.find((item) => item.label === "Sum")?.run?.({} as CommandContext, undefined);
    expect(flowNode.config.value1Collect).toBe("sum");
    expect(graph.edges.map((edge) => edge.id)).toEqual(["number"]);
    expect(deps.persistGraph).toHaveBeenCalled();
    expect(deps.remount).toHaveBeenCalledWith("forEachEnd-1");

    items.find((item) => item.label === "Last")?.run?.({} as CommandContext, undefined);
    expect(flowNode.config.value1Collect).toBe("last");
    expect(graph.edges).toEqual([]);

    items.find((item) => item.label === "List")?.run?.({} as CommandContext, undefined);
    expect(flowNode.config).not.toHaveProperty("value1Collect");
  });
});

describe("Join Text's texts", () => {
  // Each input row by its pin's id, the "+" as "+".
  const order = (el: HTMLElement) =>
    [...el.querySelectorAll<HTMLElement>(".flow-node-inputs > *")].map((row) =>
      row.classList.contains("flow-add-variable-row")
        ? "+"
        : row.querySelector<HTMLElement>(":scope > .handle")?.dataset.handleid,
    );
  const textRow = (el: HTMLElement, slot: number) =>
    el.querySelector<HTMLElement>(`.flow-node-inputs > [data-slot="${slot}"]`) as HTMLElement;
  const into = (port: string): FlowEdgeInstance => ({
    id: `e-${port}`,
    source: "text-1",
    sourcePort: "text",
    target: "joinText-1",
    targetPort: port,
  });

  it("shows two unnamed text boxes, and New text adds the next one above the separator", () => {
    const { cards, deps } = setup();
    const flowNode = node("joinText");
    const el = cards.build(flowNode);
    expect(order(el)).toEqual(["list", "text_1", "text_2", "+", "separator"]);
    expect(textRow(el, 1).querySelector(".flow-port-label")).toBeNull();
    const plus = el.querySelector(".flow-add-reference") as HTMLElement;
    expect([plus.textContent, plus.getAttribute("aria-label")]).toEqual(["New text", "Add text"]);

    plus.click();
    expect(order(el)).toEqual(["list", "text_1", "text_2", "text_3", "+", "separator"]);
    expect(flowNode.config.textSlots).toEqual([3]);
    expect(textRow(el, 3).querySelector("input[type=text]")).not.toBeNull();
    expect(deps.persistGraph).toHaveBeenCalled();
  });

  it("gives Remove only past the first two, and removing drops the text's wires, words and exposure", () => {
    const { cards, graph } = setup([into("text_3")]);
    const flowNode = node("joinText", { text_3: "typed", textSlots: [3] }, { exposed: ["text_3", "text"] });
    graph.nodes.push(flowNode);
    const el = cards.build(flowNode);
    expect(textRow(el, 1).querySelector(".flow-remove-variable-button")).toBeNull();
    expect(textRow(el, 2).querySelector(".flow-remove-variable-button")).toBeNull();

    (textRow(el, 3).querySelector(".flow-remove-variable-button") as HTMLElement).click();
    expect(order(el)).toEqual(["list", "text_1", "text_2", "+", "separator"]);
    expect(graph.edges).toEqual([]);
    expect(flowNode.config).not.toHaveProperty("text_3");
    expect(flowNode.config.textSlots).toEqual([]);
    expect(flowNode.exposed).toEqual(["text"]);
  });

  it("tints an exposed text's box, having no name to tint", () => {
    const { cards } = setup();
    const el = cards.build(node("joinText", {}, { exposed: ["text_1"] }));
    expect(textRow(el, 1).querySelector("input")?.classList.contains("exposed")).toBe(true);
  });

  it("shows typed, wired and exposed texts, leaving an empty slot free for New text", () => {
    const { cards } = setup([into("text_5")]);
    const flowNode = node("joinText", { text_3: "", text_4: "typed", text_6: " " }, { exposed: ["text_7"] });
    const el = cards.build(flowNode);
    const texts = ["text_4", "text_5", "text_6", "text_7"];
    expect(order(el)).toEqual(["list", "text_1", "text_2", ...texts, "+", "separator"]);
    expect(textRow(el, 6).querySelector("input")?.value).toBe(" ");
    expect(textRow(el, 7).querySelector("input")?.classList.contains("exposed")).toBe(true);

    (el.querySelector(".flow-add-reference") as HTMLElement).click();
    expect(order(el)).toEqual(["list", "text_1", "text_2", "text_3", ...texts, "+", "separator"]);
    expect(textRow(el, 4).querySelector("input")?.value).toBe("typed");
  });

  it("hides its + with the unused pins, since the text it adds starts empty", () => {
    const { cards } = setup();
    const el = cards.build(node("joinText"));
    expect(el.querySelector(".flow-add-variable-row")?.classList.contains("unused")).toBe(true);
  });
});

describe("a Generate node's reference pins", () => {
  const rows = (el: HTMLElement) =>
    [...el.querySelectorAll(".flow-reference-row:not([hidden])")].map(
      (row) => row.querySelector(".flow-port-label")?.textContent,
    );
  const add = (el: HTMLElement) => el.querySelector<HTMLElement>(".flow-add-reference") as HTMLElement;
  const wire = (targetPort: string): FlowEdgeInstance => ({
    id: `e-${targetPort}`,
    source: "loadImage-1",
    sourcePort: "image",
    target: "generateImage-1",
    targetPort,
  });

  it("starts with none and adds them one at a time, a Remove leaving a gap the next one fills", () => {
    const { cards } = setup();
    const flowNode = node("generateImage", { outputFolderPath: "art" });
    const el = cards.build(flowNode);
    expect(rows(el)).toEqual([]);
    for (let i = 0; i < 3; i++) add(el).click();
    expect(rows(el)).toEqual(["image_1", "image_2", "image_3"]);
    expect(flowNode.config.imageSlots).toEqual([1, 2, 3]);

    el.querySelectorAll<HTMLElement>(".flow-reference-row .flow-remove-variable-button")[1].click();
    expect(rows(el)).toEqual(["image_1", "image_3"]);
    expect(flowNode.config.imageSlots).toEqual([1, 3]);
    add(el).click();
    expect(rows(el)).toEqual(["image_1", "image_2", "image_3"]);
  });

  it("gives Generate Text and Generate Options the same pins, none at first", () => {
    const { cards } = setup();
    for (const type of ["generateText", "generateOptions"]) {
      const el = cards.build({ ...node(type), id: `${type}-x` });
      expect(rows(el)).toEqual([]);
      add(el).click();
      expect(rows(el)).toEqual(["image_1"]);
    }
  });

  it("shows a wired pin the Flow never listed, so a saved graph opens as it was", () => {
    const { cards } = setup([wire("image_4")]);
    expect(rows(cards.build(node("generateImage")))).toEqual(["image_4"]);
  });

  it("keeps image and video references with the same slot number independent", () => {
    const image = { ...wire("image_4"), target: "generateVideo-1" };
    const clip = { ...wire("video_4"), source: "loadVideo-1", sourcePort: "video", target: "generateVideo-1" };
    const { cards, graph, modelFields } = setup([image, clip]);
    modelFields.frameLists.set("", []);
    const el = cards.build(node("generateVideo"));
    expect(rows(el)).toEqual(["image_4", "video_4"]);
    (el.querySelector('[aria-label="Remove video reference"]') as HTMLElement).click();
    expect(rows(el)).toEqual(["image_4"]);
    expect(graph.edges).toEqual([image]);
  });

  it("stops at the number the picked model takes, and at the ceiling while the model comes on a wire", () => {
    const { cards, graph, modelFields } = setup();
    modelFields.references.set("gemini/gemini-2.5-flash-image", 2);
    const el = cards.build(node("generateImage", { model: "gemini/gemini-2.5-flash-image" }));
    const addRow = add(el).closest<HTMLElement>(".flow-add-variable-row");
    add(el).click();
    add(el).click();
    expect(addRow?.hidden).toBe(true);
    graph.edges.push({ ...wire("model"), source: "prompt-1", sourcePort: "text" });
    cards.updateInputWidgetVisibility("generateImage-1", "model");
    expect(addRow?.hidden).toBe(false);
  });

  it("names what its one choice adds, and opens a menu when there are several", () => {
    const { cards, opened } = setup();
    const image = cards.build(node("generateImage"));
    expect(add(image).getAttribute("aria-label")).toBe("Add image reference");
    expect(add(image).textContent).toBe("Reference");
    const video = node("generateVideo", { removedFrames: ["end"] });
    const el = cards.build(video);
    expect(add(el).getAttribute("aria-label")).toBe("Add frame or reference");
    expect(add(el).textContent).toBe("Frame or reference");
    add(el).click();
    expect(opened.at(-1)?.items?.map((item) => item.label)).toEqual([
      "End frame",
      "Image reference",
      "Video reference",
    ]);
  });

  it("adds a Generate Video's clips below its images, as many as the model takes", () => {
    const { cards, opened, modelFields } = setup();
    modelFields.references.set("higgsfield/seedance_2_0", 9);
    modelFields.videoCounts.set("higgsfield/seedance_2_0", 1);
    modelFields.frameLists.set("higgsfield/seedance_2_0", []);
    const flowNode = node("generateVideo", { model: "higgsfield/seedance_2_0" });
    const el = cards.build(flowNode);
    add(el).click();
    expect(opened.at(-1)?.items?.map((item) => item.label)).toEqual(["Image reference", "Video reference"]);
    opened
      .at(-1)
      ?.items?.find((item) => item.label === "Video reference")
      ?.run?.({} as CommandContext, undefined);
    expect(rows(el)).toEqual(["video_1"]);
    expect(flowNode.config.videoSlots).toEqual([1]);
    // The model takes one clip, so the "+" adds images alone, above the clips.
    expect(add(el).getAttribute("aria-label")).toBe("Add image reference");
    add(el).click();
    add(el).click();
    expect(rows(el)).toEqual(["image_1", "image_2", "video_1"]);

    const trash = el.querySelectorAll<HTMLElement>(".flow-reference-row:not([hidden]) .flow-remove-variable-button");
    trash[2].click();
    expect(rows(el)).toEqual(["image_1", "image_2"]);
    expect(flowNode.config.videoSlots).toEqual([]);
  });

  it("follows the model as a pick or an arriving list redraws its field", () => {
    const { cards, modelFields } = setup();
    modelFields.videoCounts.set("", 0);
    const flowNode = node("generateVideo");
    const el = cards.build(flowNode);
    const addRow = add(el).closest<HTMLElement>(".flow-add-variable-row");
    add(el).click();
    expect(addRow?.hidden).toBe(false);
    modelFields.references.set("higgsfield/seedance_2_0", 1);
    modelFields.videoCounts.set("higgsfield/seedance_2_0", 0);
    const field = modelFields.fields.find((entry) => entry.kind === "video");
    field?.onPick("higgsfield/seedance_2_0");
    field?.onRedraw?.();
    expect(addRow?.hidden).toBe(true);
  });
});

describe("a Generate Video node's frame pins", () => {
  const shown = (el: HTMLElement) =>
    ["start_frame", "end_frame"].filter((id) => {
      const handle = el.querySelector(`.handle[data-handleid="${id}"]`);
      return handle && !(handle.closest(".flow-port-row") as HTMLElement).hidden;
    });
  const frameWire = (targetPort: string): FlowEdgeInstance => ({
    id: `e-${targetPort}`,
    source: "loadImage-1",
    sourcePort: "image",
    target: "generateVideo-1",
    targetPort,
  });

  it("shows both for a model nobody describes, and only what a described model takes", () => {
    const { cards, modelFields } = setup();
    expect(shown(cards.build(node("generateVideo")))).toEqual(["start_frame", "end_frame"]);
    modelFields.frameLists.set("higgsfield/kling_o3_image_reference", []);
    const omni = cards.build({ ...node("generateVideo", { model: "higgsfield/kling_o3_image_reference" }), id: "v2" });
    expect(shown(omni)).toEqual([]);
  });

  it('removes a frame with its wire, and the "+" brings it back', () => {
    const { cards, graph, opened, deps } = setup([frameWire("start_frame")]);
    const flowNode = node("generateVideo");
    const el = cards.build(flowNode);
    const startRow = el.querySelector('.handle[data-handleid="start_frame"]')?.closest(".flow-port-row") as HTMLElement;
    (startRow.querySelector('[aria-label="Remove start frame"]') as HTMLElement).click();

    expect(shown(el)).toEqual(["end_frame"]);
    expect(graph.edges).toEqual([]);
    expect(flowNode.config.removedFrames).toEqual(["start"]);
    expect(deps.persistGraph).toHaveBeenCalled();

    (el.querySelector(".flow-add-reference") as HTMLElement).click();
    const choice = opened.at(-1)?.items?.find((item) => item.label === "Start frame");
    choice?.run?.({} as CommandContext, undefined);
    expect(shown(el)).toEqual(["start_frame", "end_frame"]);
    expect(flowNode.config.removedFrames).toBeUndefined();
  });

  it("shows a wired frame whatever the model takes", () => {
    const { cards, modelFields } = setup([frameWire("end_frame")]);
    modelFields.frameLists.set("higgsfield/kling_o3_image_reference", []);
    const el = cards.build(node("generateVideo", { model: "higgsfield/kling_o3_image_reference" }));
    expect(shown(el)).toEqual(["end_frame"]);
  });
});

describe("nodeCard", () => {
  it("builds a card from the registry: title, input rows with widgets, output rows with handles", () => {
    const { cards } = setup();
    const flowNode = node("toggleText", { true: "true", on_true: "yes" });
    const el = cards.build(flowNode);
    expect(el.className).toBe("flow-node nopan");
    expect(el.dataset.nodeId).toBe("toggleText-1");
    expect(el.dataset.nodeType).toBe("toggleText");
    expect(el.style.width).toBe("240px");
    expect(el.querySelector(".flow-node-name")?.textContent).toBe("Toggle");
    const inputRows = [...el.querySelectorAll(".flow-node-inputs .flow-port-row")];
    expect(inputRows.map((row) => row.querySelector(".flow-port-label")?.textContent)).toEqual([
      "true",
      "on_true",
      "on_false",
      "text",
    ]);
    const checkbox = inputRows[0].querySelector<HTMLInputElement>('input[type="checkbox"]');
    expect(checkbox?.checked).toBe(true);
    expect(inputRows[0].querySelector(".handle.target")?.classList.contains("unconnected")).toBe(true);
    expect(el.querySelector(".flow-node-outputs .handle.source")).not.toBeNull();
    expect(el.querySelector(".flow-node-resize-handle")).not.toBeNull();
  });

  it("a widget edit persists into the config, and the collapse dot toggles the card and reports a layout change", () => {
    const { cards, deps } = setup();
    const flowNode = node("toggleText", { true: "true" });
    const el = cards.build(flowNode);
    const checkbox = el.querySelector<HTMLInputElement>('input[type="checkbox"]') as HTMLInputElement;
    checkbox.checked = false;
    checkbox.dispatchEvent(new Event("change"));
    expect(flowNode.config.true).toBe("false");
    expect(deps.persistGraph).toHaveBeenCalledTimes(1);

    (el.querySelector(".flow-node-dot") as HTMLElement).click();
    expect(flowNode.collapsed).toBe(true);
    expect(el.classList.contains("collapsed")).toBe(true);
    expect(el.style.width).toBe("");
    expect(deps.onLayoutChange).toHaveBeenCalledWith("toggleText-1");
  });

  it("a right-click on a title, a handle, or a field label opens the matching menu", () => {
    const edge = { id: "e1", source: "prompt-1", sourcePort: "text", target: "toggleText-1", targetPort: "text" };
    const { cards, deps } = setup([edge]);
    const flowNode = node("toggleText", {});
    const el = cards.build(flowNode);

    contextMenuOn(el.querySelector(".flow-node-title") as Element);
    expect(deps.menus.openNodeMenu).toHaveBeenCalledWith(
      5,
      6,
      "toggleText-1",
      expect.any(Function),
      expect.any(Function),
      expect.any(Function),
    );

    const textRow = [...el.querySelectorAll(".flow-port-row")].find(
      (row) => row.querySelector(".flow-port-label")?.textContent === "text",
    ) as Element;
    contextMenuOn(textRow.querySelector(".handle") as Element);
    expect(deps.menus.openPinMenu).toHaveBeenLastCalledWith(5, 6, { portType: "text", edges: [edge] });

    contextMenuOn(el.querySelector(".flow-port-label") as Element); // the "true" widget row
    expect(deps.menus.openPinMenu).toHaveBeenLastCalledWith(5, 6, {
      portType: "boolean",
      edges: [],
      field: { exposed: false, onToggle: expect.any(Function), actions: [] },
    });
    lastPinMenu(deps)?.field?.onToggle?.();
    expect(flowNode.exposed).toEqual(["true"]);
    expect(el.querySelector(".flow-port-label")?.classList.contains("exposed")).toBe(true);
  });

  it("draws a missing pin for a wire naming a port the node lacks, and drops it with its last wire", () => {
    const into = {
      id: "e1",
      source: "loadImage-1",
      sourcePort: "image",
      target: "generateText-1",
      targetPort: "image1",
    };
    const from = {
      id: "e2",
      source: "generateText-1",
      sourcePort: "reply",
      target: "showText-1",
      targetPort: "text",
    };
    const { cards, deps, graph } = setup([into, from]);
    graph.nodes.push(node("loadImage"), node("showText"));
    const el = cards.build(node("generateText"));

    const input = el.querySelector(".flow-node-inputs .flow-port-row.missing") as HTMLElement;
    expect(input.querySelector(".flow-port-label")?.textContent).toBe("image1 (missing)");
    const pin = input.querySelector(".handle.target") as HTMLElement;
    expect(pin.dataset.handleid).toBe("image1");
    expect(pin.classList.contains("connectable")).toBe(false);
    contextMenuOn(pin);
    expect(deps.menus.openPinMenu).toHaveBeenCalledWith(5, 6, { portType: "image", edges: [into] });

    const output = el.querySelector(".flow-node-outputs .flow-port-row.missing") as HTMLElement;
    expect(output.querySelector(".handle.source")?.getAttribute("data-handleid")).toBe("reply");

    graph.edges = [from];
    cards.updateInputWidgetVisibility("generateText-1", "image1");
    expect(el.querySelector(".flow-node-inputs .flow-port-row.missing")).toBeNull();
    expect(deps.onLayoutChange).toHaveBeenCalledWith("generateText-1");
    expect(el.querySelector(".flow-node-outputs .flow-port-row.missing")).not.toBeNull();
  });

  it("names no type for a missing pin with nothing typed across its wire", () => {
    const wire = { id: "e1", source: "gone-1", sourcePort: "text", target: "generateText-1", targetPort: "image1" };
    const { cards, deps } = setup([wire]);
    contextMenuOn(cards.build(node("generateText")).querySelector(".flow-port-row.missing .handle") as HTMLElement);
    expect(deps.menus.openPinMenu).toHaveBeenCalledWith(5, 6, { portType: null, edges: [wire] });
  });

  it("offers nothing from a locked Flow's missing pin", () => {
    const wire = { id: "e1", source: "gone-1", sourcePort: "text", target: "generateText-1", targetPort: "image1" };
    const { cards, deps } = setup([wire]);
    deps.locked = () => true;
    const row = cards.build(node("generateText")).querySelector(".flow-port-row.missing") as HTMLElement;
    expect(row.dataset.tooltip).toBe('This node has no "image1" pin.');
  });

  it("a node's first Expose in an ordered graph places its App mode card before Run", () => {
    const { cards, deps, graph } = setup();
    const flowNode = node("toggleText", {});
    graph.nodes.push(flowNode);
    graph.runAppModeOrder = 0;
    const el = cards.build(flowNode);
    contextMenuOn(el.querySelector(".flow-port-label") as Element);
    lastPinMenu(deps)?.field?.onToggle?.();
    expect([flowNode.appModeOrder, graph.runAppModeOrder]).toEqual([0, 1]);
  });

  it("a node's first Expose drops a stale tile size; a further Expose keeps the size", () => {
    const { cards, deps, graph } = setup();
    const hidden = node("toggleText", {}, { appModeSize: { columns: 4, rows: 2 } });
    const shown = node(
      "toggleText",
      {},
      { id: "toggleText-2", exposed: ["on_true"], appModeSize: { columns: 4, rows: 2 } },
    );
    graph.nodes.push(hidden, shown);
    graph.runAppModeOrder = 0;
    for (const flowNode of [hidden, shown])
      contextMenuOn(cards.build(flowNode).querySelector(".flow-port-label") as Element);
    for (const [, , menu] of vi.mocked(deps.menus.openPinMenu).mock.calls) menu.field?.onToggle?.();
    expect([hidden.appModeSize, shown.appModeSize]).toEqual([undefined, { columns: 4, rows: 2 }]);
    expect(shown.exposed).toEqual(["on_true", "true"]);
  });

  it("gives a card with a height of its own that height as a floor and marks it sized, neither while collapsed", () => {
    const { cards } = setup();
    const sized = node("loadImage", {}, { size: { width: 300, height: 420 } });
    const el = cards.build(sized);
    expect([el.style.height, el.style.minHeight, el.classList.contains("is-sized")]).toEqual(["", "420px", true]);
    const dot = el.querySelector(".flow-node-dot") as HTMLElement;
    dot.click();
    expect([el.style.minHeight, el.classList.contains("is-sized")]).toEqual(["", false]);
    dot.click();
    expect([el.style.minHeight, el.classList.contains("is-sized")]).toEqual(["420px", true]);
    expect(cards.build({ ...node("loadImage"), id: "loadImage-2" }).classList.contains("is-sized")).toBe(false);
  });

  it("saves the height a resized card shows when the drag goes past its content", () => {
    const { cards, deps } = setup();
    const flowNode = node("currentDocument");
    const el = cards.build(flowNode);
    Object.defineProperty(el, "offsetHeight", { value: 260 });
    const handle = el.querySelector(".flow-node-resize-handle") as HTMLElement;
    handle.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, clientX: 100, clientY: 300 }));
    document.dispatchEvent(new MouseEvent("mousemove", { clientX: 120, clientY: 0 }));
    expect([el.style.height, el.style.minHeight]).toEqual(["", "0px"]);
    document.dispatchEvent(new MouseEvent("mouseup"));
    expect(flowNode.size).toEqual({ width: 160, height: 260 });
    expect(deps.persistGraph).toHaveBeenCalled();
  });

  it("a rename through the title menu edits the label in place; Escape cancels", () => {
    const { cards, deps } = setup();
    const flowNode = node("toggleText", {});
    const el = cards.build(flowNode);
    contextMenuOn(el.querySelector(".flow-node-title") as Element);
    const startRename = (deps.menus.openNodeMenu as ReturnType<typeof vi.fn>).mock.calls[0][3] as () => void;
    startRename();
    const input = el.querySelector<HTMLInputElement>(".flow-node-name-input") as HTMLInputElement;
    input.value = "My toggle";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    expect(flowNode.label).toBe("My toggle");
    expect(el.querySelector(".flow-node-name")?.textContent).toBe("My toggle");
  });

  it("shows a node's description as a caption under the card, and none for a node without one", () => {
    const { cards } = setup();
    const described = cards.build(node("toggleText", {}, { description: "The Expand instruction." }));
    const caption = described.querySelector<HTMLElement>(":scope > .flow-node-description");
    expect(caption?.textContent).toBe("The Expand instruction.");
    expect(caption?.hidden).toBe(false);

    const plain = cards.build(node("prompt"));
    expect(plain.querySelector<HTMLElement>(".flow-node-description")?.hidden).toBe(true);
  });

  // The field saves on blur, which needs the card in the document.
  it("edits the description in the caption's place: Enter saves one line, Escape cancels, empty removes it", () => {
    const { cards, deps } = setup();
    const flowNode = node("toggleText", {});
    const el = cards.build(flowNode);
    document.body.append(el);
    contextMenuOn(el.querySelector(".flow-node-title") as Element);
    const startDescription = (deps.menus.openNodeMenu as ReturnType<typeof vi.fn>).mock.calls[0][5] as () => void;
    const caption = el.querySelector(".flow-node-description") as HTMLElement;
    const edit = (text: string, key: string) => {
      startDescription();
      expect(caption.hidden).toBe(true);
      const field = el.querySelector(".flow-node-description-field textarea") as HTMLTextAreaElement;
      field.value = text;
      field.dispatchEvent(new KeyboardEvent("keydown", { key }));
    };

    edit("  Adds   a detail,\nin the same voice. ", "Enter");
    expect(flowNode.description).toBe("Adds a detail, in the same voice.");
    expect(caption.textContent).toBe("Adds a detail, in the same voice.");
    expect(caption.hidden).toBe(false);
    expect(el.querySelector(".flow-node-description-field")).toBeNull();

    edit("Something else", "Escape");
    expect(flowNode.description).toBe("Adds a detail, in the same voice.");
    expect(deps.persistGraph).toHaveBeenCalledTimes(1);

    edit("   ", "Enter");
    expect(flowNode.description).toBeUndefined();
    expect(caption.hidden).toBe(true);
    expect(deps.persistGraph).toHaveBeenCalledTimes(2);
    el.remove();
  });

  it("shows its type's description over its title, led by the type's name once renamed", () => {
    const { cards, deps } = setup();
    const { label, description } = FLOW_NODE_REGISTRY.loadRow;
    const el = cards.build(node("loadRow"));
    const title = el.querySelector(".flow-node-title") as HTMLElement;
    expect(title.dataset.tooltip).toBe(description);
    expect(title.querySelector<HTMLElement>(".flow-node-collapse")?.dataset.tooltip).toBe("Collapse");

    contextMenuOn(title);
    const startRename = (deps.menus.openNodeMenu as ReturnType<typeof vi.fn>).mock.calls[0][3] as () => void;
    startRename();
    const input = el.querySelector<HTMLInputElement>(".flow-node-name-input") as HTMLInputElement;
    input.value = "Story starter";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    expect(title.dataset.tooltip).toBe(`${label}\n${description}`);

    const renamed = cards.build(node("loadRow", {}, { label: "Story starter" }));
    expect(renamed.querySelector<HTMLElement>(".flow-node-title")?.dataset.tooltip).toBe(`${label}\n${description}`);
  });

  const portDescription = (type: string, id: string) =>
    [...FLOW_NODE_REGISTRY[type].inputs, ...FLOW_NODE_REGISTRY[type].outputs].find((port) => port.id === id)
      ?.description;
  const rowNamed = (el: HTMLElement, name: string) =>
    [...el.querySelectorAll<HTMLElement>(".flow-port-row")].find(
      (row) => row.querySelector(".flow-port-label")?.textContent === name,
    ) as HTMLElement;

  // No built-in model pin or Get Field slot has a description, so a test of
  // where one would show gives the pin one for the test's length.
  function withDescription(port: FlowPort | undefined, run: (description: string) => void): void {
    if (!port) throw new Error("No such port");
    const description = "A description for this test.";
    port.description = description;
    try {
      run(description);
    } finally {
      delete port.description;
    }
  }

  // The dot is left for a value its node holds itself.
  it("describes a pin over its name and its field, never its dot or its row", () => {
    const { cards } = setup();
    const row = rowNamed(cards.build(node("resolvePath")), "base");
    const description = portDescription("resolvePath", "base");
    expect(description).toBeTruthy();
    expect(row.dataset.tooltip).toBeUndefined();
    expect(row.querySelector<HTMLElement>(".handle")?.dataset.tooltip).toBeUndefined();
    for (const part of [".flow-port-label", "input"]) {
      expect(row.querySelector<HTMLElement>(part)?.dataset.tooltip, part).toBe(description);
    }
  });

  it("leaves a path pin's drop target and a model field their own tooltips", () => {
    const { cards } = setup();
    const pathRow = cards.build(node("loadImage")).querySelector(".flow-path-row") as HTMLElement;
    const pathDescription = portDescription("loadImage", "path");
    expect(pathDescription).toBeTruthy();
    expect(pathRow.querySelector<HTMLElement>(".handle")?.dataset.tooltip).toBe(pathDescription);
    expect(pathRow.dataset.tooltip).toBeUndefined();
    expect(pathRow.querySelector<HTMLElement>(".flow-dropzone")?.dataset.tooltip).toBeUndefined();

    withDescription(
      FLOW_NODE_REGISTRY.generateText.inputs.find((port) => port.id === "model"),
      (description) => {
        const modelRow = rowNamed(cards.build(node("generateText")), "model");
        expect(modelRow.querySelector<HTMLElement>(".flow-port-label")?.dataset.tooltip).toBe(description);
        expect((modelRow.lastElementChild as HTMLElement).dataset.tooltip).toBeUndefined();
      },
    );
  });

  // Beside its file, a path pin or a loader's `path` output goes unnamed, so
  // the pin's tooltip names it; the name, shown once wired, keeps the
  // description alone, as a writer's named `path` output does.
  it("names a pin beside its file in the pin's tooltip", () => {
    const { cards } = setup();
    const image = cards.build(node("loadImage"));
    const description = (list: FlowPort[]) => list.find((port) => port.id === "path")?.description;
    const { inputs, outputs } = FLOW_NODE_REGISTRY.loadImage;
    const pin = (el: HTMLElement, kind: string) =>
      el.querySelector<HTMLElement>(`.handle.${kind}[data-handleid="path"]`)?.dataset.tooltip;
    // Its description says it is a path already, so it stands alone.
    expect(pin(image, "target")).toBe("The image's path in the space or library.");
    expect(pin(image, "source")).toBe(`path\n${description(outputs)}`);
    expect(rowNamed(image, "path").querySelector<HTMLElement>(".flow-port-label")?.dataset.tooltip).toBe(
      description(inputs),
    );

    const note = cards.build(node("loadNote"));
    expect(pin(note, "target")).toBe("path");
    expect(pin(note, "source")).toBe("path");

    const write = cards.build(node("writeNote"));
    expect(pin(write, "target")).toBe("path");
    expect(pin(write, "source")).toBeUndefined();
  });

  it("describes a slot's pin over the pin and the field beside it", () => {
    const { cards } = setup();
    const variable = cards.build(node("templateVariables")).querySelector(".flow-port-row.has-label") as HTMLElement;
    const description = portDescription("templateVariables", "var_1");
    expect(description).toBeTruthy();
    expect(variable.querySelector<HTMLElement>(".handle")?.dataset.tooltip).toBeUndefined();
    expect(variable.querySelector<HTMLElement>(".flow-variable-name-input")?.dataset.tooltip).toBe(description);

    withDescription(FLOW_NODE_REGISTRY.getField.outputs[0], (slotDescription) => {
      const field = cards.build(node("getField")).querySelector(".flow-node-outputs .flow-port-row") as HTMLElement;
      expect(field.querySelector<HTMLElement>(".handle")?.dataset.tooltip).toBeUndefined();
      expect((field.firstElementChild as HTMLElement).dataset.tooltip).toBe(slotDescription);
    });
  });

  // A node that holds its own value shows it on the dot that hands it on.
  it("shows a Prompt's text on its dot, on one line and cut to 50 characters", () => {
    const { cards } = setup();
    const dot = (el: HTMLElement) =>
      el.querySelector<HTMLElement>('.handle.source[data-handleid="text"]')?.dataset.tooltip;
    expect(dot(cards.build(node("prompt", { text: "Steam rises" })))).toBe("Steam rises");
    const long = "A red cup on a wooden table,\nsteam rising past a window at dawn, rain outside";
    expect(dot(cards.build({ ...node("prompt", { text: long }), id: "prompt-2" }))).toBe(
      "A red cup on a wooden table, steam rising past a …",
    );
  });

  it("shows an Int's number and a Choice's pick, the first option while none is picked", () => {
    const { cards } = setup();
    const dot = (el: HTMLElement, port: string) =>
      el.querySelector<HTMLElement>(`.handle.source[data-handleid="${port}"]`)?.dataset.tooltip;
    expect(dot(cards.build(node("int", { value: "42" })), "int")).toBe("42");
    expect(dot(cards.build({ ...node("int"), id: "int-2" }), "int")).toBe("0");
    expect(dot(cards.build(node("choice", { options: "Dawn\nDusk" })), "text")).toBe("Dawn");
    expect(dot(cards.build({ ...node("choice", { options: "Dawn\nDusk", text: "Dusk" }), id: "c-2" }), "text")).toBe(
      "Dusk",
    );
  });

  it("leaves the dots of a node that holds no value of its own without a tooltip", () => {
    const { cards } = setup();
    const el = cards.build(node("joinText"));
    expect(el.querySelector<HTMLElement>('.handle.source[data-handleid="text"]')?.dataset.tooltip).toBeUndefined();
  });

  // A new node's prefix is written as the node is made; an older node with
  // none shows the blank a run reads, never the new node's value.
  it("shows an older Generate node's missing prefix as the blank a run reads", () => {
    const { cards } = setup();
    const el = cards.build(node("generateVideo", { outputFolderPath: "clips" }));
    const input = rowNamed(el, "prefix").querySelector("input") as HTMLInputElement;
    expect(input.value).toBe("");
    expect(input.placeholder).toBe("");
  });

  it("keeps a collapsed card's caption at the width the card has open", () => {
    const { cards } = setup();
    const size = { width: 300, height: 200 };
    const el = cards.build(node("toggleText", {}, { description: "A note.", collapsed: true, size }));
    expect(el.style.getPropertyValue("--flow-node-open-width")).toBe("300px");

    (el.querySelector(".flow-node-collapse") as HTMLElement).click();
    expect(el.style.getPropertyValue("--flow-node-open-width")).toBe("");
  });

  it("connected ports hide their fallback control and un-fade their pins", () => {
    const { cards, graph } = setup();
    const flowNode = node("toggleText", {});
    const el = cards.build(flowNode);
    const trueRow = el.querySelector(".flow-port-row") as HTMLElement;
    const control = trueRow.querySelector("input") as HTMLInputElement;
    graph.edges.push({ id: "e", source: "x", sourcePort: "out", target: "toggleText-1", targetPort: "true" });
    cards.updateInputWidgetVisibility("toggleText-1", "true");
    expect(control.hidden).toBe(true);
    expect(trueRow.querySelector(".handle")?.classList.contains("unconnected")).toBe(false);

    // The affix select on "text" shows only once that port is wired.
    cards.updateSourceDependents("toggleText-1");
    const affix = [...el.querySelectorAll("select")].pop() as HTMLSelectElement;
    expect(affix.hidden).toBe(true);
    graph.edges.push({ id: "e2", source: "x", sourcePort: "out", target: "toggleText-1", targetPort: "text" });
    cards.updateSourceDependents("toggleText-1");
    expect(affix.hidden).toBe(false);
  });

  // Its text is required, so where it goes is worth setting before a wire.
  it("shows Add to Note's Prepend/Append menu in its text row unwired, opening on Append, beside the note's drop target", () => {
    const { cards, deps } = setup();
    const flowNode = node("addToNote", { notePath: "logs/run.md" });
    const el = cards.build(flowNode);
    const textRow = [...el.querySelectorAll(".flow-node-inputs .flow-port-row")].find(
      (row) => row.querySelector(".flow-port-label")?.textContent === "text",
    );
    const menu = textRow?.querySelector("select") as HTMLSelectElement;
    cards.updateSourceDependents("addToNote-1");
    expect(menu.hidden).toBe(false);
    expect([...menu.options].map((option) => option.textContent)).toEqual(["Prepend", "Append"]);
    expect(menu.value).toBe("append");

    menu.value = "prepend";
    menu.dispatchEvent(new Event("change"));
    expect(flowNode.config.affixMode).toBe("prepend");
    expect(deps.persistGraph).toHaveBeenCalled();
    expect(el.querySelector(".flow-node-config")?.textContent).toContain("run.md");
  });

  it("syncs a card built with its edges in place: fallback hidden, affix shown, output pin un-faded", () => {
    const { cards } = setup([
      { id: "e1", source: "x", sourcePort: "out", target: "toggleText-1", targetPort: "true" },
      { id: "e2", source: "x", sourcePort: "out", target: "toggleText-1", targetPort: "text" },
      { id: "e3", source: "toggleText-1", sourcePort: "text", target: "y", targetPort: "in" },
    ]);
    const flowNode = node("toggleText", {});
    const el = cards.build(flowNode);
    const control = el.querySelector(".flow-port-row input") as HTMLInputElement;
    expect(control.hidden).toBe(false);

    cards.syncWiring(flowNode);
    expect(control.hidden).toBe(true);
    expect(([...el.querySelectorAll("select")].pop() as HTMLSelectElement).hidden).toBe(false);
    expect(el.querySelector(".flow-node-outputs .handle.source")?.classList.contains("unconnected")).toBe(false);
  });

  // The field takes its width from data-text, so the closing braces follow
  // the name as it is typed, and the placeholder while it has none.
  it("writes a template variable's name as its {{name}} placeholder, the field sized to the name", () => {
    const { cards, deps } = setup();
    const flowNode = node("templateVariables", { var1Name: "character" });
    const name = cards.build(flowNode).querySelector(".flow-port-row.has-label .flow-variable-name") as HTMLElement;
    expect(name.tagName).toBe("LABEL");
    expect([...name.children].map((part) => part.className)).toEqual([
      "flow-variable-name-brace",
      "flow-variable-name-field",
      "flow-variable-name-brace",
    ]);
    expect(name.textContent).toBe("{{}}");
    const field = name.querySelector(".flow-variable-name-field") as HTMLElement;
    const input = field.querySelector("input") as HTMLInputElement;
    expect([input.value, field.dataset.text]).toEqual(["character", "character"]);

    input.value = "the place!";
    input.dispatchEvent(new Event("input"));
    expect([input.value, field.dataset.text, flowNode.config.var1Name]).toEqual(["theplace", "theplace", "theplace"]);
    input.value = "";
    input.dispatchEvent(new Event("input"));
    expect(field.dataset.text).toBe("name");
    expect(deps.persistGraph).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["templateVariables", { var3Name: "character" }, "var", "variable"],
    ["getField", { field3Key: "voice" }, "field", "field"],
  ] as const)("%s shows a named third slot and inserts the second one before it", (type, config, prefix, noun) => {
    const { cards } = setup();
    const el = cards.build(node(type, config));
    const ids = () =>
      [...el.querySelectorAll<HTMLElement>(`.handle[data-handleid^="${prefix}_"]`)].map((pin) => pin.dataset.handleid);
    expect(ids()).toEqual([`${prefix}_1`, `${prefix}_3`]);
    const plus = el.querySelector(".flow-add-reference") as HTMLElement;
    expect([plus.textContent, plus.getAttribute("aria-label")]).toEqual([`New ${noun}`, `Add ${noun}`]);
    plus.click();
    expect(ids()).toEqual([`${prefix}_1`, `${prefix}_2`, `${prefix}_3`]);
  });

  it("template variable rows grow with + and remove with their trash button, dropping the slot's edges", () => {
    const { cards, deps, graph } = setup();
    const flowNode = node("templateVariables", {});
    const el = cards.build(flowNode);
    const rows = () => [...el.querySelectorAll(".flow-port-row.has-label")];
    expect(rows()).toHaveLength(1);
    (el.querySelector(".flow-add-reference") as HTMLElement).click();
    expect(rows()).toHaveLength(2);
    expect(flowNode.config.varSlots).toEqual([2]);
    expect(deps.onLayoutChange).toHaveBeenCalledWith("templateVariables-1");

    graph.edges.push({
      id: "e",
      source: "p",
      sourcePort: "text",
      target: "templateVariables-1",
      targetPort: "var_2",
    });
    (rows()[1].querySelector(".flow-remove-variable-button") as HTMLElement).click();
    expect(rows()).toHaveLength(1);
    expect(graph.edges).toEqual([]);
    expect(flowNode.config.varSlots).toEqual([]);
  });

  it("get field slots are output rows that grow with +, fill from the wired table, and drop their edges on removal", async () => {
    const { cards, deps, graph } = setup();
    const flowNode = node("getField", { field1Key: "voice" });
    const el = cards.build(flowNode);
    const rows = () => [...el.querySelectorAll(".flow-node-outputs .flow-port-row.output")];
    const handleIds = () => rows().map((row) => (row.querySelector(".handle.source") as HTMLElement).dataset.handleid);
    expect(handleIds()).toEqual(["field_1"]);

    (el.querySelector(".flow-add-reference") as HTMLElement).click();
    expect(handleIds()).toEqual(["field_1", "field_2"]);
    expect(flowNode.config.fieldSlots).toEqual([2]);

    // An edge into the node re-reads the field list from the wired table.
    graph.nodes.push(node("loadRow", { tablePath: "sites.table.html" }), flowNode);
    graph.edges.push({
      id: "in",
      source: "loadRow-1",
      sourcePort: "row",
      target: "getField-1",
      targetPort: "object",
    });
    vi.mocked(deps.read).mockResolvedValue({
      kind: "table",
      columns: [
        { id: "name", label: "Name", type: "text" },
        { id: "voice", label: "Voice", type: "text" },
      ],
      rows: [],
    });
    cards.updateSourceDependents("getField-1");
    await new Promise((resolve) => setTimeout(resolve, 0));
    const select = rows()[0].querySelector("select") as HTMLSelectElement;
    expect([...select.options].map((o) => o.value)).toEqual(["name", "voice"]);
    expect(select.value).toBe("voice");

    graph.edges.push({ id: "out", source: "getField-1", sourcePort: "field_2", target: "j", targetPort: "text_1" });
    flowNode.config.field2Key = "name";
    (rows()[1].querySelector(".flow-remove-variable-button") as HTMLElement).click();
    expect(handleIds()).toEqual(["field_1"]);
    expect(graph.edges.map((e) => e.id)).toEqual(["in"]);
    expect(flowNode.config.field2Key).toBeUndefined();
    expect(flowNode.config.fieldSlots).toEqual([]);
  });

  it("a prompt card edits its text through the textbox; a showText card shows a run's text and errors", () => {
    const { cards, deps } = setup();
    const prompt = node("prompt", { text: "hello" });
    const promptEl = cards.build(prompt);
    const cm = promptEl.querySelector(".cm-content") as HTMLElement;
    expect(cm.textContent).toBe("hello");

    const show = node("showText", {});
    const showEl = cards.build(show);
    const textarea = showEl.querySelector("textarea") as HTMLTextAreaElement;
    cards.showRunResult({
      outputs: new Map([["showText-1", { text: { type: "text", value: "out" } }]]),
      errors: new Map([["showText-1", "bad"]]),
    });
    expect(textarea.value).toBe("out");
    const error = showEl.querySelector(".flow-node-error") as HTMLElement;
    expect(error.textContent).toBe("bad");
    expect(error.hidden).toBe(false);

    cards.clearRunState();
    expect(textarea.value).toBe("");
    expect(error.hidden).toBe(true);

    cards.forget("showText-1");
    cards.showRunResult({
      outputs: new Map([["showText-1", { text: { type: "text", value: "again" } }]]),
      errors: new Map(),
    });
    expect(textarea.value).toBe("");
    expect(deps.persistGraph).not.toHaveBeenCalled();
  });

  it("a Button's editor follows its outputs, with Required beside its selection pin", () => {
    const { cards, deps } = setup();
    const flowNode = node("button", { requireSelection: "true" }, { label: "Edit selection", buttonLabel: "Tighten" });
    const el = cards.build(flowNode);
    const pins = [...el.querySelectorAll<HTMLElement>(".flow-node-outputs .handle.source")];
    expect(pins.map((pin) => pin.dataset.handleid)).toEqual(["selection", "raw", "selected_rows", "path"]);
    expect(el.querySelector(".flow-node-name")?.textContent).toBe("Edit selection");
    const editor = el.querySelector(".flow-node-body + .flow-node-content .flow-button-editor");
    expect(editor?.querySelector("input")?.value).toBe("Tighten");
    expect(editor?.nextElementSibling).toBeNull();
    expect(el.querySelector("textarea")).toBeNull();

    const row = pins[0]?.closest(".flow-port-row") as HTMLElement;
    const field = row.querySelector(':scope > [data-config-key="requireSelection"]') as HTMLElement;
    expect([...row.children].map((child) => child.className.split(" ")[0])).toEqual([
      "flow-config-field",
      "flow-port-label",
      "handle",
    ]);
    const box = field.querySelector("input") as HTMLInputElement;
    expect(box.nextElementSibling?.textContent).toBe("Required");
    expect(box.checked).toBe(true);
    box.checked = false;
    box.dispatchEvent(new Event("change"));
    expect(flowNode.config.requireSelection).toBe("false");
    expect(deps.persistGraph).toHaveBeenCalled();
  });

  it("draws Current Document's Required beside its selection pin, leaving it no settings box", () => {
    const { cards } = setup();
    const el = cards.build(node("currentDocument"));
    const row = el.querySelector('.handle.source[data-handleid="selection"]')?.closest(".flow-port-row");
    expect(row?.querySelector('[data-config-key="requireSelection"]')?.textContent).toBe("Required");
    expect(el.querySelector(".flow-node-config")).toBeNull();
    expect(el.querySelector(".flow-button-editor")).toBeNull();
  });

  it("edits the toolkit label independently of Rename, keeping the title's own icon", () => {
    const { cards, deps } = setup();
    const button = node("button", {}, { label: "Expand", buttonIcon: "languages" });
    const card = document.body.appendChild(cards.build(button));
    const label = card.querySelector(".flow-button-label") as HTMLInputElement;
    const title = card.querySelector(".flow-node-title") as HTMLElement;
    expect(title.querySelector(".flow-node-dot")?.closest("[data-node-type]")).toBe(card);
    expect(card.style.getPropertyValue("--node-glyph")).toBe("");
    const edit = (value: string, key: string) => {
      label.focus();
      label.value = value;
      label.dispatchEvent(new KeyboardEvent("keydown", { key }));
    };
    expect(label.value).toBe("Button");
    edit("Cancel", "Escape");
    expect(label.value).toBe("Button");
    edit("", "Enter");
    expect(button.buttonLabel).toBeUndefined();
    expect(deps.persistGraph).not.toHaveBeenCalled();
    edit(" Translate ", "Enter");
    expect(button.buttonLabel).toBe("Translate");
    expect(button.label).toBe("Expand");
    expect(title.querySelector(".flow-node-name")?.textContent).toBe("Expand");
    expect(label.value).toBe("Translate");
    expect(deps.persistGraph).toHaveBeenCalledTimes(1);
    contextMenuOn(title);
    vi.mocked(deps.menus.openNodeMenu).mock.calls[0][3]();
    const rename = title.querySelector("input") as HTMLInputElement;
    rename.value = "Translate all";
    rename.blur();
    expect(button.label).toBe("Translate all");
    expect(title.querySelector(".flow-node-name")?.textContent).toBe("Translate all");
    expect(button.buttonLabel).toBe("Translate");
    expect(label.value).toBe("Translate");
    edit("", "Enter");
    expect(button.buttonLabel).toBeUndefined();
    expect(button.label).toBe("Translate all");
    expect(label.value).toBe("Button");
    expect(deps.persistGraph).toHaveBeenCalledTimes(3);
    expect(button.buttonIcon).toBe("languages");
    expect(deps.generate).not.toHaveBeenCalled();
    card.remove();
  });

  it("updates a Button's automatic icon when a downstream wire changes", () => {
    const { cards, graph } = setup([
      { id: "one", source: "button-1", sourcePort: "raw", target: "joinText-1", targetPort: "text_1" },
    ]);
    const button = node("button");
    graph.nodes.push(button, node("joinText"), node("replaceSelection"));
    const card = cards.build(button);
    const preview = card.querySelector(".flow-button-editor") as HTMLElement;
    cards.syncButtonIcons();
    expect(preview.dataset.nodeType).toBe("button");
    graph.edges = [
      ...graph.edges,
      { id: "two", source: "joinText-1", sourcePort: "text", target: "replaceSelection-1", targetPort: "text" },
    ];
    cards.syncButtonIcons();
    expect(preview.dataset.nodeType).toBe("replaceSelection");
    expect(card.dataset.nodeType).toBe("button");
    expect(button.buttonIcon).toBeUndefined();
  });

  it("leaves the Button editor read-only in a locked Flow", () => {
    const { cards, deps } = setup();
    deps.locked = () => true;
    const editor = cards.build(node("button")).querySelector(".flow-button-editor");
    expect(editor?.querySelector("button")?.disabled).toBe(true);
    expect(editor?.querySelector("input")?.readOnly).toBe(true);
    expect(deps.persistGraph).not.toHaveBeenCalled();
  });

  // The card's read and a run's fail on a gone file with one message, so the
  // card shows it before any run, in the line the run then fills again.
  it("shows a loader's missing file in its error line before a run, as the run does", async () => {
    const { cards, deps } = setup();
    const gone = 'No file at "notes/gone.md"';
    vi.mocked(deps.read).mockRejectedValue(new ApiError(gone, 404));
    const el = cards.build(node("loadNote", { notePath: "notes/gone.md" }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    const line = el.querySelector(".flow-node-error") as HTMLElement;
    expect([line.hidden, line.textContent]).toEqual([false, gone]);
    expect(el.querySelector(".flow-space-drop")?.classList.contains("missing")).toBe(true);
    // And counted with the Flow's problems, where it can't be missed.
    expect(deps.fileMissing).toHaveBeenCalledWith("loadNote-1", gone);

    cards.clearRunState();
    expect(line.hidden).toBe(true);
    cards.showRunResult({ outputs: new Map(), errors: new Map([["loadNote-1", gone]]) });
    expect([...el.querySelectorAll(".flow-node-error")]).toEqual([line]);
    expect([line.hidden, line.textContent]).toEqual([false, gone]);
  });

  it("links a run's failure to the setting that fixes it, under its message", () => {
    const { cards } = setup();
    const el = cards.build(node("generateText"));
    const need = { kind: "defaultModel", output: "text" } as const;
    const errors = new Map([["generateText-1", "No model selected."]]);
    cards.showRunResult({ outputs: new Map(), errors, needs: new Map([["generateText-1", need]]) });
    const line = el.querySelector(".flow-node-error") as HTMLElement;
    expect(line.querySelector(".inline-error-message")?.textContent).toBe("No model selected.");
    expect(line.querySelector(".setting-link")?.textContent).toBe("Go to AI Models settings");

    cards.showRunResult({ outputs: new Map(), errors: new Map([["generateText-1", "rate limited"]]) });
    expect([line.textContent, line.querySelector(".setting-link")]).toEqual(["rate limited", null]);
  });
});

// What an editor's refresh asks of the cards (liveRefresh.ts).
describe("a refresh's cards", () => {
  it("are the ones showing a value, not a preview that waits for a run", () => {
    const { cards } = setup();
    const types = ["showText", "showObject", "chart", "loadCanvas", "resolveReferences", "generateImage", "text"];
    for (const type of types) cards.build(node(type));
    expect(types.filter((type) => cards.refreshes(`${type}-1`))).toEqual([
      "showText",
      "showObject",
      "chart",
      "loadCanvas",
    ]);
    cards.forget("loadCanvas-1");
    expect(cards.refreshes("loadCanvas-1")).toBe(false);
  });

  it("say why a value is missing in muted words, and keep the note when only the value goes", () => {
    const { cards } = setup();
    const el = cards.build(node("showText"));
    const note = () => el.querySelector(".flow-node-skipped")?.textContent;
    const box = el.querySelector("textarea") as HTMLTextAreaElement;
    const text = { type: "text", value: "hello" } as const;
    cards.showRunResult({ outputs: new Map([["showText-1", { text }]]), errors: new Map() });
    cards.showNote("showText-1", "Needs permission. Run asks for it.");
    cards.emptyResults(["showText-1"]);
    expect([box.value, note()]).toEqual(["", "Needs permission. Run asks for it."]);

    cards.showNote("showText-1", undefined);
    expect(note()).toBeUndefined();
  });

  it("leave a loader's missing file in red", async () => {
    const { cards, deps } = setup();
    const gone = 'No file at "notes/gone.md"';
    vi.mocked(deps.read).mockRejectedValue(new ApiError(gone, 404));
    const el = cards.build(node("loadNote", { notePath: "notes/gone.md" }));
    const inRed = () => el.querySelector(".flow-node-error")?.textContent;
    await vi.waitFor(() => expect(inRed()).toBe(gone));
    cards.showNote("loadNote-1", gone);
    expect(inRed()).toBe(gone);
  });
});

describe("a Choice node's card", () => {
  it("picks among its options, and editing the list drops a pick it no longer holds", () => {
    const { cards, deps } = setup();
    const flowNode = node("choice", { options: "Wide\nClose-up", text: "Close-up" });
    const el = cards.build(flowNode);
    const select = el.querySelector(".flow-node-config select") as HTMLSelectElement;
    expect([...select.options].map((option) => option.value)).toEqual(["Wide", "Close-up"]);
    expect(select.value).toBe("Close-up");

    select.value = "Wide";
    select.dispatchEvent(new Event("change"));
    expect(flowNode.config.text).toBe("Wide");

    const textarea = el.querySelector(".flow-node-config textarea") as HTMLTextAreaElement;
    textarea.value = "Medium\nClose-up";
    textarea.dispatchEvent(new Event("input"));
    expect(flowNode.config).toEqual({ options: "Medium\nClose-up" });
    expect(select.value).toBe("Medium");
    expect(deps.persistGraph).toHaveBeenCalledTimes(2);
  });

  it("exposes its pick from the dropdown, tinting the output pin's label", () => {
    const { cards, deps } = setup();
    const flowNode = node("choice", { options: "Wide" });
    const el = cards.build(flowNode);
    contextMenuOn(el.querySelector(".flow-node-config .flow-config-field") as HTMLElement);
    lastPinMenu(deps)?.field?.onToggle?.();
    expect(flowNode.exposed).toEqual(["text"]);
    const pinLabel = el.querySelector(".flow-node-outputs .flow-port-label") as HTMLElement;
    expect(pinLabel.classList.contains("exposed")).toBe(true);
  });
});

describe("Match Rows inputs", () => {
  it("offers column names from the wired Table without picking one, and keeps the id when unplugged", async () => {
    const { cards, graph, deps } = setup();
    const load = node("loadTableRows", { tablePath: "memory.table.html" });
    const match = node("matchRows");
    const field = node("getField");
    graph.nodes.push(load, match, field);
    graph.edges.push({ id: "top", source: match.id, sourcePort: "top_row", target: field.id, targetPort: "object" });
    vi.mocked(deps.read).mockResolvedValue({
      kind: "table",
      columns: [{ id: "en", label: "Source", type: "text" }],
      rows: [],
    });
    const card = cards.build(match);
    const downstream = cards.build(field).querySelector(".flow-field-key select") as HTMLSelectElement;
    const input = card.querySelector(".flow-field-key input") as HTMLInputElement;
    const select = card.querySelector(".flow-field-key select") as HTMLSelectElement;
    expect(input.hidden).toBe(false);
    graph.edges.push({ id: "e", source: load.id, sourcePort: "rows", target: match.id, targetPort: "rows" });
    cards.updateSourceDependents(match.id);
    await vi.waitFor(() => expect(select.hidden).toBe(false));
    expect([...select.options].map((option) => option.textContent)).toEqual(["Choose", "Source (en)"]);
    expect([...downstream.options].map((option) => option.value)).toEqual(["", "en", "match_score"]);
    expect(select.value).toBe("");
    expect(deps.ensureCapability).not.toHaveBeenCalled();
    expect(deps.persistGraph).not.toHaveBeenCalled();
    select.value = "en";
    select.dispatchEvent(new Event("change"));
    expect(match.config.column).toBe("en");
    expect(select.dataset.tooltip).toBe("en");
    expect(deps.persistGraph).toHaveBeenCalledOnce();

    graph.edges.pop();
    cards.updateSourceDependents(match.id);
    await vi.waitFor(() => expect(input.hidden).toBe(false));
    expect(downstream.hidden).toBe(true);
    expect(input.value).toBe("en");
    input.value = "other";
    input.dispatchEvent(new Event("input"));
    expect(match.config.column).toBe("other");
  });

  it("bounds the score and limit, hiding each fallback only while its own pin is wired", () => {
    const { cards, graph } = setup();
    const match = node("matchRows", { column: "source", text: "Hi" });
    graph.nodes.push(match);
    const card = cards.build(match);
    const controls = [...card.querySelectorAll<HTMLElement>(".flow-node-inputs .has-widget > .flow-port-label + *")];
    const [score, limit] = card.querySelectorAll<HTMLInputElement>(".flow-int-stepper input");
    expect([score.value, score.getAttribute("aria-valuetext"), limit.value]).toEqual(["70", "70%", "3"]);
    score.value = "101";
    score.dispatchEvent(new Event("change"));
    limit.value = "0";
    limit.dispatchEvent(new Event("change"));
    expect([score.value, limit.value]).toEqual(["100", "1"]);
    score.value = "0";
    score.dispatchEvent(new Event("change"));
    expect(score.getAttribute("aria-valuetext")).toBe("0%");
    expect(match.config).toEqual({ column: "source", text: "Hi", min_score: "0", limit: "1" });

    for (const port of ["text", "column", "min_score", "limit"]) {
      graph.edges.push({ id: port, source: "source", sourcePort: port, target: match.id, targetPort: port });
    }
    cards.syncWiring(match);
    expect(controls.map((control) => control.hidden)).toEqual([true, true, true, true]);
    graph.edges = [];
    cards.syncWiring(match);
    expect(controls.map((control) => control.hidden)).toEqual([false, false, false, false]);
    expect([...card.querySelectorAll<HTMLInputElement>(".flow-node-inputs input")].map((input) => input.value)).toEqual(
      ["Hi", "source", "0", "1"],
    );
  });
});

describe("Select Item's card", () => {
  const TEMPLATE = "{{match_score}}% {{source}} {{index}} {{$date}}";
  const wire = (from: string, sourcePort: string, to: string, targetPort: string): FlowEdgeInstance => ({
    id: `${from}-${to}-${targetPort}`,
    source: from,
    sourcePort,
    target: to,
    targetPort,
  });
  const comparing = wire("text-1", "text", "selectItem-1", "compare_to");
  const wiredTemplate = wire("text-1", "text", "selectItem-1", "template");

  // Its list the rows a Match Rows finds in a Table.
  function matched(config: Record<string, unknown>, edges: FlowEdgeInstance[] = []) {
    const fixture = setup();
    const pick = node("selectItem", config);
    fixture.graph.nodes.push(
      node("loadTableRows", { tablePath: "memory.table.html" }),
      node("matchRows"),
      node("text"),
      pick,
    );
    fixture.graph.edges.push(
      wire("loadTableRows-1", "rows", "matchRows-1", "rows"),
      wire("matchRows-1", "rows", pick.id, "list"),
      ...edges,
    );
    vi.mocked(fixture.deps.read).mockResolvedValue({
      kind: "table",
      columns: [
        { id: "source", label: "English", type: "text" },
        { id: "translation", label: "Spanish", type: "text" },
      ],
      rows: [],
    });
    const card = fixture.cards.build(pick);
    const menu = card.querySelector(".flow-field-key") as HTMLElement;
    const select = menu.querySelector("select") as HTMLSelectElement;
    const template = card.querySelector("textarea") as HTMLTextAreaElement;
    const options = () => [...select.options].map((option) => option.textContent);
    const type = (text: string) => {
      template.value = text;
      template.dispatchEvent(new Event("input"));
    };
    return { ...fixture, pick, card, menu, select, template, options, type };
  }

  it("has a pin for the list, each text it takes and its outputs, and a checkbox without one", () => {
    const { cards, graph } = setup();
    const pick = node("selectItem");
    graph.nodes.push(pick);
    const card = cards.build(pick);
    const pins = [...card.querySelectorAll<HTMLElement>(".handle")].map((handle) => handle.dataset.handleid);
    expect(pins).toEqual(["list", "question", "template", "compare_to", "item", "selected"]);
    const box = card.querySelector('.flow-node-config [data-config-key="allowSkip"] input') as HTMLInputElement;
    expect(box.checked).toBe(false);
    box.checked = true;
    box.dispatchEvent(new Event("change"));
    expect(pick.config).toEqual({ allowSkip: "true" });
  });

  it("names the template on its pin and in its empty box, which the card shows no name for", () => {
    const card = setup().cards.build(node("selectItem"));
    const tooltip = (port: string) =>
      card.querySelector<HTMLElement>(`.handle[data-handleid="${port}"]`)?.dataset.tooltip;
    expect(tooltip("template")).toMatch(/^template\nMarkdown for each choice\./);
    expect(tooltip("question")).toBeUndefined();
    expect(card.querySelector("textarea")?.placeholder).toBe("Template, such as {{name}}");
  });

  it("offers the fields its template fills to compare, once a text is wired to compare with", async () => {
    const { cards, deps, graph, pick, card, menu, select, options, type } = matched({ template: TEMPLATE });
    document.body.append(card);
    await vi.waitFor(() => expect(options()).toEqual(["Choose", "match_score", "English (source)"]));
    expect(menu.hidden).toBe(true);
    graph.edges.push(comparing);
    cards.syncWiring(pick);
    expect(menu.hidden).toBe(false);
    expect(deps.onLayoutChange).toHaveBeenCalledWith(pick.id);
    select.value = "source";
    select.dispatchEvent(new Event("change"));
    expect(pick.config.compareField).toBe("source");
    expect(select.dataset.tooltip).toBe("source");

    type("{{translation}} {{status}}");
    expect(options()).toEqual(["source (missing)", "Spanish (translation)"]);
    expect(select.value).toBe("source");
    expect(pick.config.compareField).toBe("source");
    type("");
    expect(menu.hidden).toBe(true);
    type(TEMPLATE);
    expect([menu.hidden, options()]).toEqual([false, ["match_score", "English (source)"]]);
    expect(deps.read).toHaveBeenCalledTimes(2);

    graph.edges.pop();
    cards.syncWiring(pick);
    expect(menu.hidden).toBe(true);
    card.remove();
  });

  it("offers every field of the list while its template is wired, typed where they aren't known", async () => {
    const { cards, graph, pick, menu, select, options } = matched({ template: "" }, [comparing, wiredTemplate]);
    await vi.waitFor(() =>
      expect(options()).toEqual(["Choose", "English (source)", "Spanish (translation)", "match_score"]),
    );
    graph.edges = [comparing, wiredTemplate];
    cards.syncWiring(pick);
    const input = menu.querySelector("input") as HTMLInputElement;
    await vi.waitFor(() => expect([menu.hidden, select.hidden, input.hidden]).toEqual([false, true, false]));
    input.value = "title";
    input.dispatchEvent(new Event("input"));
    expect(pick.config.compareField).toBe("title");
  });

  it("offers the template's own names to compare where the list's fields aren't known", () => {
    const { cards, graph } = setup([comparing]);
    const pick = node("selectItem", { template: "{{index}}. {{item}} {{title}}" });
    graph.nodes.push(node("text"), pick);
    const menu = cards.build(pick).querySelector(".flow-field-key") as HTMLElement;
    expect(menu.hidden).toBe(false);
    expect([...menu.querySelectorAll("option")].map((option) => option.value)).toEqual(["", "item", "title"]);
  });

  it("keeps a multiline template through editing, wiring and disconnecting it", () => {
    const { cards, deps, graph, pick, template, type } = matched({ template: "{{index}}\n{{source}}" });
    expect(template.value).toBe("{{index}}\n{{source}}");
    type("{{index}}\n{{source}}\n{{translation}}");
    expect(pick.config.template).toBe("{{index}}\n{{source}}\n{{translation}}");
    expect(deps.persistGraph).toHaveBeenCalledOnce();
    graph.edges.push(wiredTemplate);
    cards.syncWiring(pick);
    expect(template.hidden).toBe(true);
    expect(deps.onLayoutChange).toHaveBeenCalledWith(pick.id);
    graph.edges.pop();
    cards.syncWiring(pick);
    expect(template.hidden).toBe(false);
    expect(template.value).toBe(pick.config.template);
  });

  it("can't be changed on a locked card, its texts still selectable", () => {
    const { cards, deps } = setup();
    deps.fileLocked = () => true;
    const card = cards.build(node("selectItem", { template: "{{item}}" }));
    expect(
      [...card.querySelectorAll<HTMLInputElement>('textarea, input[type="text"]')].map((box) => box.readOnly),
    ).toEqual([true, true, true]);
    const picks = [...card.querySelectorAll<HTMLInputElement | HTMLSelectElement>('select, input[type="checkbox"]')];
    expect(picks.map((box) => box.disabled)).toEqual([true, true]);
  });
});

describe("an Int node's card", () => {
  const box = (el: HTMLElement) => el.querySelector(".flow-int-stepper input") as HTMLInputElement;
  const arrow = (el: HTMLElement, label: string) =>
    el.querySelector(`.flow-int-stepper [aria-label="${label}"]`) as HTMLButtonElement;
  const control = (el: HTMLElement) => el.querySelector(".flow-config-field button.picker") as HTMLButtonElement;
  const shown = (button: HTMLButtonElement) => button.querySelector(".picker-choice.current")?.textContent;
  const key = (input: HTMLInputElement, name: string) =>
    input.dispatchEvent(new KeyboardEvent("keydown", { key: name, cancelable: true }));
  const type = (input: HTMLInputElement, text: string, leave = false) => {
    input.value = text;
    input.dispatchEvent(new Event("input"));
    if (leave) input.dispatchEvent(new Event("change"));
  };

  it("gives an int pin, and shows a blank value as 0 between arrows that step it, saving each step", () => {
    const { cards, deps } = setup();
    const flowNode = node("int");
    const el = cards.build(flowNode);
    expect([...el.querySelectorAll(".flow-node-outputs .flow-port-label")].map((label) => label.textContent)).toEqual([
      "int",
    ]);
    expect(box(el).value).toBe("0");
    expect(arrow(el, "Add 1").tabIndex).toBe(-1);

    arrow(el, "Add 1").click();
    expect(flowNode.config.value).toBe("1");
    expect(box(el).value).toBe("1");
    arrow(el, "Subtract 1").click();
    arrow(el, "Subtract 1").click();
    expect(flowNode.config.value).toBe("-1");
    expect(box(el).getAttribute("aria-valuenow")).toBe("-1");
    expect(deps.persistGraph).toHaveBeenCalledTimes(3);
  });

  it("steps on ↑ and ↓, keeps digits and a leading minus as typed, and leaves a whole number", () => {
    const { cards } = setup();
    const flowNode = node("int", { value: "7" });
    const input = box(cards.build(flowNode));
    key(input, "ArrowUp");
    expect(flowNode.config.value).toBe("8");
    key(input, "ArrowDown");
    key(input, "ArrowDown");
    expect(flowNode.config.value).toBe("6");

    type(input, "-0a1-2");
    expect([input.value, flowNode.config.value]).toEqual(["-012", "-012"]);
    input.dispatchEvent(new Event("change"));
    expect([input.value, flowNode.config.value]).toEqual(["-12", "-12"]);

    type(input, "-");
    expect(flowNode.config.value).toBe("-");
    input.dispatchEvent(new Event("change"));
    expect([input.value, flowNode.config.value]).toEqual(["0", "0"]);

    type(input, "99999999999999999", true);
    expect(flowNode.config.value).toBe(String(Number.MAX_SAFE_INTEGER));
    key(input, "ArrowUp");
    expect(flowNode.config.value).toBe(String(Number.MAX_SAFE_INTEGER));
  });

  it("shows a stored value that isn't a whole number as it is, and steps on from 0", () => {
    const { cards, deps } = setup();
    const flowNode = node("int", { value: "1.5" });
    const el = cards.build(flowNode);
    expect(box(el).value).toBe("1.5");
    expect(deps.persistGraph).not.toHaveBeenCalled();
    arrow(el, "Add 1").click();
    expect(flowNode.config.value).toBe("1");
  });

  it("picks what a run does to the value from fixed, increment, decrement and randomize, blank as fixed", () => {
    const { cards, deps, opened } = setup();
    const flowNode = node("int");
    const button = control(cards.build(flowNode));
    expect(shown(button)).toBe("fixed");
    expect(button.getAttribute("aria-label")).toBe("Control after run: fixed");

    button.click();
    const items = opened[0].items ?? [];
    expect(items.map((item) => item.label)).toEqual(["fixed", "increment", "decrement", "randomize"]);
    items.find((item) => item.label === "increment")?.run?.({ tab: { kind: "empty" }, pane: undefined }, undefined);
    expect(flowNode.config.control).toBe("increment");
    expect(shown(button)).toBe("increment");
    expect(deps.persistGraph).toHaveBeenCalledTimes(1);
  });

  it("exposes its value as a number, tinting the label in the number pin's colour", () => {
    const { cards, deps } = setup();
    const flowNode = node("int");
    const el = cards.build(flowNode);
    const field = box(el).closest(".flow-config-field") as HTMLElement;
    contextMenuOn(field);
    const menu = lastPinMenu(deps);
    expect([menu?.portType, menu?.edges, menu?.field?.exposed]).toEqual(["number", undefined, false]);
    menu?.field?.onToggle?.();
    expect(flowNode.exposed).toEqual(["value"]);
    const label = field.querySelector(".flow-config-label") as HTMLElement;
    expect(label.classList.contains("exposed") && label.classList.contains("type-number")).toBe(true);
  });
});

describe("an Applet node's card", () => {
  const stage = {
    kind: "applet",
    path: "studio/stage.applet.html",
    revision: "r1",
    manifest: {
      id: "applet_stage",
      version: "1.0",
      meta: { name: "3D Stage" },
      ports: {
        inputs: [],
        outputs: [
          { id: "description", type: "text", label: "Description" },
          { id: "frame", type: "image", label: "Frame" },
        ],
      },
    },
    html: "<p>stage</p>",
    contentHash: "hash-2",
    imports: [],
  } as const;

  async function mounted(config: Record<string, unknown>) {
    const { cards, deps } = setup();
    deps.loadApplet = vi.fn(async () => structuredClone(stage)) as unknown as NodeCardDeps["loadApplet"];
    const applet = node("applet", config);
    const el = cards.build(applet);
    document.body.append(el);
    await vi.waitFor(() => expect(el.querySelector("iframe")).not.toBeNull());
    return { applet, el, deps, frame: el.querySelector("iframe") as HTMLIFrameElement };
  }

  it("says why its Applet mustn't run, and never starts it", async () => {
    const { cards, deps } = setup();
    const refusal = "Two of its imports have the same name.";
    deps.loadApplet = vi.fn(async () => ({ ...stage, refusal })) as unknown as NodeCardDeps["loadApplet"];
    const el = cards.build(node("applet", { appletPath: "studio/stage.applet.html" }));
    document.body.append(el);
    await vi.waitFor(() => expect(el.querySelector(".flow-applet-status")?.textContent).toContain(refusal));
    expect(el.querySelector("iframe")).toBeNull();
    expect(deps.injectAppletRuntime).not.toHaveBeenCalled();
  });

  it("shows its Applet's description over its title, and saves each port's for its pin", async () => {
    const { cards, deps } = setup();
    const file = structuredClone(stage) as unknown as {
      manifest: { meta: { description?: string }; ports: { outputs: { description?: string }[] } };
    };
    file.manifest.meta.description = "Block a shot: a camera, a figure and a light.";
    file.manifest.ports.outputs[1].description = "The camera's view.";
    deps.loadApplet = vi.fn(async () => file) as unknown as NodeCardDeps["loadApplet"];
    const applet = node("applet", { appletPath: "studio/stage.applet.html" }, { label: "Blocking" });
    const el = cards.build(applet);
    document.body.append(el);
    const title = el.querySelector(".flow-node-title") as HTMLElement;
    expect(title.dataset.tooltip).toBe(`Applet\n${FLOW_NODE_REGISTRY.applet.description}`);

    await vi.waitFor(() => expect(title.dataset.tooltip).toBe("Applet\nBlock a shot: a camera, a figure and a light."));
    const rebuilt = cards.build(applet);
    const frame = [...rebuilt.querySelectorAll<HTMLElement>(".flow-node-outputs .flow-port-row")].find(
      (row) => row.querySelector(".flow-port-label")?.textContent === "frame",
    );
    expect(frame?.querySelector<HTMLElement>(".flow-port-label")?.dataset.tooltip).toBe("The camera's view.");
  });

  it("draws its pins from the ports its config records, named by their ids", () => {
    const { cards } = setup();
    const el = cards.build(
      node("applet", {
        appletPath: "studio/stage.applet.html",
        ports: { inputs: [], outputs: [{ id: "frame", type: "image", label: "Frame" }] },
      }),
    );
    const labels = [...el.querySelectorAll(".flow-node-outputs .flow-port-label")].map((label) => label.textContent);
    expect(labels).toEqual(["frame"]);
  });

  it("puts the Applet's file below its frame", async () => {
    const { el } = await mounted({ appletPath: "studio/stage.applet.html" });
    const content = el.querySelector(".flow-applet-content") as HTMLElement;
    expect([...content.children].map((child) => child.className)).toEqual(["flow-applet", "flow-node-config"]);
  });

  it("records the file's hash, ports and name, and rebuilds the card when its pins change", async () => {
    const { applet, deps, frame } = await mounted({ appletPath: "studio/stage.applet.html", appletHash: "hash-1" });
    expect(applet.config.appletHash).toBe("hash-2");
    expect(applet.config.ports).toEqual(stage.manifest.ports);
    expect(applet.label).toBe("3D Stage");
    expect(deps.remount).toHaveBeenCalledWith("applet-1");
    expect(deps.injectAppletRuntime).toHaveBeenCalledWith(stage.html, stage.manifest, [], undefined);
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
  });

  it("saves what its frame reports, checked against its ports, and ignores any other frame", async () => {
    const { applet, deps, frame } = await mounted({ appletPath: "studio/stage.applet.html" });
    const report = (data: unknown, source: MessageEventSource | null = frame.contentWindow) =>
      window.dispatchEvent(new MessageEvent("message", { data, source }));

    report({
      source: "pragma-applet",
      type: "outputs",
      outputs: { description: "Wide shot", frame: "data:image/jpeg;base64,AAAA" },
    });
    expect(applet.config.outputs).toEqual({
      description: { type: "text", value: "Wide shot" },
      frame: { type: "image", mediaType: "image/jpeg", data: "AAAA" },
    });
    report({ source: "pragma-applet", type: "state", value: { lens: 35 } });
    expect(applet.config.state).toEqual({ lens: 35 });
    expect(deps.persistGraph).toHaveBeenCalled();

    report({ source: "pragma-applet", type: "outputs", outputs: { shot: "x" } });
    expect(applet.config.outputs).toEqual(
      expect.objectContaining({ description: { type: "text", value: "Wide shot" } }),
    );
    expect(frame.closest(".flow-applet")?.textContent).toContain('No output port "shot" (it has description, frame');

    report({ source: "pragma-applet", type: "state", value: { lens: 85 } }, window);
    expect(applet.config.state).toEqual({ lens: 35 });
  });

  it("hands on what a refresh brings only when it changed, and nothing once its wires bring nothing", async () => {
    const inputs = [{ id: "caption", type: "text", label: "caption" }];
    const { cards, deps } = setup();
    const file = { ...stage, manifest: { ...stage.manifest, ports: { inputs, outputs: [] } } };
    deps.loadApplet = vi.fn(async () => file) as unknown as NodeCardDeps["loadApplet"];
    const applet = node("applet", { appletPath: "a.applet.html", ports: { inputs, outputs: [] } });
    const graph = {
      nodes: [applet],
      edges: [{ id: "e", source: "text-1", sourcePort: "text", target: "applet-1", targetPort: "caption" }],
    };
    deps.graph = () => graph as unknown as FlowGraph;
    const el = cards.build(applet);
    document.body.append(el);
    await vi.waitFor(() => expect(el.querySelector("iframe")).not.toBeNull());
    expect(cards.refreshes("applet-1")).toBe(true);

    const post = vi.spyOn((el.querySelector("iframe") as HTMLIFrameElement).contentWindow as Window, "postMessage");
    const heard = () => post.mock.calls.map(([message]) => message.inputs);
    const says = (value: string) => new Map([["text-1", { text: { type: "text" as const, value } }]]);
    const none = new Map();
    for (const outputs of [none, says("a"), says("a"), says("b"), none, none]) {
      cards.followInputs(outputs, ["applet-1"]);
      await new Promise((resolve) => setTimeout(resolve));
    }
    expect(heard()).toEqual([{ caption: { type: "text", value: "a" } }, { caption: { type: "text", value: "b" } }, {}]);
  });

  it("refuses outputs an Applet with inputs reports, which its function gives instead", async () => {
    const { cards, deps } = setup();
    const ports = { inputs: [{ id: "n", type: "number", label: "n" }], outputs: stage.manifest.ports.outputs };
    const file = { ...stage, manifest: { ...stage.manifest, ports } };
    deps.loadApplet = vi.fn(async () => file) as unknown as NodeCardDeps["loadApplet"];
    const applet = node("applet", { appletPath: "a.applet.html" });
    const el = cards.build(applet);
    document.body.append(el);
    await vi.waitFor(() => expect(el.querySelector("iframe")).not.toBeNull());
    const data = { source: "pragma-applet", type: "outputs", outputs: { description: "x" } };
    const source = (el.querySelector("iframe") as HTMLIFrameElement).contentWindow;
    window.dispatchEvent(new MessageEvent("message", { data, source }));
    expect(applet.config.outputs).toBeUndefined();
    expect(el.querySelector(".flow-applet-status")?.textContent).toContain("come from pragma.compute");
  });

  it("a Generate Image card takes a results folder, picks image models, and shows its last result", async () => {
    const { cards, deps, modelFields } = setup();
    deps.directoryChildren = vi.fn((dir: string) => (dir === "art" ? [] : undefined));
    const flowNode = node("generateImage", { outputFolderPath: "art" });
    const el = cards.build(flowNode);

    expect(el.querySelector(".flow-space-drop")?.getAttribute("data-tooltip")).toBe("art");
    // Its model input is an image-model picker, in the input's own row,
    // saving the pick to the node.
    const field = modelFields.fields.find((entry) => entry.kind === "image");
    expect(field?.button.closest(".flow-port-row.has-widget")).not.toBeNull();
    expect(field?.button.classList.contains("nodrag")).toBe(true);
    expect(field?.value()).toBe("");
    field?.onPick("higgsfield/soul_2");
    expect(flowNode.config.model).toBe("higgsfield/soul_2");
    expect(field?.value()).toBe("higgsfield/soul_2");
    expect(deps.persistGraph).toHaveBeenCalledTimes(1);

    const preview = el.querySelector<HTMLImageElement>(".flow-node-image-result") as HTMLImageElement;
    // Generate is there before any result, over the card's foot.
    const generate = el.querySelector<HTMLButtonElement>(
      ".flow-node-content > .flow-node-generate:has(+ .flow-node-result:last-child) > button",
    );
    expect([preview.hidden, generate?.hidden, generate?.textContent]).toEqual([true, false, "Generate"]);
    expect(generate?.matches(".btn.generate.flow-generate")).toBe(true);
    expect(generate?.dataset.tooltip).toBe(
      "A new take from this node. What feeds it runs too, reusing each result whose inputs repeat.",
    );
    const picture = { type: "image", ...inlineMedia("image/png", "AAAA") } as const;
    const saved = { type: "text", value: "/art/a-0123456789ab.png" } as const;
    cards.showRunResult({
      outputs: new Map([[flowNode.id, { image: picture, path: saved }]]),
      errors: new Map(),
      reports: new Map([[flowNode.id, ["Reused art/a-0123456789ab.png: these inputs were generated before."]]]),
    });
    expect(preview.hidden).toBe(false);
    expect(preview.src).toBe("data:image/png;base64,AAAA");
    expect(el.querySelector(".flow-node-report")?.textContent).toContain("Reused art/a-0123456789ab.png");
    // The picture is the run's copy; a click previews the file it was saved as.
    preview.click();
    expect(deps.previewResult).toHaveBeenCalledWith("art/a-0123456789ab.png");

    generate?.click();
    expect(deps.generate).toHaveBeenCalledWith(flowNode.id);

    // Stop while the run it started goes, and Generate again after.
    cards.showGenerating(flowNode.id, true);
    expect([generate?.textContent, generate?.classList.contains("going")]).toEqual(["Stop", true]);
    expect(generate?.dataset.tooltip).toBe("Stop this generation");
    cards.showGenerating(flowNode.id, false);
    expect([generate?.textContent, generate?.classList.contains("going")]).toEqual(["Generate", false]);
  });

  it("a Button card's Run tries its branch, reads Stop while that run goes, and shows a failure under it", () => {
    const { cards, deps } = setup();
    const flowNode = node("button");
    const el = cards.build(flowNode);
    const run = el.querySelector<HTMLButtonElement>(".flow-node-content > .flow-node-generate > button");
    expect([run?.textContent, run?.classList.contains("flow-node-run")]).toEqual(["Run", true]);
    expect(run?.matches(".btn.generate")).toBe(false);
    expect(run?.dataset.tooltip).toBe(
      "Runs this Button's branch on the document open beside the Flow, as its button in the Tools tab would.",
    );
    run?.click();
    expect(deps.generate).toHaveBeenCalledWith(flowNode.id);
    cards.showGenerating(flowNode.id, true);
    expect([run?.textContent, run?.dataset.tooltip]).toEqual(["Stop", "Stop this run"]);
    cards.showGenerating(flowNode.id, false);
    expect(run?.textContent).toBe("Run");

    cards.showRunResult({ outputs: new Map(), errors: new Map([["button-1", "No document beside this Flow."]]) });
    const failure = run?.parentElement?.nextElementSibling;
    expect([
      failure?.className,
      failure?.textContent,
      failure === el.querySelector(".flow-node-content")?.lastElementChild,
    ]).toEqual(["flow-node-error nodrag", expect.stringContaining("No document beside this Flow."), true]);
  });

  it("a Generate Video card takes a results folder, picks video models, and plays its last clip", () => {
    const { cards, deps, modelFields, opened } = setup();
    const flowNode = node("generateVideo", { outputFolderPath: "clips" });
    const el = cards.build(flowNode);

    expect(el.querySelector(".flow-space-drop")?.getAttribute("data-tooltip")).toBe("clips");
    const field = modelFields.fields.find((entry) => entry.kind === "video");
    field?.onPick("higgsfield/seedance1_5");
    expect(flowNode.config.model).toBe("higgsfield/seedance1_5");

    const frame = el.querySelector<HTMLElement>(".flow-node-video-result") as HTMLElement;
    expect(frame.hidden).toBe(true);
    expect(el.querySelectorAll(".flow-generate")).toHaveLength(1);
    expect(el.querySelector(".flow-node-image-result")).toBeNull();

    // No port carries video: the card plays the file its path names.
    cards.showRunResult({
      outputs: new Map([[flowNode.id, { path: { type: "text", value: "/clips/steam-0123456789ab.mp4" } }]]),
      errors: new Map(),
      reports: new Map([[flowNode.id, ["Quoted 2.4 credits."]]]),
    });
    expect(frame.hidden).toBe(false);
    expect(frame.classList.contains("nodrag")).toBe(true);
    expect(frame.querySelector("video")?.getAttribute("src")).toBe("/api/file/raw?path=clips%2Fsteam-0123456789ab.mp4");
    expect(frame.querySelector(".video-player")).not.toBeNull();
    expect(frame.querySelector(".video-lut")).toBeNull();
    expect(frame.querySelector(".video-guides")).toBeNull();
    expect(el.querySelector(".flow-node-report")?.textContent).toBe("Quoted 2.4 credits.");
    // A click on the picture previews the file, the card's copy paused.
    const pause = vi.spyOn(HTMLMediaElement.prototype, "pause");
    frame.querySelector("video")?.click();
    expect(pause).toHaveBeenCalledTimes(1);
    pause.mockRestore();
    expect(deps.previewResult).toHaveBeenCalledWith("clips/steam-0123456789ab.mp4");
    // Its ⋮ opens the menu the preview's does, ways to open the file
    // included, less Looks and Guides: the card shows neither.
    frame.querySelector<HTMLButtonElement>(".video-player-more")?.click();
    expect(opened.at(-1)).toMatchObject({
      menu: MEDIA_MENU,
      arg: {
        file: "clips/steam-0123456789ab.mp4",
        bookmark: "clips/steam-0123456789ab.mp4",
        looks: false,
        guides: false,
      },
    });

    cards.clearRunState();
    expect(frame.hidden).toBe(true);
    expect(frame.querySelector("video")?.hasAttribute("src")).toBe(false);
    expect(frame.querySelector(".video-player")).toBeNull();
  });
});

describe("a Generate card's Prompt section", () => {
  const sectionOf = (card: HTMLElement) => card.querySelector<HTMLElement>(".flow-prompt-section");

  it.each(["generateText", "generateOptions", "generateObjects", "generateImage", "generateVideo"])(
    "shows on a %s with a prompt wired, open once pressed, and keeps what a run gave as the next starts",
    (type) => {
      const id = `${type}-1`;
      const { cards, deps, graph } = setup([
        { id: "e1", source: "prompt-1", sourcePort: "prompt", target: id, targetPort: "prompt" },
      ]);
      const flowNode = node(type);
      graph.nodes.push(flowNode);
      const card = cards.build(flowNode);
      expect(sectionOf(card)?.hidden).toBe(true);
      cards.syncWiring(flowNode);
      expect([sectionOf(card)?.hidden, cards.showsBrought(id)]).toEqual([false, false]);
      sectionOf(card)?.querySelector<HTMLElement>(".flow-fold-toggle")?.click();
      expect([cards.showsBrought(id), cards.refreshes(id)]).toEqual([true, false]);
      expect(deps.resultBoxAdded).toHaveBeenCalledWith(id);

      const outputs = new Map([["prompt-1", { prompt: { type: "prompt" as const, text: "a kite", images: [] } }]]);
      cards.showRunResult({ outputs, errors: new Map([[id, "No model"]]) });
      cards.clearRunState();
      expect(sectionOf(card)?.querySelector(".flow-prompt-received")?.textContent).toBe("a kite");
      sectionOf(card)?.querySelector<HTMLElement>(".flow-fold-toggle")?.click();
    },
  );

  it("is on no other card that takes a prompt", () => {
    const { cards } = setup();
    expect(sectionOf(cards.build(node("prompt")))).toBeNull();
  });
});

describe("a Generate Video card's model settings", () => {
  it("groups the model rows under the toggle, then the settings the picked model offers once its list says", () => {
    const { cards, modelFields } = setup();
    const card = cards.build(node("generateVideo", { model: "higgsfield/kling_4_0_flash" }));
    const section = card.querySelector(".flow-model-settings") as HTMLElement;
    const groupLabels = () =>
      [...section.querySelectorAll(".flow-model-settings-body > .flow-port-row > .flow-port-label")].map(
        (label) => label.textContent,
      );
    expect(groupLabels()).toEqual(["model", "aspect_ratio", "resolution", "duration"]);

    modelFields.settingLists.set("higgsfield/kling_4_0_flash", [
      { name: "mode", kind: "choice", options: ["text-to-video", "video-edit"], default: "text-to-video" },
    ]);
    for (const field of modelFields.fields) field.onRedraw?.();
    expect(groupLabels()).toEqual(["model", "aspect_ratio", "resolution", "duration", "mode"]);
    const row = section.querySelector(".flow-model-setting") as HTMLElement;
    expect(row.classList.contains("flow-port-row")).toBe(true);
    expect(row.querySelector(".handle")).toBeNull();
    expect(row.querySelector(".flow-port-label")?.textContent).toBe("mode");
  });

  it("draws the prefix after the model settings, above the folder, and leaves a Generate Image's in its inputs", () => {
    const { cards } = setup();
    const prefixOf = (card: HTMLElement) =>
      [...card.querySelectorAll(".flow-port-row")].find(
        (row) => row.querySelector(".flow-port-label")?.textContent === "prefix",
      ) as HTMLElement;
    const video = cards.build(node("generateVideo"));
    const settings = video.querySelector(".flow-model-settings") as HTMLElement;
    const prefix = prefixOf(video);
    expect(prefix.closest(".flow-node-content")).not.toBeNull();
    expect(settings.compareDocumentPosition(prefix) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(prefix.querySelector(".handle.target")).not.toBeNull();
    expect(prefixOf(cards.build(node("generateImage"))).closest(".flow-node-inputs")?.parentElement?.className).toBe(
      "flow-node-body",
    );
  });

  it("folds to a summary of the model and its settings, naming a wired one", () => {
    const { cards } = setup([
      { id: "e1", source: "t-1", sourcePort: "text", target: "generateVideo-1", targetPort: "aspect_ratio" },
    ]);
    const card = cards.build(
      node(
        "generateVideo",
        { model: "higgsfield/seedance_2_5", resolution: "720p", duration: "5" },
        { settingsFolded: true },
      ),
    );
    const section = card.querySelector(".flow-model-settings") as HTMLElement;
    expect(section.classList.contains("folded")).toBe(true);
    expect(section.querySelector(".flow-fold-label")?.textContent).toBe(
      "seedance_2_5 · 720p · 5 s · aspect ratio wired",
    );
    expect((section.querySelector(".flow-model-settings-body") as HTMLElement).hidden).toBe(true);
    expect((section.querySelector(".flow-fold-toggle") as HTMLElement).dataset.tooltip?.split("\n")).toEqual([
      "model: seedance_2_5",
      "aspect ratio: wired",
      "resolution: 720p",
      "duration: 5 s",
    ]);
  });

  it("stacks the folded rows' wires on the heading, and a collapsed card's on its title", () => {
    const { cards } = setup([
      { id: "e1", source: "t-1", sourcePort: "text", target: "generateVideo-1", targetPort: "aspect_ratio" },
      { id: "e2", source: "t-2", sourcePort: "text", target: "generateVideo-1", targetPort: "prompt" },
      { id: "e3", source: "generateVideo-1", sourcePort: "path", target: "s-1", targetPort: "text" },
    ]);
    const folded = cards.build(node("generateVideo", {}, { settingsFolded: true }));
    expect(folded.querySelector(".flow-node-title .flow-joined-pin")).toBeNull();
    const collapsed = cards.build(node("generateVideo", {}, { settingsFolded: true, collapsed: true }));
    const ids = (root: Element, selector: string) =>
      [...root.querySelectorAll<HTMLElement>(selector)].map((pin) => pin.dataset.handleid);
    expect(ids(folded, ".flow-fold-line .flow-joined-pin")).toEqual(["aspect_ratio"]);
    const title = collapsed.querySelector(".flow-node-title") as HTMLElement;
    expect(ids(title, ".flow-joined-pin.target")).toEqual(["prompt", "aspect_ratio"]);
    expect(ids(title, ".flow-joined-pin.source")).toEqual(["path"]);
  });

  it("offers the node's sizes and the model's own, naming what the model sends for one it doesn't list", () => {
    const { cards, modelFields, opened } = setup();
    const card = cards.build(node("generateVideo", { model: "higgsfield/gemini_omni_flash_1_2", resolution: "480p" }));
    const picker = () =>
      [...card.querySelectorAll<HTMLElement>(".flow-port-row")]
        .find((row) => row.querySelector(".flow-port-label")?.textContent === "resolution")
        ?.querySelector("button.flow-picker") as HTMLButtonElement;
    modelFields.resolutionLists.set("higgsfield/gemini_omni_flash_1_2", ["360p", "720p", "1080p", "4k"]);
    for (const field of modelFields.fields) field.onRedraw?.();
    picker().click();
    expect((opened.at(-1)?.items ?? []).map((item) => [item.label, item.detail])).toEqual([
      ["360p", undefined],
      ["480p", "sends 360p"],
      ["720p", undefined],
      ["1080p", undefined],
      ["4K", undefined],
    ]);
    expect(picker().getAttribute("aria-label")).toBe("resolution: 480p");
  });

  it("isn't on a Generate Image card", () => {
    const { cards } = setup();
    expect(cards.build(node("generateImage")).querySelector(".flow-model-settings")).toBeNull();
  });

  it("offers a Generate Image the picked model's sizes by their own names, the model's own first", () => {
    const { cards, modelFields, opened } = setup();
    const flowNode = node("generateImage", { model: "higgsfield/flux_2", resolution: "4k" });
    const card = cards.build(flowNode);
    const picker = () =>
      [...card.querySelectorAll<HTMLElement>(".flow-port-row")]
        .find((row) => row.querySelector(".flow-port-label")?.textContent === "resolution")
        ?.querySelector("button.flow-picker") as HTMLButtonElement;
    modelFields.resolutionLists.set("higgsfield/flux_2", ["1k", "2k"]);
    for (const field of modelFields.fields) field.onRedraw?.();
    picker().click();
    const items = opened.at(-1)?.items ?? [];
    expect(items.map((item) => [item.label, item.detail])).toEqual([
      ["Default", undefined],
      ["1k", undefined],
      ["2k", undefined],
      ["4k", "left out"],
    ]);
    items[2].run?.({} as never, undefined);
    expect(flowNode.config.resolution).toBe("2k");
  });
});

describe("a select widget on the card", () => {
  const aspectRatio = (el: HTMLElement) =>
    [...el.querySelectorAll(".flow-port-row.has-widget")]
      .find((row) => row.querySelector(".flow-port-label")?.textContent === "aspect_ratio")
      ?.querySelector("button.picker") as HTMLButtonElement;
  const shown = (button: HTMLButtonElement) => button.querySelector(".picker-choice.current")?.textContent;
  const context: CommandContext = { tab: { kind: "empty" }, pane: undefined };

  it("is the app's picker over its options, a blank showing its preset, saving a pick to the node", () => {
    const { cards, deps, opened } = setup();
    const flowNode = node("generateImage", { aspect_ratio: "" });
    const button = aspectRatio(cards.build(flowNode));

    expect(button.classList.contains("nodrag")).toBe(true);
    expect(shown(button)).toBe("1:1");
    expect(button.getAttribute("aria-label")).toBe("aspect ratio: 1:1");
    button.click();
    const items = opened[0].items ?? [];
    expect(items.slice(0, 3).map((item) => item.label)).toEqual(["1:1", "16:9", "9:16"]);
    items.find((item) => item.label === "9:16")?.run?.(context, undefined);
    expect(flowNode.config.aspect_ratio).toBe("9:16");
    expect(shown(button)).toBe("9:16");
    expect(deps.persistGraph).toHaveBeenCalledTimes(1);
  });

  it("keeps a stored value its options lack, shown as it is", () => {
    const { cards, deps, opened } = setup();
    const flowNode = node("generateImage", { aspect_ratio: "2.39:1" });
    const button = aspectRatio(cards.build(flowNode));

    expect(shown(button)).toBe("2.39:1");
    button.click();
    expect(opened[0].items?.at(-1)?.label).toBe("2.39:1");
    expect(flowNode.config.aspect_ratio).toBe("2.39:1");
    expect(deps.persistGraph).not.toHaveBeenCalled();
  });
});

describe("a Load Canvas node's card", () => {
  const POSTER = "art/poster.canvas.html";
  const layer = (id: string, name: string): string =>
    `<li data-id="${id}" data-name="${name}" data-src="${name}.png"><img src="${name}.png" alt=""></li>`;
  const text = (id: string, name: string): string =>
    `<li data-id="${id}" data-type="text" data-name="${name}" data-size="20">Hello</li>`;
  const canvas = (items: string[]) =>
    `<html data-format="canvas" data-format-version="0.5"><body><ol data-role="layers" data-width="4" data-height="4">${items.join("")}</ol></body></html>`;
  const reading = (deps: NodeCardDeps, content: string, path = POSTER) => {
    deps.loadFile = vi.fn(async () => ({
      kind: "canvas",
      path,
      revision: "r1",
      content,
      images: {},
      fonts: {},
      luts: {},
    })) as unknown as NodeCardDeps["loadFile"];
  };
  const recorded = [
    { id: "l_00000001", name: "Title", kind: "text" },
    { id: "l_00000002", name: "Sky", kind: "image" },
  ];
  const labels = (el: HTMLElement) =>
    [...el.querySelectorAll<HTMLElement>(".flow-node-inputs .flow-port-label")].map((label) => [
      label.textContent,
      label.dataset.tooltip,
    ]);

  const saved = { kind: "image", mediaType: "image/png", data: "AAAA" } as const;
  const stored = "art/poster%201.canvas.html";
  const file = "art/poster 1.canvas.html";
  beforeEach(() => {
    HTMLImageElement.prototype.decode = vi.fn(async () => {});
  });
  afterEach(() => {
    Reflect.deleteProperty(HTMLImageElement.prototype, "decode");
  });

  function wiredTitle(read = Promise.resolve(saved)) {
    const { cards, deps, graph } = setup([
      { id: "wire", source: "text-1", sourcePort: "text", target: "loadCanvas-1", targetPort: "l_00000001.text" },
    ]);
    const poster = node("loadCanvas", { canvasPath: stored, layers: [recorded[0]] });
    graph.nodes.push(node("text", { text: "Yes!" }), poster);
    reading(deps, canvas([text("l_00000001", "Title")]), file);
    vi.mocked(deps.read).mockReturnValue(read);
    const el = cards.build(poster);
    const picture = () => el.querySelector<HTMLImageElement>(".flow-picture img");
    async function show(data: string, only = [poster.id]) {
      const image = { type: "image", ...inlineMedia("image/png", data) } as const;
      const path = { type: "text", value: `/${file}` } as const;
      cards.showRunResult({ outputs: new Map([[poster.id, { image, path }]]), errors: new Map() }, only);
    }
    return { cards, deps, el, picture, show };
  }

  it("previews the saved canvas, then keeps the last rendered PNG through a failed rerun", async () => {
    const { cards, deps, picture, show } = wiredTitle();
    await vi.waitFor(() => expect(picture()?.src).toBe("data:image/png;base64,AAAA"));
    picture()?.click();
    expect(deps.previewResult).toHaveBeenCalledExactlyOnceWith(file);

    await show("BBBB");
    const rendered = picture();
    expect(rendered?.src).toBe("data:image/png;base64,BBBB");
    cards.clearRunState();
    expect(picture()).toBe(rendered);
    cards.showRunResult({ outputs: new Map(), errors: new Map([["loadCanvas-1", "Permission denied"]]) });
    expect(picture()).toBe(rendered);
    picture()?.click();
    expect(deps.previewResult).toHaveBeenLastCalledWith({ name: "poster 1.png", url: "data:image/png;base64,BBBB" });

    cards.clearRunState(["loadCanvas-1"]);
    expect(picture()).toBe(rendered);
    await show("CCCC");
    cards.clearRunState(["text-1"]);
    await show("DDDD", ["text-1"]);
    expect(picture()?.src).toBe("data:image/png;base64,CCCC");
    picture()?.click();
    expect(deps.previewResult).toHaveBeenLastCalledWith({ name: "poster 1.png", url: "data:image/png;base64,CCCC" });

    expect(deps.previewResult).toHaveBeenCalledTimes(3);
    expect(deps.persistGraph).not.toHaveBeenCalled();
  });

  it("keeps the visible picture clickable during decode and ignores a late decode from an older run", async () => {
    const { deps, picture, show } = wiredTitle();
    await vi.waitFor(() => expect(picture()?.src).toBe("data:image/png;base64,AAAA"));
    await show("BBBB");
    const pending = Promise.withResolvers<void>();
    vi.mocked(HTMLImageElement.prototype.decode).mockReturnValueOnce(pending.promise);
    await show("CCCC");
    expect(picture()?.src).toBe("data:image/png;base64,BBBB");
    picture()?.click();
    expect(deps.previewResult).toHaveBeenLastCalledWith({ name: "poster 1.png", url: "data:image/png;base64,BBBB" });

    await show("DDDD");
    expect(picture()?.src).toBe("data:image/png;base64,DDDD");
    pending.resolve();
    await pending.promise;
    expect(picture()?.src).toBe("data:image/png;base64,DDDD");
    vi.mocked(HTMLImageElement.prototype.decode).mockRejectedValueOnce(new Error("Invalid PNG"));
    await show("EEEE");
    expect(picture()?.src).toBe("data:image/png;base64,DDDD");
  });

  it("keeps the run's picture when the original canvas finishes loading late", async () => {
    const read = Promise.withResolvers<typeof saved>();
    const { cards, deps, picture, show } = wiredTitle(read.promise);
    await vi.waitFor(() => expect(deps.read).toHaveBeenCalledWith(stored));
    await show("BBBB");
    cards.clearRunState(["loadCanvas-1"]);
    read.resolve(saved);
    await read.promise;
    expect(picture()?.src).toBe("data:image/png;base64,BBBB");
    picture()?.click();
    expect(deps.previewResult).toHaveBeenCalledExactlyOnceWith({
      name: "poster 1.png",
      url: "data:image/png;base64,BBBB",
    });
  });

  it("ignores a run of the previous canvas after another canvas is dropped", async () => {
    const { deps, el, picture, show } = wiredTitle();
    await vi.waitFor(() => expect(picture()?.src).toBe("data:image/png;base64,AAAA"));
    await show("BBBB");
    expect(picture()?.src).toBe("data:image/png;base64,BBBB");
    const pending = Promise.withResolvers<void>();
    vi.mocked(HTMLImageElement.prototype.decode).mockReturnValueOnce(pending.promise);
    await show("EEEE");
    vi.mocked(deps.read).mockResolvedValue({ ...saved, data: "CCCC" });
    drop(el.querySelector(".flow-space-drop") as HTMLElement, "art/cover.canvas.html");
    await vi.waitFor(() => expect(picture()?.src).toBe("data:image/png;base64,CCCC"));
    pending.resolve();
    await pending.promise;
    await show("DDDD");
    expect(picture()?.src).toBe("data:image/png;base64,CCCC");
    picture()?.click();
    expect(deps.previewResult).toHaveBeenCalledExactlyOnceWith("art/cover.canvas.html");
  });

  it("gives a pin per recorded layer, by its name, the name and its id over it", () => {
    const { cards } = setup();
    const el = cards.build(node("loadCanvas", { canvasPath: POSTER, layers: recorded }));
    expect(labels(el)).toEqual([
      ["Title", '"Title" (l_00000001.text)'],
      ["Sky", '"Sky" (l_00000002.image)'],
    ]);
    expect(el.querySelector(".flow-space-drop")?.textContent).toContain("poster");
  });

  it("cuts a long name to 20 characters on the pin and on a gone layer's missing pin", () => {
    const long = "Lorem Ipsum is simply dummy text";
    const { cards } = setup([
      { id: "e1", source: "p", sourcePort: "text", target: "loadCanvas-1", targetPort: "l_00000009.text" },
    ]);
    const el = cards.build(
      node("loadCanvas", {
        canvasPath: POSTER,
        layers: [
          { id: "l_00000001", name: long, kind: "text" },
          { id: "l_00000009", name: `${long} too`, kind: "text", gone: true },
        ],
      }),
    );
    expect(labels(el)[0]).toEqual(["Lorem Ipsum is simp…", `"${long}" (l_00000001.text)`]);
    const missing = el.querySelector<HTMLElement>(".flow-node-inputs .flow-port-row.missing");
    expect(missing?.textContent).toBe("Lorem Ipsum is simp… (missing)");
    expect(missing?.dataset.tooltip).toContain(`"${long} too" (l_00000009.text)`);
  });

  it("follows a rename, and keeps a gone layer's wire on a missing pin named as it was recorded", async () => {
    const { cards, deps, graph } = setup([
      { id: "e1", source: "p", sourcePort: "text", target: "loadCanvas-1", targetPort: "l_00000001.text" },
      { id: "e2", source: "g", sourcePort: "image", target: "loadCanvas-1", targetPort: "l_00000002.image" },
    ]);
    reading(
      deps,
      canvas([
        text("l_00000001", "Headline"),
        layer("l_00000003", "Sun"),
        '<li data-name="Birds" data-src="b.svg"></li>',
      ]),
    );
    const flowNode = node("loadCanvas", { canvasPath: POSTER, layers: recorded });
    const el = cards.build(flowNode);
    await vi.waitFor(() => expect(deps.remount).toHaveBeenCalledWith("loadCanvas-1"));
    expect(flowNode.config.layers).toEqual([
      { id: "l_00000001", name: "Headline", kind: "text" },
      { id: "l_00000003", name: "Sun", kind: "image" },
      { id: "l_00000002", name: "Sky", kind: "image", gone: true },
    ]);
    expect(graph.edges.map((edge) => edge.id)).toEqual(["e1", "e2"]);
    expect(el.querySelector(".flow-node-detail")?.textContent).toBe("Birds has no id, so it has no pin.");

    const rebuilt = cards.build(flowNode);
    const missing = rebuilt.querySelector<HTMLElement>(".flow-node-inputs .flow-port-row.missing");
    expect(missing?.textContent).toBe("Sky (missing)");
    expect(missing?.dataset.tooltip).toContain('"Sky" (l_00000002.image)');
  });

  it("finds nothing to change in a canvas that is as recorded", async () => {
    const { cards, deps } = setup();
    reading(deps, canvas([layer("l_00000002", "Sky")]));
    const el = cards.build(node("loadCanvas", { canvasPath: POSTER, layers: [recorded[1]] }));
    await vi.waitFor(() => expect(deps.loadFile).toHaveBeenCalledWith(POSTER));
    await new Promise((resolve) => setTimeout(resolve));
    expect(deps.remount).not.toHaveBeenCalled();
    expect(el.querySelector<HTMLElement>(".flow-node-detail")?.hidden).toBe(true);
  });
});

describe("a Make Object node's card", () => {
  const columns = [
    { id: "prompt", label: "Prompt", type: "text" },
    { id: "image", label: "Image", type: "media" },
    { id: "keep", label: "Keep", type: "checkbox" },
    { id: "status", label: "Status", type: "select", options: ["Draft", "Final"] },
    { id: "added", label: "Added", type: "datetime", default: "now" },
    { id: "due", label: "Due", type: "datetime" },
  ];
  const table = {
    kind: "table",
    path: "renders/log.table.html",
    revision: "r1",
    id: "tbl_log",
    version: "1.0",
    name: "Log",
    columns,
    rows: [{ values: {} }, { values: {} }],
  };
  const reading = (deps: NodeCardDeps) => {
    deps.loadFile = vi.fn(async () => structuredClone(table)) as unknown as NodeCardDeps["loadFile"];
  };

  it("gives each column a pin, and a control for what its field gets with nothing wired", () => {
    const { cards } = setup();
    const el = cards.build(node("makeObject", { tablePath: "space:renders/log.table.html", columns }));
    const rows = [...el.querySelectorAll(".flow-node-inputs .flow-port-row")];
    expect(rows.map((row) => row.querySelector(".flow-port-label")?.textContent)).toEqual([
      "Prompt",
      "Image",
      "Keep",
      "Status",
      "Added",
      "Due",
    ]);
    expect(rows[0].querySelector('input[type="text"]')).not.toBeNull();
    expect(rows[1].classList.contains("has-widget")).toBe(false); // a media column takes only a wire
    expect(rows[2].querySelector('input[type="checkbox"]')).not.toBeNull();
    const status = rows[3].querySelector("select") as HTMLSelectElement;
    expect([...status.options].map((option) => option.value)).toEqual(["Draft", "Final"]);
    expect(rows[4].querySelector(".flow-port-hint")?.textContent).toBe("time added");
    expect(rows[5].querySelector('input[type="text"]')).not.toBeNull(); // a date and time set by hand
    expect(rows.every((row) => row.querySelector(".handle")?.classList.contains("unconnected"))).toBe(true);
  });

  // A row object keys a field by the id, which the label needn't match.
  it("shows a column pin's id over its name, on Add Row and Update Row as on Make Object", () => {
    const { cards } = setup();
    const own = [
      { id: "due_date", label: "Due date", type: "datetime" },
      { id: "prompt", label: "Prompt", type: "text" },
    ];
    for (const type of ["makeObject", "addRow", "updateRow"]) {
      const el = cards.build(node(type, { tablePath: "renders/log.table.html", columns: own }));
      const names = [...el.querySelectorAll<HTMLElement>(".flow-node-inputs .flow-port-label")].filter((label) =>
        own.some((column) => column.label === label.textContent),
      );
      expect(names.map((label) => [label.textContent, label.dataset.tooltip])).toEqual([
        ["Due date", "due_date"],
        ["Prompt", "prompt"],
      ]);
    }
  });

  // A column's id is whatever its Table says, "columns" included.
  it("keeps what's typed under values, apart from the node's own keys, and hides it once wired", () => {
    const { cards, deps, graph } = setup();
    const own = [{ id: "columns", label: "Columns", type: "text" }];
    const flowNode = node("makeObject", { tablePath: "renders/log.table.html", columns: own });
    const el = cards.build(flowNode);
    const input = el.querySelector('.flow-node-inputs input[type="text"]') as HTMLInputElement;
    input.value = "three";
    input.dispatchEvent(new Event("input"));
    expect(flowNode.config.values).toEqual({ columns: "three" });
    expect(flowNode.config.columns).toEqual(own);
    expect(deps.persistGraph).toHaveBeenCalled();

    graph.edges.push({ id: "e", source: "p", sourcePort: "text", target: "makeObject-1", targetPort: "columns" });
    cards.updateInputWidgetVisibility("makeObject-1", "columns");
    expect(input.hidden).toBe(true);
  });

  it("reads its Table on every build, records the columns, and drops the wires of one the Table lost", async () => {
    const { cards, deps, graph } = setup([
      { id: "e1", source: "p", sourcePort: "text", target: "makeObject-1", targetPort: "prompt" },
      { id: "e2", source: "p", sourcePort: "text", target: "makeObject-1", targetPort: "gone" },
      { id: "e3", source: "p", sourcePort: "text", target: "other-1", targetPort: "gone" },
    ]);
    reading(deps);
    const saved = [
      { id: "prompt", label: "Prompt", type: "text" },
      { id: "gone", label: "Gone", type: "text" },
    ];
    const flowNode = node("makeObject", { tablePath: "renders/log.table.html", columns: saved });
    const el = cards.build(flowNode);
    await vi.waitFor(() => expect(deps.remount).toHaveBeenCalledWith("makeObject-1"));
    expect(deps.loadFile).toHaveBeenCalledWith("renders/log.table.html");
    expect(flowNode.config.columns).toEqual(columns);
    expect(graph.edges.map((edge) => edge.id)).toEqual(["e1", "e3"]);
    expect(deps.persistGraph).toHaveBeenCalled();
    expect(el.querySelector(".flow-node-detail")?.textContent).toBe("6 columns · 2 rows");
  });

  it("finds nothing to change in a Table that is as recorded", async () => {
    const { cards, deps } = setup();
    reading(deps);
    const el = cards.build(node("makeObject", { tablePath: "renders/log.table.html", columns }));
    await vi.waitFor(() => expect(el.querySelector(".flow-node-detail")?.textContent).toBe("6 columns · 2 rows"));
    expect(deps.remount).not.toHaveBeenCalled();
    expect(deps.persistGraph).not.toHaveBeenCalled();
  });

  // Another Table's columns are other columns: what was typed for these goes.
  it("starts over on a different Table, and refuses a file that isn't one", () => {
    const { cards, deps } = setup();
    const flowNode = node("makeObject", { tablePath: "renders/log.table.html", columns, values: { prompt: "x" } });
    const el = cards.build(flowNode);
    const drop = (path: string) => {
      const event = new Event("drop", { bubbles: true, cancelable: true }) as DragEvent;
      Object.defineProperty(event, "dataTransfer", { value: { getData: () => path, files: [] } });
      el.querySelector(".flow-space-drop")?.dispatchEvent(event);
    };
    drop("notes/log.md");
    expect(el.querySelector(".flow-space-drop")?.textContent).toBe("Not a table: notes/log.md");
    expect(deps.remount).not.toHaveBeenCalled();

    drop("other/shots.table.html");
    expect(flowNode.config).toEqual({ tablePath: "other/shots.table.html" });
    expect(deps.persistGraph).toHaveBeenCalled();
    expect(deps.remount).toHaveBeenCalledWith("makeObject-1");
  });

  it("reads the same Table again when it is dropped again, keeping what was typed for it", () => {
    const { cards, deps } = setup();
    const config = { tablePath: "space:renders/log.table.html", columns, values: { prompt: "x" } };
    const flowNode = node("makeObject", structuredClone(config));
    const el = cards.build(flowNode);
    const event = new Event("drop", { bubbles: true, cancelable: true }) as DragEvent;
    Object.defineProperty(event, "dataTransfer", { value: { getData: () => "renders/log.table.html", files: [] } });
    el.querySelector(".flow-space-drop")?.dispatchEvent(event);
    expect(flowNode.config).toEqual(config);
    expect(deps.persistGraph).not.toHaveBeenCalled();
    expect(deps.remount).toHaveBeenCalledWith("makeObject-1");
  });

  // A gone Table reads as an empty one. Taken for a Table whose columns all
  // went, it would take every wire into the node with it.
  const gone = (deps: NodeCardDeps) => {
    deps.loadFile = vi.fn(async () => ({
      ...structuredClone(table),
      columns: [],
      rows: [],
      missing: true,
    })) as unknown as NodeCardDeps["loadFile"];
  };

  // Its run never reads the Table, so a gone one fails nothing: the card only
  // says so, and keeps what it recorded for when the Table is back.
  it("keeps its columns and wires for a Table that isn't there, and says so without failing", async () => {
    const wire = { id: "e1", source: "p", sourcePort: "text", target: "makeObject-1", targetPort: "prompt" };
    const { cards, deps, graph } = setup([wire]);
    gone(deps);
    const flowNode = node("makeObject", { tablePath: "space:renders/log.table.html", columns });
    const el = cards.build(flowNode);
    await vi.waitFor(() =>
      expect(el.querySelector(".flow-node-detail")?.textContent).toBe(
        'No table at "renders/log.table.html". Its columns are kept.',
      ),
    );
    expect(el.querySelector(".flow-node-error")).toBeNull();
    expect(el.querySelector(".flow-space-drop")?.classList.contains("missing")).toBe(false);
    expect(deps.fileMissing).not.toHaveBeenCalledWith("makeObject-1", expect.any(String));
    expect(flowNode.config.columns).toEqual(columns);
    expect(graph.edges).toEqual([wire]);
    expect(deps.persistGraph).not.toHaveBeenCalled();
    expect(deps.remount).not.toHaveBeenCalled();
  });
});

describe("a Write Table node's card", () => {
  const columns = [
    { id: "name", label: "Shot", type: "text" },
    { id: "framing", label: "Framing", type: "select", options: ["WS", "MS"] },
  ];
  const card = [{ field: "name", columns: 2 }, { heading: "Camera" }, { field: "framing" }];
  const template = {
    kind: "table",
    path: "tools/shot-list.table.html",
    revision: "r1",
    version: "1.0",
    columns,
    rows: [],
    layout: "cards",
    card,
  };
  const reading = (deps: NodeCardDeps, file: object = template) => {
    deps.loadFile = vi.fn(async () => structuredClone(file)) as unknown as NodeCardDeps["loadFile"];
  };

  it("takes a name and rows, puts its path pin beside the folder, and records the template's shape", async () => {
    const { cards, deps } = setup();
    reading(deps);
    const flowNode = node("writeTable", { folderPath: "shots/", tablePath: "tools/shot-list.table.html" });
    const el = cards.build(flowNode);
    const labels = [...el.querySelectorAll(".flow-node-inputs .flow-port-label")].map((label) => label.textContent);
    expect(labels).toEqual(["name", "rows"]);
    expect(el.querySelector(".flow-path-row .handle")).not.toBeNull();
    await vi.waitFor(() => expect(deps.persistGraph).toHaveBeenCalled());
    expect(deps.loadFile).toHaveBeenCalledWith("tools/shot-list.table.html");
    expect(flowNode.config).toEqual({
      folderPath: "shots/",
      tablePath: "tools/shot-list.table.html",
      columns,
      layout: "cards",
      card,
    });
  });

  it("saves nothing when the shape recorded is the template's, and keeps it when the template is gone", async () => {
    const recorded = { folderPath: "shots/", tablePath: "tools/shot-list.table.html", columns, layout: "cards", card };
    const same = setup();
    reading(same.deps);
    same.cards.build(node("writeTable", structuredClone(recorded)));
    await vi.waitFor(() => expect(same.deps.loadFile).toHaveBeenCalled());
    await Promise.resolve();
    expect(same.deps.persistGraph).not.toHaveBeenCalled();

    const gone = setup();
    reading(gone.deps, { kind: "table", path: "tools/shot-list.table.html", missing: true, columns: [], rows: [] });
    const flowNode = node("writeTable", structuredClone(recorded));
    const el = gone.cards.build(flowNode);
    await vi.waitFor(() => expect(el.textContent).toContain("Its columns are kept."));
    expect(flowNode.config).toEqual(recorded);
    expect(gone.deps.persistGraph).not.toHaveBeenCalled();
  });
});

describe("an Add Row node's card", () => {
  const table = {
    kind: "table",
    path: "renders/log.table.html",
    revision: "r1",
    id: "tbl_log",
    version: "1.0",
    name: "Log",
    columns: [{ id: "note", label: "Note", type: "text" }],
    rows: [{ values: {} }, { values: {} }, { values: {} }],
  };
  const reading = (deps: NodeCardDeps, missing = false) => {
    deps.loadFile = vi.fn(async () => ({
      ...structuredClone(table),
      ...(missing ? { columns: [], rows: [], missing: true } : {}),
    })) as unknown as NodeCardDeps["loadFile"];
  };

  // The Table is only where the row goes, so its path pin sits beside its
  // chip as every node's does, and the row arrives whole on one pin.
  it("puts its path pin beside the Table's chip, and takes the row on one object pin", async () => {
    const { cards, deps } = setup();
    reading(deps);
    const el = cards.build(node("addRow", { tablePath: "space:renders/log.table.html" }));
    const pin = el.querySelector('.handle.target[data-handleid="path"]') as HTMLElement;
    expect(pin.closest(".flow-path-row")?.querySelector(".flow-space-drop")).not.toBeNull();
    const rows = [...el.querySelectorAll(".flow-node-inputs .flow-port-row")];
    expect(rows.map((row) => row.querySelector(".flow-port-label")?.textContent)).toEqual(["row"]);
    expect(rows[0].querySelector('.handle[data-handleid="row"]')).not.toBeNull();
    await vi.waitFor(() => expect(el.querySelector(".flow-node-detail")?.textContent).toBe("1 column · 3 rows"));
    expect(deps.loadFile).toHaveBeenCalledWith("space:renders/log.table.html");
  });

  it("marks a gone Table missing as its run would fail, unless a wire names another", async () => {
    const lone = setup();
    reading(lone.deps, true);
    const el = lone.cards.build(node("addRow", { tablePath: "space:renders/log.table.html" }));
    await vi.waitFor(() =>
      expect(el.querySelector(".flow-node-error")?.textContent).toBe('No table at "renders/log.table.html"'),
    );
    expect(el.querySelector(".flow-space-drop")?.classList.contains("missing")).toBe(true);
    expect(lone.deps.fileMissing).toHaveBeenCalledWith("addRow-1", 'No table at "renders/log.table.html"');

    const wired = setup([{ id: "e1", source: "r", sourcePort: "path", target: "addRow-1", targetPort: "path" }]);
    reading(wired.deps, true);
    const wiredEl = wired.cards.build(node("addRow", { tablePath: "space:renders/log.table.html" }));
    await vi.waitFor(() => expect(wired.deps.loadFile).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(wiredEl.querySelector(".flow-node-error")).toBeNull();
    expect(wired.deps.fileMissing).not.toHaveBeenCalledWith("addRow-1", expect.any(String));
  });

  // Another Table's columns are other pins: what was typed for these goes.
  it("starts over on a dropped Table, and refuses a file that isn't one", async () => {
    const { cards, deps } = setup();
    reading(deps);
    const flowNode = node("addRow", {
      tablePath: "renders/log.table.html",
      columns: table.columns,
      values: { note: "x" },
    });
    const el = cards.build(flowNode);
    const drop = (path: string) => {
      const event = new Event("drop", { bubbles: true, cancelable: true }) as DragEvent;
      Object.defineProperty(event, "dataTransfer", { value: { getData: () => path, files: [] } });
      el.querySelector(".flow-space-drop")?.dispatchEvent(event);
    };
    drop("notes/log.md");
    expect(el.querySelector(".flow-space-drop")?.textContent).toBe("Not a table: notes/log.md");
    expect(deps.persistGraph).not.toHaveBeenCalled();

    drop("other/shots.table.html");
    expect(flowNode.config).toEqual({ tablePath: "other/shots.table.html" });
    expect(deps.persistGraph).toHaveBeenCalled();
    expect(deps.remount).toHaveBeenCalledWith("addRow-1");
  });

  it("gives a pin per column of the Table in its chip, below the row, with a control for what its cell gets", () => {
    const { cards } = setup();
    const columns = [
      { id: "prompt", label: "Prompt", type: "text" },
      { id: "keep", label: "Keep", type: "checkbox" },
      { id: "path", label: "Path", type: "path" },
    ];
    const el = cards.build(node("addRow", { tablePath: "space:renders/log.table.html", columns }));
    const rows = [...el.querySelectorAll(".flow-node-inputs .flow-port-row")];
    expect(rows.map((each) => each.querySelector(".flow-port-label")?.textContent)).toEqual(["row", "Prompt", "Keep"]);
    expect(rows[1].querySelector('input[type="text"]')).not.toBeNull();
    expect(rows[2].querySelector('input[type="checkbox"]')).not.toBeNull();
    expect(el.querySelector(".flow-path-picker")?.classList.contains("gives-columns")).toBe(true);
  });

  // The chip still gives the pins, so it stays while a wire picks the Table
  // the row goes to, and says which it now does.
  it("keeps its Table showing while it gives pins and a wire names where the row goes", async () => {
    const wire = { id: "e1", source: "r", sourcePort: "path", target: "addRow-1", targetPort: "path" };
    const { cards, deps } = setup([wire]);
    reading(deps);
    const flowNode = node("addRow", { tablePath: "space:renders/log.table.html", columns: table.columns });
    const el = cards.build(flowNode);
    cards.syncWiring(flowNode);
    const picker = el.querySelector(".flow-path-picker") as HTMLElement;
    expect([picker.classList.contains("wired"), picker.classList.contains("gives-columns")]).toEqual([true, true]);
    await vi.waitFor(() =>
      expect(el.querySelector(".flow-node-detail")?.textContent).toBe("Sets the columns. The wire picks the Table."),
    );
  });

  it("drops the wires of a column its Table lost, never its path's or its row's", async () => {
    const wires = [
      { id: "e1", source: "r", sourcePort: "path", target: "addRow-1", targetPort: "path" },
      { id: "e2", source: "m", sourcePort: "object", target: "addRow-1", targetPort: "row" },
      { id: "e3", source: "p", sourcePort: "text", target: "addRow-1", targetPort: "note" },
      { id: "e4", source: "p", sourcePort: "text", target: "addRow-1", targetPort: "gone" },
    ];
    const { cards, deps, graph } = setup(wires);
    reading(deps);
    const saved = [...table.columns, { id: "gone", label: "Gone", type: "text" }];
    const flowNode = node("addRow", { tablePath: "space:renders/log.table.html", columns: saved });
    cards.build(flowNode);
    await vi.waitFor(() => expect(deps.remount).toHaveBeenCalledWith("addRow-1"));
    expect(flowNode.config.columns).toEqual(table.columns);
    expect(graph.edges.map((edge) => edge.id)).toEqual(["e1", "e2", "e3"]);
  });
});

describe("an Update Row node's card", () => {
  const columns = [
    { id: "shot", label: "Shot", type: "text" },
    { id: "keep", label: "Keep", type: "checkbox" },
    { id: "status", label: "Status", type: "select", options: ["Draft", "Framed"] },
    { id: "added", label: "Added", type: "datetime", default: "now" },
  ];
  const updateNode = (config: Record<string, unknown> = {}) =>
    node("updateRow", { tablePath: "space:shots/shots.table.html", columns, ...config });

  it("takes the row to change and the values to set beside its column pins", () => {
    const { cards } = setup();
    const el = cards.build(updateNode());
    const pin = el.querySelector('.handle.target[data-handleid="path"]') as HTMLElement;
    expect(pin.closest(".flow-path-row")?.querySelector(".flow-space-drop")).not.toBeNull();
    const labels = [...el.querySelectorAll(".flow-node-inputs .flow-port-row .flow-port-label")];
    expect(labels.map((label) => label.textContent)).toEqual(["row", "values", "Shot", "Keep", "Status", "Added"]);
    const row = el.querySelector('.handle.target[data-handleid="row"]');
    expect(row?.classList.contains("unconnected")).toBe(false);
  });

  // A blank keeps the cell, so no control may show a value it wouldn't write.
  it("reads Unchanged on every column control until a value is set", () => {
    const { cards } = setup();
    const el = cards.build(updateNode({ values: { status: "Framed" } }));
    const rows = [...el.querySelectorAll(".flow-node-inputs .flow-port-row")].slice(2);
    expect((rows[0].querySelector('input[type="text"]') as HTMLInputElement).placeholder).toBe("Unchanged");
    const keep = rows[1].querySelector("select") as HTMLSelectElement;
    expect([...keep.options].map((option) => [option.value, option.textContent])).toEqual([
      ["", "Unchanged"],
      ["true", "Checked"],
      ["false", "Unchecked"],
    ]);
    expect(keep.value).toBe("");
    const status = rows[2].querySelector("select") as HTMLSelectElement;
    expect([...status.options].map((option) => option.value)).toEqual(["", "Draft", "Framed"]);
    expect(status.value).toBe("Framed");
    expect((rows[3].querySelector('input[type="text"]') as HTMLInputElement).placeholder).toBe("Unchanged");
  });

  it("offers to leave a row that changed after the run read it alone", () => {
    const { cards, deps } = setup();
    const flowNode = updateNode();
    const el = cards.build(flowNode);
    const field = [...el.querySelectorAll(".flow-config-field")].find((each) =>
      each.textContent?.includes("Only write unchanged rows"),
    );
    const box = field?.querySelector<HTMLInputElement>('input[type="checkbox"]');
    if (!box) throw new Error("no checkbox");
    expect(box.checked).toBe(false);
    box.checked = true;
    box.dispatchEvent(new Event("change"));
    expect(flowNode.config.onlyUnchanged).toBe("true");
    expect(deps.persistGraph).toHaveBeenCalled();
  });
});

// A wire into a path pin wins over the dragged path, so the pin sits beside
// the drop target holding the dragged one. While a wire is there the picker
// shows only the pin, named, and the dragged path comes back when it goes.
// What shows is the stylesheet's, keyed on the picker's `wired` class.
describe("a node's path pin", () => {
  it("sits left of the drop target, and marks its picker wired while a wire is in it", () => {
    const wire = {
      id: "e1",
      source: "resolve-1",
      sourcePort: "path",
      target: "loadNote-1",
      targetPort: "path",
    };
    const { cards, deps, graph } = setup();
    const flowNode = node("loadNote", { notePath: "space:notes/a.md" });
    const el = cards.build(flowNode);
    const pin = el.querySelector('.handle.target[data-handleid="path"]') as HTMLElement;
    const target = el.querySelector(".flow-space-drop") as HTMLElement;
    const row = pin.parentElement as HTMLElement;
    const picker = row.parentElement as HTMLElement;
    expect(el.querySelector(".flow-node-inputs .flow-port-row")).toBeNull();
    expect(row.classList.contains("flow-path-row")).toBe(true);
    // The `path` output's own row ends it.
    expect([...row.children].map((child) => child.className.split(" ")[0])).toEqual([
      "handle",
      "flow-port-label",
      "flow-dropzone",
      "flow-port-row",
    ]);
    expect(row.querySelector(".flow-port-label")?.textContent).toBe("path");
    expect(row.children[2]).toBe(target);
    expect(picker.classList.contains("flow-path-picker")).toBe(true);
    expect(pin.classList.contains("unconnected")).toBe(true);
    expect(picker.classList.contains("wired")).toBe(false);

    // The pin moves as the picker empties, so the card is measured again.
    graph.edges.push(wire);
    cards.updateInputWidgetVisibility("loadNote-1", "path");
    expect(pin.classList.contains("unconnected")).toBe(false);
    expect(picker.classList.contains("wired")).toBe(true);
    expect(deps.onLayoutChange).toHaveBeenCalledTimes(1);
    cards.updateInputWidgetVisibility("loadNote-1", "path");
    expect(deps.onLayoutChange).toHaveBeenCalledTimes(1);

    graph.edges.length = 0;
    cards.updateInputWidgetVisibility("loadNote-1", "path");
    expect(picker.classList.contains("wired")).toBe(false);
    expect(deps.onLayoutChange).toHaveBeenCalledTimes(2);
    expect(flowNode.config.notePath).toBe("space:notes/a.md");
  });

  // Load Image's file is named by its chip, over the picture, so its pins
  // sit level with the chip as on every Load node.
  it("sits on Load Image's chip, above its picture", () => {
    const { cards } = setup();
    const el = cards.build(node("loadImage", { imagePath: "space:art/a.png" }));
    const row = el.querySelector(".flow-path-row") as HTMLElement;
    const zone = el.querySelector(".flow-dropzone:not(.flow-space-drop)") as HTMLElement;
    expect(row.querySelector(":scope > .flow-space-drop")).not.toBeNull();
    expect(row.nextElementSibling).toBe(zone);
    expect(el.querySelector(".flow-node-content button")).toBeNull();
  });

  it("sits beside a drop target on every node with one", () => {
    const { cards } = setup();
    for (const definition of Object.values(FLOW_NODE_REGISTRY)) {
      if (!definition.pathInput) continue;
      const el = cards.build(node(definition.type));
      const pin = el.querySelector(`.handle.target[data-handleid="${definition.pathInput.portId}"]`);
      const beside = pin?.closest(".flow-path-row")?.querySelector(".flow-dropzone") ?? null;
      expect(beside, definition.type).not.toBeNull();
    }
  });

  // The Table only says where the row goes, so a wire hides it as it hides
  // any node's file.
  it("hides Add Row's Table while a wire names the one it adds to", () => {
    const wire = { id: "e1", source: "resolve-1", sourcePort: "path", target: "addRow-1", targetPort: "path" };
    const { cards, graph } = setup();
    const flowNode = node("addRow", { tablePath: "space:renders/log.table.html" });
    const el = cards.build(flowNode);
    const picker = el.querySelector(".flow-path-picker") as HTMLElement;
    expect(picker.classList.contains("wired")).toBe(false);
    graph.edges.push(wire);
    cards.updateInputWidgetVisibility("addRow-1", "path");
    expect(picker.classList.contains("wired")).toBe(true);
  });
});

// A Generate node hands on its results folder, so its `folder` output sits
// right of the folder's box, across from the `folder` pin, while the
// result's own `path` stays among its outputs. What shows is the
// stylesheet's.
describe("a Generate node's folder", () => {
  const GENERATORS = ["generateImage", "generateVideo"];

  it("has its folder pin left of the box and its folder output right of it, one name for both", () => {
    const { cards } = setup();
    for (const type of GENERATORS) {
      const el = cards.build(node(type, { outputFolderPath: "space:art" }));
      const output = el.querySelector('.handle.source[data-handleid="folder"]') as HTMLElement;
      const row = output.parentElement?.parentElement as HTMLElement;
      expect(row.classList.contains("flow-path-row"), type).toBe(true);
      expect(
        [...row.children].map((child) => child.className.split(" ")[0]),
        type,
      ).toEqual(["handle", "flow-port-label", "flow-dropzone", "flow-port-row"]);
      expect(row.firstElementChild?.matches('.handle.target[data-handleid="folder"]'), type).toBe(true);
      expect(row.querySelector(":scope > .flow-port-label")?.textContent, type).toBe("folder");
      expect(el.querySelector('.flow-node-outputs [data-handleid="folder"]'), type).toBeNull();
      expect(el.querySelector('.flow-node-outputs .handle.source[data-handleid="path"]'), type).not.toBeNull();
    }
  });

  it("keeps the last result's place while a wire brings the folder", () => {
    const { cards, graph } = setup();
    const el = cards.build(node("generateImage", { outputFolderPath: "space:art" }));
    const picker = el.querySelector(".flow-path-picker") as HTMLElement;
    expect(picker.classList.contains("shows-result")).toBe(true);
    expect(picker.querySelector(".flow-node-image-result")).not.toBeNull();
    graph.edges.push({
      id: "e1",
      source: "resolve-1",
      sourcePort: "path",
      target: "generateImage-1",
      targetPort: "folder",
    });
    cards.updateInputWidgetVisibility("generateImage-1", "folder");
    expect(picker.classList.contains("wired")).toBe(true);
  });
});

// A Load node hands on the file it read, so its `path` output sits right of
// that file: in the path pin's row where there is one, and after a folder
// loader's pick, never its folder. What shows is the stylesheet's.
describe("a Load node's path output", () => {
  const LOADERS = [
    "loadRow",
    "loadRandomRow",
    "loadTableRows",
    "loadNote",
    "loadFolderNote",
    "loadImage",
    "loadFolderImage",
  ];

  it("sits right of the file it hands on, out of the outputs", () => {
    const { cards } = setup();
    for (const type of LOADERS) {
      const el = cards.build(node(type));
      const pin = el.querySelector('.handle.source[data-handleid="path"]') as HTMLElement;
      const outputRow = pin.parentElement as HTMLElement;
      const fileRow = outputRow.parentElement as HTMLElement;
      expect(fileRow.classList.contains("flow-path-row"), type).toBe(true);
      expect(fileRow.lastElementChild, type).toBe(outputRow);
      expect(outputRow.previousElementSibling?.matches(".flow-dropzone, select"), type).toBe(true);
      const pathPin = fileRow.querySelector(':scope > .handle.target[data-handleid="path"]');
      expect(pathPin !== null, type).toBe(FLOW_NODE_REGISTRY[type].pathInput !== undefined);
      expect(el.querySelector('.flow-node-outputs [data-handleid="path"]'), type).toBeNull();
    }
    const folder = cards.build(node("loadFolderNote"));
    const pick = folder.querySelector('.handle.source[data-handleid="path"]')?.closest(".flow-path-row");
    expect(pick?.querySelector("select")).not.toBeNull();
    expect(pick?.querySelector(".flow-space-drop")).toBeNull();
  });

  it("leaves a Load Row's row to the dropdown that picks it", () => {
    const { cards } = setup();
    const el = cards.build(node("loadRow"));
    const pin = el.querySelector('.handle.source[data-handleid="row"]') as HTMLElement;
    const pickRow = pin.closest(".flow-path-row") as HTMLElement;
    expect(pickRow.parentElement?.classList.contains("flow-config-field")).toBe(true);
    expect(pickRow.querySelector(":scope > select")).not.toBeNull();
    expect(pickRow.querySelector(".flow-space-drop")).toBeNull();
    expect(el.querySelector('.flow-node-outputs [data-handleid="row"]')).toBeNull();
    expect(el.querySelector('.flow-node-outputs [data-handleid="selected"]')).not.toBeNull();
    const random = cards.build(node("loadRandomRow"));
    expect(random.querySelector('.flow-node-outputs [data-handleid="row"]')).not.toBeNull();
  });

  it("stays among a writer's outputs", () => {
    const { cards } = setup();
    for (const type of ["writeNote", "addToNote", "addRow", "updateRow"]) {
      const el = cards.build(node(type));
      expect(el.querySelector('.flow-node-outputs .handle.source[data-handleid="path"]'), type).not.toBeNull();
    }
  });

  it("fades and wakes with its own wires, apart from the path pin's", () => {
    const wire = { id: "e1", source: "loadNote-1", sourcePort: "path", target: "show-1", targetPort: "text" };
    const { cards, graph } = setup();
    const el = cards.build(node("loadNote"));
    const output = el.querySelector('.handle.source[data-handleid="path"]') as HTMLElement;
    const input = el.querySelector('.handle.target[data-handleid="path"]') as HTMLElement;
    graph.edges.push(wire);
    cards.updateOutputHandleVisibility("loadNote-1", "path");
    expect(output.classList.contains("unconnected")).toBe(false);
    expect(input.classList.contains("unconnected")).toBe(true);
  });
});

describe("nodeCard Generate Text", () => {
  // A Run makes it anew and a Generate further on holds it, so it has no
  // switch, and its Generate is the card's own row.
  it("has no reuse switch, and Generate on its own row", () => {
    const { cards, deps } = setup();
    const flowNode = node("generateText");
    const el = cards.build(flowNode);
    expect(el.querySelector(".flow-config-field.checkbox")).toBeNull();
    const generate = el.querySelector<HTMLButtonElement>(".flow-node-generate > .flow-generate");
    expect(generate?.dataset.tooltip).toBe(
      "A new result from this node. What feeds it runs too, reusing each result whose inputs repeat.",
    );
    generate?.click();
    expect(deps.generate).toHaveBeenCalledWith(flowNode.id);
  });
});

describe("nodeCard context pin", () => {
  it("shows what a run sent while the pin is wired, and nothing before", () => {
    const { cards, graph } = setup();
    const flowNode = node("generateText");
    graph.nodes.push(flowNode);
    const el = cards.build(flowNode);
    cards.syncWiring(flowNode);
    const report = el.querySelector<HTMLElement>(".flow-node-config > .flow-node-report");
    const outputs = new Map([[flowNode.id, { text: { type: "text" as const, value: "Shot 1" } }]]);
    cards.showRunResult({ outputs, errors: new Map() });
    expect(report?.hidden).toBe(true);

    graph.edges.push({ id: "e1", source: "go", sourcePort: "path", target: flowNode.id, targetPort: "context" });
    cards.updateSourceDependents(flowNode.id);
    const sent = ["Sent as context:", "/projects/story/README.md"];
    cards.showRunResult({ outputs, errors: new Map(), reports: new Map([[flowNode.id, sent]]) });
    expect([report?.hidden, report?.textContent]).toEqual([false, "Sent as context:\n/projects/story/README.md"]);

    graph.edges.length = 0;
    cards.updateSourceDependents(flowNode.id);
    expect(report?.hidden).toBe(true);
  });
});

describe("nodeCard spellcheck", () => {
  afterEach(() => spellcheck.set(true));

  const content = (el: Element) => el.querySelector(".cm-content") as HTMLElement;

  it("checks Prompt's and Note's text while Spellcheck is on, never a mention or a variable", () => {
    const { cards } = setup();
    const prompt = cards.build(
      node("prompt", { text: "Show @image_1 and {{## Look}}, @image_12 to {{reader}} plainly" }),
    );
    const note = cards.build(node("comment", { text: "A reminder" }));
    expect(content(prompt).getAttribute("spellcheck")).toBe("true");
    expect(content(note).getAttribute("spellcheck")).toBe("true");
    const names = prompt.querySelectorAll(".cm-image-mention, .cm-variable-mention");
    expect([...names].map((name) => [name.textContent, name.getAttribute("spellcheck")])).toEqual([
      ["@image_1", "false"],
      ["{{## Look}}", "false"],
      ["@image_12", "false"],
      ["{{reader}}", "false"],
    ]);

    spellcheck.set(false);
    expect(content(prompt).getAttribute("spellcheck")).toBe("false");
    expect(content(note).getAttribute("spellcheck")).toBe("false");
  });

  // An editor whose card is gone would otherwise go on hearing every change.
  it("lets go of the setting when its card goes", () => {
    const { cards } = setup();
    const prompt = cards.build(node("prompt", { text: "hello" }));
    cards.forget("prompt-1");
    expect(prompt.querySelector(".cm-editor")).toBeNull();
    const dispatch = vi.spyOn(EditorView.prototype, "dispatch");
    spellcheck.set(false);
    expect(dispatch).not.toHaveBeenCalled();
    dispatch.mockRestore();
  });
});

describe("a Prompt's images", () => {
  const digest = "a".repeat(64);
  const picture = { kind: "image" as const, mediaType: "image/png", digest, size: 3, width: 40, height: 30 };
  const outputRow = (el: HTMLElement, id: string) =>
    el.querySelector(`.handle.source[data-handleid="${id}"]`)?.closest(".flow-port-row") as HTMLElement;
  const outputIds = (el: HTMLElement) =>
    [...el.querySelectorAll<HTMLElement>(".handle.source")].map((handle) => handle.dataset.handleid);

  it("shows its images above its text, and draws each of their mentions as the picture", async () => {
    const { cards, deps, graph } = setup();
    vi.mocked(deps.read).mockResolvedValue(picture);
    const prompt = node("prompt", {
      text: "@image_1 climbs @image_3",
      imagePaths: ["art/keeper.png", "art/tower.png"],
    });
    graph.nodes.push(prompt);
    const el = cards.build(prompt);
    await vi.waitFor(() => expect(el.querySelectorAll(".flow-prompt-images img")).toHaveLength(2));
    expect([...el.querySelectorAll(".flow-media-thumb-index")].map((index) => index.textContent)).toEqual(["1", "2"]);
    expect(deps.ensureCapability).toHaveBeenCalledWith({ type: "readFile", path: "art/keeper.png" }, false);
    expect([...el.querySelectorAll(".flow-prompt-chip-name")].map((name) => name.textContent)).toEqual(["@image_1"]);
    expect(el.querySelector(".flow-prompt-chip > img")?.getAttribute("src")).toBe(
      `/api/file/raw?path=art%2Fkeeper.png&v=${digest}`,
    );
    // Past its images, a mention names a Generate node's pin, marked as ever.
    expect([...el.querySelectorAll(".cm-image-mention")].map((mention) => mention.textContent)).toEqual(["@image_3"]);
  });

  // A file name would hide which thumbnail, or which line of a list of
  // files, the text means.
  it("names a chip by its mention, giving the file's path on hover", async () => {
    const { cards, deps, graph } = setup();
    vi.mocked(deps.read).mockResolvedValue(picture);
    const prompt = node("prompt", {
      text: "@image_1 at dusk",
      imagePaths: ["art/tester_movie_still_award_winner_cba87d5e.png"],
    });
    graph.nodes.push(prompt);
    const el = cards.build(prompt);
    await vi.waitFor(() => expect(el.querySelector(".flow-prompt-chip > img")).not.toBeNull());
    const chip = el.querySelector(".flow-prompt-chip") as HTMLElement;
    expect(chip.querySelector(".flow-prompt-chip-name")?.textContent).toBe("@image_1");
    expect(chip.dataset.tooltip).toBe("art/tester_movie_still_award_winner_cba87d5e.png");
    // A click opens its preview, as its thumbnail does.
    chip.click();
    expect(deps.previewResult).toHaveBeenCalledWith("art/tester_movie_still_award_winner_cba87d5e.png");
  });

  it("marks a missing file on its thumbnail and its mention, saying which on hover", async () => {
    const { cards, deps, graph } = setup();
    const gone = 'No file at "art/gone.png"';
    vi.mocked(deps.read).mockRejectedValue(new ApiError(gone, 404));
    const prompt = node("prompt", { text: "@image_1 at dusk", imagePaths: ["art/gone.png"] });
    graph.nodes.push(prompt);
    const el = cards.build(prompt);
    await vi.waitFor(() => expect(el.querySelector(".flow-media-thumb.missing")).not.toBeNull());
    const thumb = el.querySelector(".flow-media-thumb") as HTMLElement;
    expect([thumb.textContent, thumb.dataset.tooltip]).toEqual(["1", `@image_1\n${gone}`]);
    expect(el.querySelector<HTMLElement>(".flow-prompt-chip.missing")?.dataset.tooltip).toBe(gone);
  });

  it("always shows its prompt output, above text", () => {
    const { cards, graph } = setup();
    const plain = node("prompt", { text: "hello" });
    graph.nodes.push(plain);
    const el = cards.build(plain);
    expect(outputIds(el)).toEqual(["prompt", "text"]);
    expect(outputRow(el, "prompt").hidden).toBe(false);
  });

  it("takes a prompt in its input column, its text pins on its field's first line, named once text is wired", () => {
    const { cards, deps, graph } = setup();
    const prompt = node("prompt", { text: "hello" });
    graph.nodes.push(prompt);
    const el = cards.build(prompt);
    const inputs = [...el.querySelectorAll<HTMLElement>(".flow-node-inputs .handle.target")];
    expect(inputs.map((handle) => handle.dataset.handleid)).toEqual(["prompt"]);
    const field = el.querySelector(".flow-text-field") as HTMLElement;
    const pin = field.querySelector<HTMLElement>(':scope > .flow-port-row > .handle.target[data-handleid="text"]');
    const output = field.querySelector<HTMLElement>(':scope > .flow-port-row > .handle.source[data-handleid="text"]');
    const says = "Takes the place of the typed text, or the wired prompt's.";
    expect([pin?.dataset.tooltip, output?.dataset.tooltip]).toEqual([says, "hello"]);
    expect(field.classList.contains("wired")).toBe(false);

    graph.edges.push({ id: "e1", source: "text-1", sourcePort: "text", target: "prompt-1", targetPort: "text" });
    cards.updateInputWidgetVisibility("prompt-1", "text");
    expect(field.classList.contains("wired")).toBe(true);
    expect(deps.onLayoutChange).toHaveBeenCalledWith("prompt-1");
    // The wire stands in for the typed text, so the dot names its pin.
    expect(output?.dataset.tooltip).toBe("text");
  });

  it("takes an image dragged from the tree as its mention, the drag its consent to read it", async () => {
    const { cards, deps, graph } = setup();
    vi.mocked(deps.read).mockResolvedValue(picture);
    const prompt = node("prompt", { text: "climbs" });
    graph.nodes.push(prompt);
    const el = cards.build(prompt);
    document.body.appendChild(el);
    noteDragInFlight("art/keeper.png");
    const drop = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperties(drop, {
      dataTransfer: {
        value: { getData: (type: string) => (type === "text/plain" ? "art/keeper.png" : ""), types: [] },
      },
      clientX: { value: 0 },
      clientY: { value: 0 },
    });
    (el.querySelector(".cm-content") as HTMLElement).dispatchEvent(drop);
    noteDragInFlight(undefined);

    expect(drop.defaultPrevented).toBe(true);
    expect(prompt.config.imagePaths).toEqual(["art/keeper.png"]);
    expect(prompt.config.text).toMatch(/^@image_1 climbs$|^climbs @image_1$/);
    expect(outputRow(el, "prompt").hidden).toBe(false);
    await vi.waitFor(() =>
      expect(deps.ensureCapability).toHaveBeenCalledWith({ type: "readFile", path: "art/keeper.png" }, true),
    );
    expect(deps.saveGraphNow).toHaveBeenCalled();
    el.remove();
  });

  it("lets an image go from its thumbnail's menu, with its mentions, and moves later ones down", () => {
    const { cards, deps, graph } = setup();
    const prompt = node("prompt", {
      text: "@image_1 climbs @image_2",
      imagePaths: ["art/keeper.png", "art/tower.png"],
    });
    graph.nodes.push(prompt);
    const el = cards.build(prompt);
    contextMenuOn(el.querySelector(".flow-prompt-images > .flow-media-thumb") as HTMLElement);
    const [, , target] = vi.mocked(deps.menus.openChipMenu).mock.calls[0];
    expect(target).toEqual({ file: "art/keeper.png", remove: expect.any(Function) });
    chipRemoveOf(target)?.();
    expect(prompt.config.imagePaths).toEqual(["art/tower.png"]);
    expect(prompt.config.text).toBe("climbs @image_1");
    expect(el.querySelectorAll(".flow-prompt-images > .flow-media-thumb")).toHaveLength(1);
  });

  // Reading its images can fail, so a Prompt keeps the error line a run fills.
  it("shows a run's failure in its error line", () => {
    const { cards, graph } = setup();
    const prompt = node("prompt", { text: "hello" });
    graph.nodes.push(prompt);
    const el = cards.build(prompt);
    const denied = 'Permission denied to read "art/keeper.png"';
    cards.showRunResult({ outputs: new Map(), errors: new Map([["prompt-1", denied]]) });
    const line = el.querySelector(".flow-node-error") as HTMLElement;
    expect([line.hidden, line.textContent]).toEqual([false, denied]);
  });
});

describe("what a Prompt's wire brought", () => {
  const LINA = "/world/Lina.md";
  const prompt = {
    type: "prompt" as const,
    text: "GOAL: @image_1 walks\n@audio_1",
    images: [
      { ...fileMedia("lib:film/boards/160A.png", "a".repeat(64), "image/png"), path: "lib:film/boards/160A.png" },
      { ...fileMedia("space:cast/lina.png", "b".repeat(64), "image/png"), path: "/cast/lina.png", note: LINA },
      inlineMedia("image/png", "CCCC"),
    ],
    videos: [{ path: "/cast/walk.mp4", mediaType: "video/mp4", digest: "d" }],
    audio: [{ path: "/cast/voice.mp3", mediaType: "audio/mpeg", digest: "e" }],
  };
  const wire = { id: "e1", source: "refs", sourcePort: "prompt", target: "prompt-1", targetPort: "prompt" };
  const thumbs = (el: HTMLElement) => [...el.querySelectorAll<HTMLElement>(".flow-prompt-images > .flow-media-thumb")];
  const box = (el: HTMLElement) => el.querySelector<HTMLElement>(".flow-prompt-received");
  const shown = (el: HTMLElement) => box(el)?.textContent;
  // Drawn only while the box is empty.
  const hint = (el: HTMLElement) => (shown(el) ? undefined : box(el)?.getAttribute("aria-placeholder"));
  const editorOf = (el: HTMLElement | null) => (el && EditorView.findFromDOM(el)) as EditorView;
  const ran = () => ({
    outputs: new Map([
      ["refs", { prompt }],
      ["prompt-1", { prompt }],
    ]),
    errors: new Map<string, string>(),
  });

  function build(config: Record<string, unknown> = {}, edges = [wire]) {
    const env = setup([...edges]);
    const flowNode = node("prompt", config);
    env.graph.nodes.push(flowNode);
    const el = env.cards.build(flowNode);
    env.cards.syncWiring(flowNode);
    return { ...env, flowNode, el };
  }

  it("shows the text in a box of its own, its mentions drawn as their files, and never saves it", () => {
    const { cards, deps, flowNode, el } = build();
    expect(hint(el)).toBe("Run the flow to see the prompt");
    cards.showRunResult(ran());
    expect([shown(el), hint(el)]).toEqual([prompt.text, undefined]);
    box(el)?.querySelector<HTMLElement>(".flow-prompt-chip")?.click();
    expect(deps.previewResult).toHaveBeenCalledWith("lib:film/boards/160A.png");
    expect(flowNode.config).toEqual({});
    expect(deps.persistGraph).not.toHaveBeenCalled();
    expect(deps.onLayoutChange).toHaveBeenCalledWith("prompt-1");
  });

  it("copies the text as it arrived with Copy, takes focus, and takes no typing", () => {
    const { cards, el } = build();
    cards.showRunResult(ran());
    const received = box(el) as HTMLElement;
    expect([received.tabIndex, received.getAttribute("aria-readonly"), takesTyping(received)]).toEqual([
      0,
      "true",
      false,
    ]);
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    el.querySelector<HTMLElement>(".flow-node-textbox-copy")?.click();
    vi.unstubAllGlobals();
    expect(writeText).toHaveBeenCalledWith(prompt.text);
  });

  it("stands in for the typed text while wired, which is kept and back once the wire goes", () => {
    const { cards, graph, flowNode, el } = build({ text: "My own words" }, []);
    const field = el.querySelector(".flow-text-field") as HTMLElement;
    const typed = editorOf(el.querySelector(".cm-editor"));
    const output = field.querySelector<HTMLElement>('.handle.source[data-handleid="text"]');
    expect([box(el), field.classList.contains("receives"), output?.dataset.tooltip]).toEqual([
      null,
      false,
      "My own words",
    ]);

    graph.edges.push(wire);
    cards.updateInputWidgetVisibility("prompt-1", "prompt");
    cards.showRunResult(ran());
    expect([field.classList.contains("receives"), output?.dataset.tooltip]).toEqual([true, "text"]);
    expect(shown(el)).toContain("GOAL:");
    expect(flowNode.config).toEqual({ text: "My own words" });

    graph.edges.pop();
    cards.updateInputWidgetVisibility("prompt-1", "prompt");
    expect([box(el), el.querySelector(".flow-node-textbox-header"), thumbs(el)]).toEqual([null, null, []]);
    expect([field.classList.contains("receives"), output?.dataset.tooltip]).toEqual([false, "My own words"]);
    expect(typed.state.doc.toString()).toBe("My own words");
  });

  it("numbers the media as a run hands it on, before the Prompt's own images, with no Remove", async () => {
    const { cards, deps, el } = build({ imagePaths: ["art/keeper.png"] });
    cards.showRunResult(ran());
    // Each kind counts from 1, so the hover says which is meant.
    expect(thumbs(el).map((thumb) => thumb.textContent)).toEqual(["1", "2", "3", "4", "1", "1"]);
    expect(thumbs(el).map((thumb) => thumb.dataset.tooltip)).toEqual([
      "@image_1\nlib:film/boards/160A.png",
      "@image_2\ncast/lina.png",
      "@image_3",
      "@image_4\nart/keeper.png",
      "@video_1\ncast/walk.mp4",
      "@audio_1\ncast/voice.mp3",
    ]);
    const [, lina, generated, own, clip] = thumbs(el);
    lina.click();
    clip.click();
    expect([lina, generated, clip].map((thumb) => thumb.getAttribute("aria-label"))).toEqual([
      "Preview @image_2 · lina",
      "@image_3",
      "Preview @video_1 · walk",
    ]);
    expect(clip.querySelector<HTMLElement>(".flow-media-thumb-icon")?.dataset.kind).toBe("video");
    // One no file holds has nothing to open, so it is no button.
    expect(generated.tagName).toBe("SPAN");
    generated.click();
    contextMenuOn(generated);
    expect(vi.mocked(deps.previewResult).mock.calls).toEqual([["cast/lina.png"], ["cast/walk.mp4"]]);
    expect(deps.menus.openChipMenu).not.toHaveBeenCalled();
    contextMenuOn(lina);
    contextMenuOn(own);
    expect(vi.mocked(deps.menus.openChipMenu).mock.calls.map(([, , target]) => target)).toEqual([
      { file: "cast/lina.png" },
      { file: "art/keeper.png", remove: expect.any(Function) },
    ]);
  });

  it("clears as a run starts, and shows what arrived even when the node then fails", () => {
    const { cards, el } = build();
    cards.showRunResult(ran());
    cards.clearRunState();
    expect([hint(el), thumbs(el)]).toEqual(["Run the flow to see the prompt", []]);
    cards.showRunResult({ outputs: new Map([["refs", { prompt }]]), errors: new Map([["prompt-1", "Too many"]]) });
    expect(shown(el)).toContain("GOAL:");
  });

  it("says so when the prompt brings media and no text", () => {
    const { cards, el } = build();
    const blank = new Map([
      ["refs", { prompt: { ...prompt, text: " " } }],
      ["prompt-1", {}],
    ]);
    cards.showRunResult({ outputs: blank, errors: new Map() });
    expect(hint(el)).toBe("The prompt has no text");
    expect(thumbs(el)).toHaveLength(5);
  });

  // A card drawn again is asked before its wires are synced.
  it("is refreshed on an edit only while its prompt pin is wired", () => {
    const text = { id: "e2", source: "t", sourcePort: "text", target: "prompt-1", targetPort: "text" };
    const { cards, graph } = build({}, [text]);
    expect(cards.refreshes("prompt-1")).toBe(false);
    graph.edges.push(wire);
    expect(cards.refreshes("prompt-1")).toBe(true);
    graph.edges.pop();
    expect(cards.refreshes("prompt-1")).toBe(false);
  });
});

describe("a Text", () => {
  // A tree row's drop, as the tree hands it over: its path, and its kind.
  function dropOn(el: HTMLElement, path: string, kind: "file" | "directory" = "file"): Event {
    noteDragInFlight(path);
    const drop = new Event("drop", { bubbles: true, cancelable: true });
    const data: Record<string, string> = { "text/plain": path, [DRAGGED_ENTRY_TYPE]: kind };
    Object.defineProperties(drop, {
      dataTransfer: { value: { getData: (type: string) => data[type] ?? "", types: Object.keys(data) } },
      clientX: { value: 0 },
      clientY: { value: 0 },
    });
    (el.querySelector(".cm-content") as HTMLElement).dispatchEvent(drop);
    noteDragInFlight(undefined);
    return drop;
  }

  it("is its typed text and one text output on its field's first line, with no images and no error line", () => {
    const { cards, graph } = setup();
    const text = node("text", { text: "Expand {{starter}}" });
    graph.nodes.push(text);
    const el = cards.build(text);
    const outputs = [...el.querySelectorAll<HTMLElement>(".handle.source")];
    expect(outputs.map((handle) => handle.dataset.handleid)).toEqual(["text"]);
    expect(outputs[0]?.closest(".flow-node-outputs")).toBeNull();
    expect(outputs[0]?.parentElement?.parentElement?.classList.contains("flow-text-field")).toBe(true);
    expect(outputs[0]?.dataset.tooltip).toBe("Expand {{starter}}");
    expect(el.querySelector(".handle.target, .flow-prompt-images")).toBeNull();
    expect(el.querySelector(".cm-content")?.textContent).toBe("Expand {{starter}}");
    expect(el.querySelector(".flow-node-result, .flow-node-error")).toBeNull();
  });

  it("offers Expose and Disconnect from its unnamed dot, marking the label the box is tinted from", () => {
    const wire = { id: "e1", source: "text-1", sourcePort: "text", target: "joinText-1", targetPort: "text_1" };
    const { cards, deps, graph } = setup([wire]);
    const text = node("text", { text: "Lina" });
    graph.nodes.push(text);
    const el = cards.build(text);
    const dot = el.querySelector(".flow-text-field .handle.source") as HTMLElement;
    const label = dot.parentElement?.querySelector(".flow-port-label") as HTMLElement;

    contextMenuOn(dot);
    expect(deps.menus.openPinMenu).toHaveBeenLastCalledWith(5, 6, {
      portType: "text",
      edges: [wire],
      field: { exposed: false, onToggle: expect.any(Function), actions: [] },
    });
    lastPinMenu(deps)?.field?.onToggle?.();
    expect(text.exposed).toEqual(["text"]);
    expect(label.classList.contains("exposed")).toBe(true);
    contextMenuOn(dot);
    expect(lastPinMenu(deps)?.field?.exposed).toBe(true);
  });

  it("leaves its box's right-click to the text menu", () => {
    const { cards, deps, graph } = setup();
    const text = node("text", { text: "Lina" });
    graph.nodes.push(text);
    const el = cards.build(text);
    const click = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    (el.querySelector(".cm-content") as HTMLElement).dispatchEvent(click);
    expect(click.defaultPrevented).toBe(false);
    expect(deps.menus.openPinMenu).not.toHaveBeenCalled();
  });

  it("writes an entry dragged from the tree as a link by its path from the root, and asks nothing", () => {
    const { cards, deps, graph } = setup();
    const image = { ...node("text", { text: "Lina" }), id: "text-1" };
    const folder = { ...node("text", { text: "Look in" }), id: "text-2" };
    graph.nodes.push(image, folder);
    const imageEl = cards.build(image);
    const folderEl = cards.build(folder);
    document.body.append(imageEl, folderEl);

    expect(dropOn(imageEl, "world/Lina.png").defaultPrevented).toBe(true);
    expect(image.config.text).toMatch(/^!\[Lina\]\(\/world\/Lina\.png\) Lina$|^Lina !\[Lina\]\(\/world\/Lina\.png\)$/);
    dropOn(folderEl, "world/characters", "directory");
    expect(folder.config.text).toMatch(/\[characters\]\(\/world\/characters\/\)/);
    expect(deps.ensureCapability).not.toHaveBeenCalled();
    imageEl.remove();
    folderEl.remove();
  });
});

describe("a disabled node's card", () => {
  it("is greyed and tagged as built, and marked again as what a run leaves out changes", () => {
    const { cards } = setup();
    const card = cards.build(node("prompt", {}, { mode: "disabled" }));
    expect(card.classList.contains("disabled")).toBe(true);
    expect(card.querySelector(".flow-node-title .flow-node-disabled-tag")?.textContent).toBe("Disabled");

    const fed = cards.build({ ...node("showText"), id: "showText-2" });
    const all = new Map<string, HTMLElement>([
      ["prompt-1", card],
      ["showText-2", fed],
    ]);
    markLeftOut(
      all,
      new Map([
        ["prompt-1", "prompt-1"],
        ["showText-2", "prompt-1"],
      ]),
    );
    expect([card.classList.contains("disabled"), fed.classList.contains("skipped")]).toEqual([true, true]);
    markLeftOut(all, new Map());
    expect([card.classList.contains("disabled"), fed.classList.contains("skipped")]).toEqual([false, false]);
  });

  // It would run nothing, so it can't be pressed.
  it("takes Generate's press away while the node or one feeding it is disabled", () => {
    const { cards } = setup();
    const card = cards.build(node("generateImage"));
    const generate = card.querySelector<HTMLButtonElement>(".flow-generate");
    const all = new Map([["generateImage-1", card]]);
    markLeftOut(all, new Map([["generateImage-1", "prompt-9"]]));
    expect(generate?.disabled).toBe(true);
    markLeftOut(all, new Map());
    expect(generate?.disabled).toBe(false);
  });

  // No failure, so muted, and gone with the next run's clearing.
  it("says why a run skipped a node it feeds, apart from an error", () => {
    const { cards, graph } = setup();
    const disabled = node("generateText", {}, { mode: "disabled", label: "Rewrite" });
    const fed = { ...node("showText"), id: "showText-2" };
    graph.nodes.push(disabled, fed);
    const card = cards.build(fed);
    cards.showRunResult({
      outputs: new Map(),
      errors: new Map(),
      skipped: new Map([["showText-2", "generateText-1"]]),
    });
    const line = card.querySelector(".flow-node-skipped") as HTMLElement;
    expect([line.hidden, line.textContent]).toEqual([false, "Skipped: Rewrite is disabled"]);
    cards.clearRunState();
    expect(line.hidden).toBe(true);
  });
});

describe("the placeholders a card offers", () => {
  const offered = () =>
    [...document.querySelectorAll(".placeholder-suggestions .placeholder-suggestion-text")].map(
      (row) => row.textContent,
    );
  const begin = (field: HTMLInputElement | HTMLTextAreaElement, text: string) => {
    field.value = text;
    field.setSelectionRange(text.length, text.length);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  };

  afterEach(() => {
    for (const list of document.querySelectorAll(".placeholder-suggestions")) list.remove();
  });

  it("offers the dates in a text box a run fills them in, and saves a pick as typing would", () => {
    const { cards, deps } = setup();
    const flowNode = node("writeFolderNote", { folderPath: "shots/" });
    const el = cards.build(flowNode);
    document.body.appendChild(el);
    const name = el.querySelector<HTMLInputElement>(".flow-port-row input.form-input") as HTMLInputElement;
    begin(name, "Shots {{");
    expect(offered()[0]).toBe("{{$date}}");
    name.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    expect(name.value).toBe("Shots {{$date}}");
    expect(flowNode.config.name).toBe("Shots {{$date}}");
    expect(deps.persistGraph).toHaveBeenCalled();
    el.remove();
  });

  it("offers a Select Item's template the fields of its list, once they are read", async () => {
    const { cards, deps, graph } = setup([
      { id: "e", source: "loadTableRows-1", sourcePort: "rows", target: "selectItem-1", targetPort: "list" },
    ]);
    vi.mocked(deps.read).mockResolvedValue({
      kind: "table",
      columns: [{ id: "source", label: "English", type: "text" }],
      rows: [],
    });
    const pick = node("selectItem");
    graph.nodes.push(node("loadTableRows", { tablePath: "memory.table.html" }), pick);
    const card = cards.build(pick);
    document.body.appendChild(card);
    const template = card.querySelector("textarea") as HTMLTextAreaElement;
    begin(template, "{{");
    expect(offered().slice(0, 3)).toEqual(["{{item}}", "{{index}}", "{{$date}}"]);
    await vi.waitFor(() => {
      begin(template, "{{");
      expect(offered().slice(0, 3)).toEqual(["{{source}}", "{{index}}", "{{$date}}"]);
    });
    begin(card.querySelector(".flow-port-row > input") as HTMLInputElement, "{{");
    expect(offered()[0]).toBe("{{$date}}");
    card.remove();
  });

  it("offers them in a Choice's options too", () => {
    const { cards } = setup();
    const choice = cards.build(node("choice"));
    document.body.appendChild(choice);
    begin(choice.querySelector("textarea") as HTMLTextAreaElement, "{{");
    expect(offered()).toContain("{{$date:%Y}}");
    choice.remove();
  });
});

describe("a Match Documents card", () => {
  it("takes its folder by a drag that asks for nothing, and its text in a box", () => {
    const { cards, deps } = setup();
    const flowNode = node("matchDocuments");
    const el = cards.build(flowNode);
    expect(el.querySelector(".flow-node-config")?.textContent).toContain("Drag the folder to match in here");
    const text = el.querySelector<HTMLInputElement>(".flow-port-row .form-input");
    expect(text?.placeholder).toBe("A text that names them");
    expect(deps.ensureCapability).not.toHaveBeenCalled();
  });
});

describe("a Resolve References card", () => {
  const fields = {
    fields: [{ id: "scene", label: "Scene", type: "number" as const }],
    types: [{ id: "due", label: "Due", type: "date" as const }],
    keys: [{ key: "due", list: false }],
  };
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
  const limit = (card: HTMLElement) => card.querySelector('input[aria-label="Limit"]') as HTMLInputElement;
  const variants = (card: HTMLElement) =>
    card.querySelector('[role="switch"][aria-label="Variants"]') as HTMLButtonElement;

  it("includes variants on request, starting with one in source order and keeping an explicit All", async () => {
    const { cards, deps, graph } = setup();
    const refs = node("resolveReferences", { classPath: "cast.class.html" });
    graph.nodes.push(refs);
    vi.mocked(deps.referenceFields).mockResolvedValue(fields);
    const first = cards.build(refs);
    expect(first.querySelector(".flow-class-query")).toBeNull();
    expect(deps.ensureCapability).not.toHaveBeenCalled();
    expect(variants(first).getAttribute("aria-checked")).toBe("false");
    variants(first).click();
    expect(refs.config).toMatchObject({ includeChildren: true, limit: "1" });
    expect(deps.remount).toHaveBeenCalledWith(refs.id);
    const next = cards.build(refs);
    await flush();
    expect(deps.ensureCapability).toHaveBeenCalledWith({ type: "readClass", path: "cast.class.html" });
    expect(deps.referenceFields).toHaveBeenCalledWith(refs.id);
    expect(variants(next).getAttribute("aria-checked")).toBe("true");
    expect(limit(next).parentElement?.textContent).toContain("per entity");
    const sort = next.querySelector('select[aria-label="Sort by"]') as HTMLSelectElement;
    const order = next.querySelector('select[aria-label="Order"]') as HTMLSelectElement;
    expect(sort.selectedOptions[0].textContent).toBe("Source order");
    expect(order.hidden).toBe(true);
    expect(limit(next).value).toBe("1");
    sort.value = "scene";
    sort.dispatchEvent(new Event("change"));
    expect(order.hidden).toBe(false);
    order.value = "desc";
    order.dispatchEvent(new Event("change"));
    limit(next).value = "";
    limit(next).dispatchEvent(new Event("change"));
    expect(refs.config).toMatchObject({ sortBy: "scene", sortOrder: "desc", limit: "" });
    expect(limit(cards.build(refs)).value).toBe("");
  });

  it("keeps every wire when a filter becomes a date's, and the filters when variants are turned off", async () => {
    const { cards, deps, graph } = setup();
    const refs = node("resolveReferences", {
      folderPath: "world/",
      includeChildren: true,
      filters: [{ id: 3, property: "scene", test: "at-most", values: ["160"] }],
    });
    const template = node("text", { text: "{{media}}" });
    graph.nodes.push(refs, template, node("numberToText", {}, { label: "Shot" }));
    const wire = { id: "template", source: template.id, sourcePort: "text", target: refs.id, targetPort: "template" };
    graph.edges.push(wire);
    vi.mocked(deps.referenceFields).mockResolvedValue(fields);
    const card = cards.build(refs);
    document.body.appendChild(card);
    await flush();
    expect(deps.ensureCapability).toHaveBeenCalledWith({ type: "readDocuments", path: "world/" });
    expect(limit(card).value).toBe("1");
    const order = [...card.querySelectorAll<HTMLElement>("[data-handleid]")].map((el) => el.dataset.handleid);
    expect(order).toEqual(["text", "template", "prompt", "media", "notes", "format", "filter_3"]);
    const chip = card.querySelector(".flow-class-filter") as HTMLButtonElement;
    expect(chip.textContent).toBe("Scene is at most 160");
    expect(chip.parentElement?.querySelector<HTMLElement>(".handle")?.dataset.handleid).toBe("filter_3");
    const cutoff = { ...wire, id: "filter", source: "numberToText-1", targetPort: "filter_3" };
    graph.edges.push(cutoff);
    cards.updateSourceDependents(refs.id);
    expect(chip.textContent).toBe("Scene is at most Shot");
    chip.click();
    const property = document.querySelector(".class-popover .class-filter-property") as HTMLInputElement;
    property.value = "due";
    property.dispatchEvent(new Event("input"));
    property.dispatchEvent(new Event("change"));
    await flush();
    document.body.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    document.body.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(graph.edges).toEqual([wire, cutoff]);
    expect(refs.config.filters).toEqual([{ id: 3, property: "due", test: "at-most", values: ["160"] }]);
    expect(refs.config.sortBy).toBeUndefined();
    card.remove();

    Object.assign(refs.config, { sortBy: "due", sortOrder: "desc", limit: "2" });
    const next = cards.build(refs);
    await flush();
    expect(next.querySelector(".flow-class-filter")?.textContent).toBe("due is on or before Shot");
    const { includeChildren: _on, ...kept } = refs.config;
    variants(next).click();
    expect(refs.config).toEqual(kept);
    expect(graph.edges).toEqual([wire]);
    const off = cards.build(refs);
    expect(off.querySelector(".flow-class-query")).toBeNull();
    variants(off).click();
    expect(refs.config).toEqual({ ...kept, includeChildren: true });
  });

  it("offers both optional template pins without variants, the entities' format under their folder or Class", () => {
    const { cards } = setup();
    const card = cards.build(node("resolveReferences", { folderPath: "world/" }));
    const labels = [...card.querySelectorAll<HTMLElement>(".flow-port-row.input > .flow-port-label")];
    expect(labels.map((label) => label.textContent)).toEqual(["text", "template", "format"]);
    expect(labels[1].dataset.tooltip).toContain("{{entities}}");
    expect(labels[2].dataset.tooltip).toContain("{{filename}}");
    const section = labels[2].closest(".flow-reference-section") as HTMLElement;
    expect(section.textContent).toContain("Entities");
    expect(section.querySelector(".flow-node-config ~ .flow-port-row")).not.toBeNull();
    const format = card.querySelector<HTMLInputElement>('[data-config-key="format"] input');
    expect([format?.value, format?.placeholder]).toEqual(["", MEDIA_FORMAT]);
    expect(card.querySelector('textarea, input[type="checkbox"]')).toBeNull();
  });

  it("offers variants only with entities to have them, and never strands variants left on", () => {
    const { cards } = setup();
    expect(variants(cards.build(node("resolveReferences"))).disabled).toBe(true);
    expect(variants(cards.build(node("resolveReferences", { folderPath: "world/" }))).disabled).toBe(false);
    expect(variants(cards.build(node("resolveReferences", { includeChildren: true }))).disabled).toBe(false);
  });

  it("lets nothing on it change in a locked Flow", () => {
    const { cards, deps } = setup();
    deps.fileLocked = () => true;
    const card = cards.build(node("resolveReferences", { folderPath: "world/", includeChildren: true }));
    expect(variants(card).disabled).toBe(true);
    expect(limit(card).readOnly).toBe(true);
  });

  const image = { type: "image", index: 1, label: "@image_1", filename: "hall.png", path: "/hall.png", caption: "" };
  const showRun = (cards: ReturnType<typeof setup>["cards"], id: string, notes: unknown[], media: unknown[]) =>
    cards.showRunResult({
      errors: new Map(),
      outputs: new Map([
        [
          id,
          {
            prompt: { type: "prompt", text: "", images: Array(2).fill(inlineMedia("image/png", "YQ==")) },
            notes: { type: "object", value: notes },
            media: { type: "object", value: media },
          },
        ],
      ]),
    });
  const found = (card: HTMLElement) => [...card.querySelectorAll<HTMLElement>(".flow-reference-found")];
  const summary = (card: HTMLElement) => card.querySelector(".flow-reference-summary") as HTMLElement;

  it("shows each step's media in its own section and clears them without persisting any pictures", () => {
    const { cards, deps } = setup();
    const refs = node("resolveReferences", { folderPath: "world/", includeChildren: true, sortBy: "scene", limit: "" });
    const el = cards.build(refs);
    expect(found(el).map((box) => box.hidden)).toEqual([true, true, true]);
    expect(summary(el).hidden).toBe(true);
    const notes = [
      {
        name: "Lina",
        path: "/Lina.md",
        children: [
          { name: "Walk", path: "/Lina/walk.md", properties: { scene: "150" } },
          { name: "coat", path: "/Lina/coat.png", properties: { scene: "90" } },
        ],
      },
      { name: "Kai", path: "/Kai.md", children: [] },
    ];
    showRun(cards, refs.id, notes, [
      { ...image, name: "", note: "" },
      {
        type: "audio",
        index: 1,
        label: "@audio_1",
        filename: "voice.mp3",
        path: "lib:studio/voice.mp3",
        note: "/Lina.md",
        caption: "Speech",
      },
      {
        type: "video",
        index: 1,
        label: "@video_1",
        filename: "walk.mp4",
        path: "/Lina/walk.mp4",
        note: "/Lina/walk.md",
        caption: "Walk",
      },
      {
        type: "image",
        index: 2,
        label: "@image_2",
        filename: "coat.png",
        path: "/Lina/coat.png",
        note: "/Lina/coat.png",
        caption: "",
      },
    ]);
    const thumbs = found(el).map((box) => [...box.querySelectorAll<HTMLButtonElement>(".flow-media-thumb")]);
    expect(thumbs.map((buttons) => buttons.map((button) => button.dataset.tooltip))).toEqual([
      ["@image_1 · hall.png"],
      ["@audio_1 · voice.mp3\nLina\nSpeech"],
      ["@video_1 · walk.mp4\nLina › Walk (Scene 150)\nWalk", "@image_2 · coat.png\nLina › coat (Scene 90)"],
    ]);
    expect(summary(el).textContent).toBe("2 entities · 2 variants · 4 media files");
    const buttons = thumbs.flat();
    expect(buttons.map((button) => button.querySelector<HTMLElement>(".flow-media-thumb-icon")?.dataset.kind)).toEqual([
      undefined,
      "audio",
      "video",
      undefined,
    ]);
    expect(buttons.map((button) => button.textContent)).toEqual(["1", "1", "1", "2"]);
    expect(buttons[0].querySelector("img")).not.toBeNull();
    expect(buttons[0].getAttribute("aria-label")).toBe("Preview @image_1 · hall.png");
    for (const button of buttons) button.click();
    expect(vi.mocked(deps.previewResult).mock.calls).toEqual([
      ["hall.png"],
      ["lib:studio/voice.mp3"],
      ["Lina/walk.mp4"],
      ["Lina/coat.png"],
    ]);
    cards.clearRunState();
    expect(el.querySelector("img")).toBeNull();
    expect(found(el).every((box) => box.hidden)).toBe(true);
    expect(summary(el).hidden).toBe(true);
    expect(deps.persistGraph).not.toHaveBeenCalled();
  });

  it("says why a section found nothing, and counts only the steps that are on", () => {
    const { cards } = setup();
    const refs = node("resolveReferences", { folderPath: "world/", includeChildren: true });
    const lines = (card: HTMLElement) => found(card).map((box) => (box.hidden ? null : box.textContent));
    const card = cards.build(refs);
    showRun(cards, refs.id, [], []);
    expect(lines(card)).toEqual([null, "No name in the text matches", null]);
    expect(summary(card).textContent).toBe("0 entities · 0 variants · 0 media files");
    const lina = { name: "Lina", path: "/Lina.md", children: [] as unknown[] };
    showRun(cards, refs.id, [lina], []);
    expect(lines(card)).toEqual([null, null, "No file in an entity’s folder matches"]);
    // Its variant shows a picture the entity's own note has attached.
    showRun(
      cards,
      refs.id,
      [{ ...lina, children: [{ name: "Walk", path: "/Lina/walk.md", properties: {} }] }],
      [{ ...image, name: "Lina", note: "/Lina.md" }],
    );
    expect(lines(card)).toEqual([null, "1", "No new media in the files that match"]);
    expect(summary(card).textContent).toBe("1 entity · 1 variant · 1 media file");

    const plain = node("resolveReferences");
    const bare = cards.build(plain);
    showRun(cards, plain.id, [], [{ ...image, name: "", note: "" }]);
    expect(lines(bare)).toEqual(["1", null]);
    expect(summary(bare).textContent).toBe("1 media file");
  });
});

describe("a node's color", () => {
  const color = (el: HTMLElement) => el.style.getPropertyValue("--node-color");
  const firstSwatch = () => document.querySelector<HTMLButtonElement>(".color-picker-swatch") as HTMLButtonElement;
  const openColor = (deps: NodeCardDeps, el: HTMLElement) => {
    contextMenuOn(el.querySelector(".flow-node-title") as Element);
    ((deps.menus.openNodeMenu as ReturnType<typeof vi.fn>).mock.calls[0][4] as () => void)();
  };
  afterEach(() => {
    document.body.replaceChildren();
  });

  it("is its default with none of its own: the Table kind's on a node naming a Table, AI's violet, the number pin's on a node handing on only numbers, none for the rest", () => {
    const { cards } = setup();
    expect(color(cards.build(node("generateImage", { outputFolderPath: "art" })))).toBe("var(--type-prompt)");
    for (const type of ["loadRow", "loadRandomRow", "loadTableRows", "makeObject", "addRow", "updateRow"]) {
      const el = cards.build(node(type));
      expect(color(el)).toBe("var(--kind-table)");
      expect(el.classList.contains("tinted")).toBe(true);
    }
    for (const type of ["int", "mathExpression"]) {
      const el = cards.build(node(type));
      expect(color(el)).toBe("var(--type-number)");
      expect(el.classList.contains("tinted")).toBe(true);
    }
    for (const plain of [
      node("loadImage"),
      node("loadFolderImage"),
      node("loadVideo"),
      node("applet"),
      node("prompt", { text: "" }),
      node("numberToText"),
      node("getField"),
    ]) {
      const el = cards.build(plain);
      expect(color(el)).toBe("");
      expect(el.classList.contains("tinted")).toBe(false);
    }
  });

  it("is its own when it has one, whatever its category", () => {
    const { cards } = setup();
    const el = cards.build(node("loadVideo", {}, { color: "#0db14c" }));
    expect(color(el)).toBe("#0db14c");
    expect(el.classList.contains("tinted")).toBe(true);
  });

  it("clears the Button editor's fill and contrasting ink when its node color is reset", () => {
    const { cards, deps } = setup();
    const card = cards.build(node("button", {}, { color: "#0189d2" }));
    const editor = card.querySelector(".flow-button-editor") as HTMLElement;
    expect(color(editor)).toBe("#0189d2");
    expect(editor.style.color).not.toBe("");
    openColor(deps, card);
    firstSwatch().click();
    expect(color(editor)).toBe("");
    expect(editor.style.color).toBe("");
    expect(editor.classList.contains("colored")).toBe(false);
  });

  it("goes back to its category's from the picker's Default swatch, saving none of its own", () => {
    const { cards, deps } = setup();
    const flowNode = node("generateImage", { outputFolderPath: "art" }, { color: "#0db14c" });
    const el = cards.build(flowNode);
    document.body.append(el);
    openColor(deps, el);
    expect(firstSwatch().getAttribute("aria-label")).toBe("Default");
    expect(firstSwatch().style.getPropertyValue("--swatch")).toBe("var(--type-prompt)");
    firstSwatch().click();
    expect(flowNode.color).toBeUndefined();
    expect(color(el)).toBe("var(--type-prompt)");
    expect(el.classList.contains("tinted")).toBe(true);
    expect(deps.persistGraph).toHaveBeenCalled();
  });

  it("clears to plain from No color on a node whose category has no color", () => {
    const { cards, deps } = setup();
    const flowNode = node("loadImage", {}, { color: "#0db14c" });
    const el = cards.build(flowNode);
    document.body.append(el);
    openColor(deps, el);
    expect(firstSwatch().getAttribute("aria-label")).toBe("No color");
    firstSwatch().click();
    expect(flowNode.color).toBeUndefined();
    expect(color(el)).toBe("");
    expect(el.classList.contains("tinted")).toBe(false);
  });
});

// What a card hiding its unused pins keeps: a wire, a required pin, an
// exposed field, and a field off a new node's value.
describe("a card hiding its unused pins", () => {
  const rowOf = (card: HTMLElement, portId: string, side: "target" | "source" = "target") =>
    (card.querySelector(`.handle.${side}[data-handleid="${portId}"]`) as HTMLElement).closest(
      ".flow-port-row",
    ) as HTMLElement;
  const unused = (el: Element) => el.classList.contains("unused");
  const wire = (target: string, targetPort: string): FlowEdgeInstance => ({
    id: `e-${target}-${targetPort}`,
    source: "prompt-9",
    sourcePort: "text",
    target,
    targetPort,
  });

  it("marks unwired outputs and optional pins, never a wired, required or exposed one", () => {
    const { cards } = setup([wire("generateText-1", "context")]);
    const wired = cards.build(node("generateText", {}, { exposed: ["text"] }));
    expect(unused(rowOf(wired, "prompt"))).toBe(false);
    expect(unused(rowOf(wired, "context"))).toBe(false);
    expect(unused(rowOf(wired, "text", "source"))).toBe(false);
    const bare = cards.build({ ...node("generateText"), id: "generateText-2" });
    expect(unused(rowOf(bare, "context"))).toBe(true);
    expect(unused(rowOf(bare, "text", "source"))).toBe(true);
    const shown = cards.build(node("showText"));
    expect(unused(rowOf(shown, "text"))).toBe(false);
  });

  it("marks a field only while it holds a new node's value, a model's with its effort", () => {
    const { cards } = setup();
    const video = cards.build(
      node("generateVideo", { aspect_ratio: "1:1", resolution: "720p", duration: "3", prefix: "{{$date:%y%m%d}}" }),
    );
    expect(["model", "aspect_ratio", "resolution", "duration", "prefix"].map((id) => unused(rowOf(video, id)))).toEqual(
      [true, true, false, true, true],
    );
    const join = cards.build(
      node("joinText", { text_1: "", text_2: "draft", text_3: "", textSlots: [3], separator: " / " }),
    );
    expect(["text_1", "text_2", "text_3", "separator"].map((id) => unused(rowOf(join, id)))).toEqual([
      true,
      false,
      true,
      false,
    ]);
    const text = cards.build(node("generateText", { effort: "high" }));
    expect(unused(rowOf(text, "model"))).toBe(false);
  });

  it("keeps an unwired selection pin while Required beside it is on or exposed", () => {
    const { cards } = setup();
    const flowNode = node("button", { requireSelection: "true" }, { unusedPinsHidden: true });
    const card = cards.build(flowNode);
    const row = rowOf(card, "selection", "source");
    expect(unused(row)).toBe(false);
    expect(unused(rowOf(card, "raw", "source"))).toBe(true);
    const box = row.querySelector('[data-config-key="requireSelection"] input') as HTMLInputElement;
    box.checked = false;
    box.dispatchEvent(new Event("change"));
    expect(unused(row)).toBe(true);
    const exposed = cards.build({ ...node("currentDocument", {}, { exposed: ["requireSelection"] }), id: "cd-2" });
    expect(unused(rowOf(exposed, "selection", "source"))).toBe(false);
  });

  it("takes a group whose every row goes, and a + adding pins that would go", () => {
    const { cards } = setup();
    const settings = (card: HTMLElement) => card.querySelector(".flow-model-settings") as HTMLElement;
    expect(unused(settings(cards.build(node("generateVideo"))))).toBe(true);
    const folded = cards.build({ ...node("generateVideo", {}, { settingsFolded: true }), id: "generateVideo-2" });
    expect(unused(settings(folded))).toBe(false);
    const set = cards.build({ ...node("generateVideo", { resolution: "720p" }), id: "generateVideo-3" });
    expect(unused(settings(set))).toBe(false);
    const add = (card: HTMLElement) => card.querySelector(".flow-add-variable-row") as HTMLElement;
    expect(unused(add(cards.build(node("generateText"))))).toBe(true);
    expect(unused(add(cards.build(node("templateVariables"))))).toBe(false);
  });

  it("takes a path pin alone, leaving the file beside it", () => {
    const { cards } = setup();
    const card = cards.build(node("loadNote", { notePath: "space:notes/a.md" }));
    const pin = card.querySelector('.handle.target[data-handleid="path"]') as HTMLElement;
    expect(unused(pin)).toBe(true);
    expect(unused(pin.closest(".flow-path-row") as HTMLElement)).toBe(false);
  });

  it("counts what it hides in its title while its node hides them, a click there showing them", () => {
    const { cards, deps } = setup();
    const flowNode = node("showText", {}, { unusedPinsHidden: true });
    const card = cards.build(flowNode);
    const count = card.querySelector(".flow-node-title .flow-node-unused-count") as HTMLButtonElement;
    expect(card.classList.contains("unused-pins-hidden")).toBe(true);
    expect([count.hidden, count.textContent, count.dataset.tooltip]).toEqual([
      false,
      "1",
      "1 unused pin hidden. Click to show it.",
    ]);
    count.click();
    expect(deps.menus.toggleUnusedPins).toHaveBeenCalledWith("showText-1");

    delete flowNode.unusedPinsHidden;
    cards.syncUnusedPins("showText-1");
    expect(card.classList.contains("unused-pins-hidden")).toBe(false);
    expect(count.hidden).toBe(true);
    expect(deps.onLayoutChange).toHaveBeenCalledWith("showText-1");
  });

  it("marks again as wires and values change, measuring the card while it hides them", () => {
    const { cards, deps, graph } = setup();
    const flowNode = node(
      "joinText",
      { text_1: "", text_2: "draft", text_3: "", textSlots: [3], separator: "" },
      { unusedPinsHidden: true },
    );
    const card = cards.build(flowNode);
    graph.edges.push(wire("joinText-1", "text_1"));
    cards.updateInputWidgetVisibility("joinText-1", "text_1");
    expect(unused(rowOf(card, "text_1"))).toBe(false);
    expect(deps.onLayoutChange).toHaveBeenCalledTimes(1);

    const field = rowOf(card, "text_2").querySelector("input") as HTMLInputElement;
    field.value = "";
    field.dispatchEvent(new Event("input", { bubbles: true }));
    expect(flowNode.config.text_2).toBe("");
    expect(unused(rowOf(card, "text_2"))).toBe(true);
    expect(card.querySelector(".flow-node-unused-count")?.textContent).toBe("5");
  });

  // A field being edited stays until focus leaves it, so the card is measured then.
  it("measures the card once focus has left one of its fields", async () => {
    const { cards, deps } = setup();
    const card = cards.build(node("joinText", {}, { unusedPinsHidden: true }));
    card.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    expect(deps.onLayoutChange).not.toHaveBeenCalled();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(deps.onLayoutChange).toHaveBeenCalledWith("joinText-1");
  });
});

describe("a Load Class card", () => {
  const answer = {
    rows: [{ scene: "145", "file.name": "frostbite", "file.path": "/characters/Lina/frostbite.md" }],
    matched: 2,
    fields: [{ id: "scene", label: "Scene", type: "text" as const }],
    types: [{ id: "due", label: "due", type: "date" as const }],
    keys: [{ key: "scene", list: false }],
  };
  const config = () => ({
    classPath: "world.class.html",
    filters: [
      { id: 1, property: "file.folder", test: "within", values: ["characters/Lina"] },
      { id: 3, property: "scene", test: "at-most", values: [] },
    ],
    sortBy: "scene",
    sortOrder: "desc",
    limit: "1",
  });
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

  it("reads its query through the grant, a chip per line beside its pin, and says what it keeps", async () => {
    const { cards, deps, graph } = setup([
      { id: "e1", source: "text-1", sourcePort: "text", target: "loadClass-1", targetPort: "filter_3" },
    ]);
    vi.mocked(deps.classRows).mockResolvedValue(answer);
    const flowNode = node("loadClass", config());
    graph.nodes.push({ ...node("text"), label: "Scene" }, flowNode);
    const el = cards.build(flowNode);
    document.body.appendChild(el);
    await flush();
    expect(deps.ensureCapability).toHaveBeenCalledWith({ type: "readClass", path: "world.class.html" }, false);
    expect(deps.classRows).toHaveBeenCalledWith("world.class.html", {
      filters: [{ property: "file.folder", test: "within", values: ["characters/Lina"] }],
      sort: { property: "scene", order: "desc" },
      limit: 1,
    });
    const chips = [...el.querySelectorAll<HTMLElement>(".flow-class-filter")];
    expect(chips.map((chip) => chip.textContent)).toEqual([
      "Folder is within characters/Lina",
      "Scene is at most Scene",
    ]);
    expect(chips.map((chip) => chip.parentElement?.querySelector<HTMLElement>(".handle")?.dataset.handleid)).toEqual([
      "filter_1",
      "filter_3",
    ]);
    const rows = [...(el.querySelector(".flow-class-query")?.children ?? [])];
    expect(rows.map((row) => row.querySelector(".flow-config-label")?.textContent ?? row.className)).toEqual([
      "flow-class-filters",
      "Sort",
      "Limit",
      expect.stringContaining("flow-node-detail"),
    ]);
    expect(el.querySelector(".flow-class-filters")?.lastElementChild?.textContent).toBe("+ Add filter");
    expect(el.querySelector(".flow-node-detail")?.textContent).toBe("1 of 2 items · frostbite");
    expect((el.querySelector('select[aria-label="Sort by"]') as HTMLSelectElement).value).toBe("scene");
    expect((el.querySelector('input[aria-label="Limit"]') as HTMLInputElement).value).toBe("1");
    el.remove();
  });

  // A Load Class with one line, "Scene is at most", wired from `source`.
  const wiredFrom = async (source: FlowNodeInstance, sourcePort: string, test = "at-most") => {
    const wire = { id: "e1", source: source.id, sourcePort, target: "loadClass-1", targetPort: "filter_3" };
    const made = setup([wire]);
    vi.mocked(made.deps.classRows).mockResolvedValue(answer);
    vi.mocked(made.deps.read).mockResolvedValue({
      kind: "table",
      columns: [{ id: "scene_no", label: "Scene number", type: "text" }],
      rows: [{ id: "r1", values: { scene_no: "145" } }],
    } as never);
    const flowNode = node("loadClass", { ...config(), filters: [{ id: 3, property: "scene", test, values: [] }] });
    made.graph.nodes.push(source, flowNode);
    const el = made.cards.build(flowNode);
    const chip = el.querySelector(".flow-class-filter") as HTMLButtonElement;
    await flush();
    return { ...made, el, chip };
  };

  it.each([
    [
      "the name given a For Each End value",
      node("forEachEnd", { value2Name: "scene number", value2Collect: "last" }),
      "list_2",
      "scene number",
    ],
    [
      "the node, for a For Each End value with no name",
      node("forEachEnd", { value2Collect: "last" }),
      "list_2",
      "For Each End",
    ],
    ["the pin, of a node with several", node("loadNote", {}, { label: "Shot" }), "title", "title"],
    ["the node, when it has one pin", node("text", {}, { label: "Shot" }), "text", "Shot"],
    ["the node, for a Prompt's text", node("prompt", {}, { label: "Shot" }), "text", "Shot"],
    ["the node, for a Generate Text's text", node("generateText", {}, { label: "Shot" }), "text", "Shot"],
  ])("names a wired filter's value by %s", async (_by, source, port, name) => {
    const { chip } = await wiredFrom(source, port);
    expect(chip.textContent).toBe(`Scene is at most ${name}`);
    expect([...chip.children].map((part) => [part.className, part.textContent])).toEqual([
      ["class-rule-property", "Scene"],
      ["class-rule-test", "is at most"],
      ["class-rule-value", name],
    ]);
  });

  it.each([
    ["a Load Row's pick", node("loadRow", { tablePath: "t.table.html" }), "selected"],
    ["a Load Random Row's pick", node("loadRandomRow", { tablePath: "t.table.html" }), "selected"],
  ])("names %s by the column its pin shows", async (_what, source, port) => {
    const { cards, chip } = await wiredFrom(source, port);
    expect(chip.textContent).toBe("Scene is at most selected");
    cards.build(source);
    await flush();
    expect(chip.textContent).toBe("Scene is at most Scene number");
  });

  it("names a Get Field's field by its column, and follows another pick", async () => {
    const source = node("getField", { field1Key: "scene_no" });
    const { cards, graph, chip } = await wiredFrom(source, "field_1");
    expect(chip.textContent).toBe("Scene is at most scene_no");
    graph.nodes.push(node("loadRow", { tablePath: "t.table.html" }));
    graph.edges.push({ id: "e2", source: "loadRow-1", sourcePort: "row", target: source.id, targetPort: "object" });
    const card = cards.build(source);
    await flush();
    expect(chip.textContent).toBe("Scene is at most Scene number");
    const select = card.querySelector(".flow-field-key select") as HTMLSelectElement;
    select.value = "";
    select.append(Object.assign(document.createElement("option"), { value: "act" }));
    select.value = "act";
    select.dispatchEvent(new Event("change"));
    expect(chip.textContent).toBe("Scene is at most act");
  });

  it("follows a For Each End value's name as it is typed, and a node's once it is renamed", async () => {
    const source = node("forEachEnd", { value1Name: "scene", value1Collect: "last" });
    const { cards, deps, chip } = await wiredFrom(source, "list_1");
    const card = cards.build(source);
    document.body.appendChild(card);
    const field = card.querySelector(".flow-variable-name-input") as HTMLInputElement;
    const type = (value: string) => {
      field.value = value;
      field.dispatchEvent(new Event("input"));
    };
    type("scene number");
    expect(chip.textContent).toBe("Scene is at most scene number");
    type("");
    expect(chip.textContent).toBe("Scene is at most For Each End");

    contextMenuOn(card.querySelector(".flow-node-title") as HTMLElement);
    const startRename = vi.mocked(deps.menus.openNodeMenu).mock.calls[0][3] as () => void;
    startRename();
    const title = card.querySelector(".flow-node-name-input") as HTMLInputElement;
    title.value = "Shots";
    title.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    expect(chip.textContent).toBe("Scene is at most Shots");
    card.remove();
  });

  it("says where a wired value is from in the filter editor, and leaves it off a test that takes none", async () => {
    const source = () => node("forEachEnd", { value1Name: "scene number", value1Collect: "last" });
    const { el, chip } = await wiredFrom(source(), "list_1");
    document.body.appendChild(el);
    chip.click();
    const values = document.querySelector(".class-popover .class-filter-values") as HTMLInputElement;
    expect(values.value).toBe("from scene number");
    expect(values.readOnly).toBe(true);
    await flush();
    document.body.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    document.body.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    el.remove();

    expect((await wiredFrom(source(), "list_1", "empty")).chip.textContent).toBe("Scene is empty");
  });

  it("adds a line in the filter editor, and draws the card again on closing", async () => {
    const { cards, deps, graph } = setup();
    vi.mocked(deps.classRows).mockResolvedValue(answer);
    const flowNode = node("loadClass", { classPath: "world.class.html" });
    graph.nodes.push(flowNode);
    const el = cards.build(flowNode);
    document.body.appendChild(el);
    await flush();
    (el.querySelector(".flow-class-add") as HTMLButtonElement).click();
    const line = document.querySelector(".class-popover .class-filter-line") as HTMLElement;
    const property = line.querySelector(".class-filter-property") as HTMLInputElement;
    const test = line.querySelector("select") as HTMLSelectElement;
    const values = line.querySelector(".class-filter-values") as HTMLInputElement;
    property.value = "due";
    property.dispatchEvent(new Event("input"));
    property.dispatchEvent(new Event("change"));
    test.value = "below";
    test.dispatchEvent(new Event("change"));
    expect(test.selectedOptions[0]?.textContent).toBe("is before");
    values.value = "2026-12-12";
    values.dispatchEvent(new Event("change"));
    expect(flowNode.config.filters).toEqual([{ id: 1, property: "due", test: "below", values: ["2026-12-12"] }]);
    // A click outside closes it, once it is armed.
    await flush();
    document.body.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    document.body.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(document.querySelector(".class-popover")).toBeNull();
    expect(deps.remount).toHaveBeenCalledWith("loadClass-1");
    el.remove();
  });
});

// What the graph gets wrong on a node, before any run (flowProblems.ts).
describe("a card's foot", () => {
  const foot = (el: HTMLElement) => el.querySelector<HTMLElement>(".flow-node-content > :last-child") as HTMLElement;
  const loop = "Its wires lead back into it, so a run never starts it.";
  // A Show Text wired into itself: a loop, and, by `into`, a missing pin.
  const looped = (into: string) =>
    setup([{ id: "e", source: "showText-1", sourcePort: "text", target: "showText-1", targetPort: into }]);

  it("says a problem in amber, a run's failure over it in red, and the problem again once the run is cleared", () => {
    const { cards, graph } = looped("text");
    const show = node("showText");
    graph.nodes.push(show);
    const el = cards.build(show);

    expect(cards.showProblems()).toEqual(["showText-1"]);
    expect(foot(el).hidden).toBe(false);
    expect(foot(el).querySelector(".inline-warning")?.textContent).toBe(loop);
    expect(cards.showProblems()).toEqual([]);

    cards.showRunResult({ outputs: new Map(), errors: new Map([["showText-1", "it failed"]]) });
    expect(foot(el).querySelector(".inline-warning")).toBeNull();
    expect(foot(el).querySelector(".inline-error")?.textContent).toBe("it failed");

    cards.clearRunState();
    expect(foot(el).querySelector(".inline-warning")?.textContent).toBe(loop);

    graph.edges.length = 0;
    expect(cards.showProblems()).toEqual(["showText-1"]);
    expect(foot(el).hidden).toBe(true);
  });

  // A missing pin has its own red row, and a problem found before the card
  // is built shows once it is.
  it("leaves a missing pin to its row, and shows what came before the card", () => {
    const { cards, graph } = looped("txt");
    const show = node("showText");
    graph.nodes.push(show);
    cards.showProblems();
    expect(foot(cards.build(show)).textContent).toBe(loop);
  });
});
