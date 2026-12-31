import { describe, expect, it } from "vitest";
import { FLOW_NODE_REGISTRY } from "../../../src/protocol/flowNodes.ts";
import type { FlowNodeInstance } from "../../../src/protocol/types.ts";
import { nodeText } from "../../../web/flow/nodeText.ts";

const textOf = (type: string, config: Record<string, unknown> = {}, rest: Partial<FlowNodeInstance> = {}) =>
  nodeText({ id: "n", type, position: { x: 0, y: 0 }, config, ...rest } as FlowNodeInstance, (kind, ref) =>
    ref === "studio/fast" ? "Studio Fast" : `${kind} ${ref}`,
  );

describe("what a list says of a node", () => {
  it("names a node as its card does, and a Button by what its button says", () => {
    expect(textOf("generateText")).toMatchObject({ name: "Generate Text (AI)", type: "Generate Text (AI)" });
    expect(textOf("generateText", {}, { label: "  Draft " })).toMatchObject({
      name: "Draft",
      type: "Generate Text (AI)",
    });
    expect(textOf("button", {}, { buttonLabel: "Tighten" })).toEqual({ name: "Tighten", type: "Button", content: "" });
    // Renamed as well, both words find it.
    expect(textOf("button", {}, { label: "Step 1", buttonLabel: "Tighten" })).toMatchObject({
      name: "Step 1",
      content: "Tighten",
    });
  });

  it("tells what is typed on one line, with its description last", () => {
    expect(textOf("text", { text: " Two\n\n  lines\tof it " }, { description: "Why it is here" }).content).toBe(
      "Two lines of it · Why it is here",
    );
    expect(textOf("int", { value: 0, control: "fixed" }).content).toBe("0");
    expect(textOf("loadNote", { notePath: "notes/a.md" }).content).toBe("notes/a.md");
    expect(textOf("choice", { options: ["Day", "Night"], text: "Night" }).content).toContain("Day");
  });

  it("gives a model the name its picker shows, and a pick the words its control does", () => {
    expect(textOf("generateText", { model: "studio/fast" }).content).toBe("Studio Fast");
    expect(textOf("generateImage", { model: "studio/other", aspect_ratio: "16:9" }).content).toBe(
      "image studio/other · 16:9",
    );
    expect(textOf("saveImage", { name: "shot", folderPath: "stills", ifNameTaken: "increment" }).content).toBe(
      "shot · Auto-increment · stills",
    );
  });

  it("tells what a Load Class looks for", () => {
    const filters = [{ id: 1, property: "status", test: "is", values: ["draft", "final"] }];
    expect(
      textOf("loadClass", { classPath: "scenes.class.md", filters, sortBy: "date", sortOrder: "desc" }).content,
    ).toBe("scenes.class.md · status · draft · final · date");
  });

  it("leaves out what the editor keeps by itself, a switch, and what a file or an Applet gave", () => {
    expect(
      textOf("updateRow", { tablePath: "a.table.html", onlyUnchanged: true, values: { title: "New" } }).content,
    ).toBe("a.table.html · New");
    expect(textOf("applet", { appletPath: "a.applet.html", appletHash: "abc", state: { note: "kept" } }).content).toBe(
      "a.applet.html",
    );
    expect(textOf("forEachEnd", { forEach: "for-each-1" }).content).toBe("");
    expect(textOf("toggleText", { true: "true", on_true: "Yes" }).content).toBe("Yes");
  });

  it("reads every node type a file may hold, a type it doesn't know too", () => {
    for (const type of Object.keys(FLOW_NODE_REGISTRY)) {
      expect(textOf(type).name).not.toBe("");
      expect(textOf(type, { filters: "x", values: null, modelSettings: 3, slots: [1, null] }).content).toBeTypeOf(
        "string",
      );
    }
    expect(textOf("fromLater", { prompt: "A red door" })).toEqual({
      name: "fromLater",
      type: "fromLater",
      content: "A red door",
    });
  });
});
