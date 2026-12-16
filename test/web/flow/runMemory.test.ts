// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import type { PortValue } from "../../../src/protocol/flowExecutors.ts";
import type { RunResult } from "../../../src/protocol/flowRuntime.ts";
import { createRunMemory } from "../../../web/flow/runMemory.ts";

const text = (value: string): Record<string, PortValue> => ({ text: { type: "text", value } });

// A run's result: each entry is a node id, its text output and, for a node
// that reuses on request, its fingerprint.
function ran(entries: Array<[string, string, string?]>): RunResult {
  return {
    outputs: new Map(entries.map(([id, value]) => [id, text(value)])),
    errors: new Map(),
    reasons: new Map(),
    needs: new Map(),
    fingerprints: new Map(entries.flatMap(([id, , fingerprint]) => (fingerprint ? [[id, fingerprint]] : []))),
    skipped: new Map(),
  };
}

describe("runMemory", () => {
  // A zone's node gives one result per item; a repeat of any item finds its own.
  it("recalls each item of a For Each zone by its own fingerprint", () => {
    const memoryOf = createRunMemory(() => "");
    const item = (value: string, fingerprint: string) => ({
      outputs: new Map([["gen-1", text(value)]]),
      errors: new Map(),
      reasons: new Map(),
      fingerprints: new Map([["gen-1", fingerprint]]),
      done: true,
    });
    memoryOf("a.flow.html").record({
      ...ran([["gen-1", "second", "fp2"]]),
      zones: new Map([["each", { items: [item("first", "fp1"), item("second", "fp2")], stopped: false }]]),
    });
    const memory = memoryOf("a.flow.html");
    expect(memory.recall("gen-1", "fp1")).toEqual(text("first"));
    expect(memory.recall("gen-1", "fp2")).toEqual(text("second"));
    expect(memory.recall("gen-1", "fp3")).toBeUndefined();
  });

  it("recalls a node's outputs only under the fingerprint they answer", () => {
    const memoryOf = createRunMemory(() => "");
    memoryOf("a.flow.html").record(ran([["gen-1", "kept", "fp1"]]));
    const memory = memoryOf("a.flow.html");
    expect(memory.recall("gen-1", "fp1")).toEqual(text("kept"));
    expect(memory.recall("gen-1", "fp2")).toBeUndefined();
  });

  // Node ids repeat across Flows, and one view shows every Flow its group opens.
  it("keeps each Flow's memory apart", () => {
    const memoryOf = createRunMemory(() => "");
    memoryOf("a.flow.html").record(ran([["gen-1", "from a", "fp"]]));
    expect(memoryOf("b.flow.html").recall("gen-1", "fp")).toBeUndefined();
    expect(memoryOf("b.flow.html").outputs("gen-1")).toBeUndefined();
  });

  // A blank model falls back to the default, so a new default is a new input.
  it("recalls nothing recorded under another default model", () => {
    let defaultModel = "anthropic/one";
    const memoryOf = createRunMemory(() => defaultModel);
    memoryOf("a.flow.html").record(ran([["gen-1", "kept", "fp"]]));
    defaultModel = "anthropic/two";
    expect(memoryOf("a.flow.html").recall("gen-1", "fp")).toBeUndefined();
  });

  it("gives back each node's last outputs, fingerprinted or not", () => {
    const memoryOf = createRunMemory(() => "");
    memoryOf("a.flow.html").record(
      ran([
        ["prompt-1", "p"],
        ["gen-1", "g", "fp"],
      ]),
    );
    const memory = memoryOf("a.flow.html");
    expect([memory.outputs("prompt-1"), memory.outputs("gen-1")]).toEqual([text("p"), text("g")]);
  });

  // Else a Generate in the zone would send the old item, read before the
  // list emptied, without reading the list again.
  it("forgets a For Each's item once a run reaches its zone with no items", () => {
    const memoryOf = createRunMemory(() => "");
    memoryOf("a.flow.html").record(ran([["each", "row B"]]));
    memoryOf("a.flow.html").record({ ...ran([]), zones: new Map([["each", { items: [], stopped: false }]]) });
    expect(memoryOf("a.flow.html").outputs("each")).toBeUndefined();
  });

  // A Generate in a For Each zone hands back the For Each it was given, with
  // no fingerprint; a stored one has to survive, or a held result would
  // never match again.
  it("keeps a given node's entry when the run hands its outputs back", () => {
    const memoryOf = createRunMemory(() => "");
    memoryOf("a.flow.html").record(ran([["gen-1", "kept", "fp"]]));
    const memory = memoryOf("a.flow.html");
    const given = new Map([["gen-1", text("kept")]]);
    memory.record(
      ran([
        ["gen-1", "kept"],
        ["image-1", "new"],
      ]),
      given,
    );
    expect(memoryOf("a.flow.html").recall("gen-1", "fp")).toEqual(text("kept"));
  });
});
