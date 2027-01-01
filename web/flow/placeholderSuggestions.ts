// The suggester for text a Flow's run fills: once `{{` is typed, the
// placeholders that box's run fills, each with what it gives now or where
// it comes from, and in a Prompt, once `@` is, its images and a wired
// prompt's, or the image pins of the Generate nodes its text reaches. A box
// offers only what its run fills, so nothing picked is left as written.
//
// A text box and a Prompt's editor share the list and its keys; only how
// each reads the text before its caret and writes a pick differs.

import { Prec } from "@codemirror/state";
import { type EditorView, keymap, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import { pictureSource } from "../../src/protocol/adjustmentNodes.ts";
import { DATE_OFFERS, fillDates, placeholderNames, readClock } from "../../src/protocol/datePlaceholders.ts";
import { nodeLabel } from "../../src/protocol/flowInputs.ts";
import {
  FLOW_NODE_REGISTRY,
  IMAGE_REFERENCE_SLOTS,
  nodePorts,
  promptImagePaths,
  TEMPLATE_VARIABLE_SLOTS,
} from "../../src/protocol/flowNodes.ts";
import { slotNumbers } from "../../src/protocol/flowSlots.ts";
import { promptImageName } from "../../src/protocol/promptImages.ts";
import { RESOLVE_REFERENCES_NODE_TYPE } from "../../src/protocol/resolveReferencesNode.ts";
import type { FlowGraph, FlowNodeInstance } from "../../src/protocol/types.ts";
import { createSuggestionList, type SuggestionAnchor, type SuggestionRow } from "../lib/suggestionList.ts";
import type { SourceKey } from "./pickers.ts";

/** What a pick writes, and the line beside it in the list. */
export interface PlaceholderChoice {
  text: string;
  detail: string;
}

/** The date placeholders, each beside what it gives at `now`. */
export function dateChoices(now: Date): PlaceholderChoice[] {
  const reading = readClock(now);
  return DATE_OFFERS.map((text) => ({ text, detail: fillDates(text, reading) }));
}

// Template Variables passes unknown placeholders through. A value wired to
// one of its slots, however, supplies data rather than the template.
function* textTargets(
  graph: FlowGraph,
  source: string,
  seen = new Set<string>(),
): Generator<{ target: FlowNodeInstance; port: string }> {
  seen.add(source);
  for (const edge of graph.edges) {
    if (edge.source !== source || edge.sourcePort !== "text" || seen.has(edge.target)) continue;
    const target = graph.nodes.find((node) => node.id === edge.target);
    if (target?.type === "templateVariables" && edge.targetPort === "source") {
      yield* textTargets(graph, target.id, seen);
    } else if (target) yield { target, port: edge.targetPort };
  }
}

const promptFields = {
  entities: "Each entity's media, its variants last",
  prompt: "The text, its media as labels",
  media: "Every media file, the text's included",
  "notes:Look": "Prose under a heading",
  notes: "Full notes and paths",
};
const mediaFields = {
  "## Prompt": "Text under a heading, media as labels",
  label: "Reference label, e.g. @audio_1",
  description: "Caption or description, with the name",
  name: "Entity name",
  caption: "Original caption or link label",
  filename: "Media filename",
};

// A field is left out where a placeholder can't hold its id, or where the
// position already has its name: picking it would show something else.
function itemChoices(fields: readonly SourceKey[] | undefined): PlaceholderChoice[] {
  const named = fields
    ?.filter(({ key }) => key !== "index" && placeholderNames(`{{${key}}}`)[0] === key)
    .map(({ key, name }) => ({ text: `{{${key}}}`, detail: name === key ? "From the list" : name }));
  return [
    ...(named ?? [{ text: "{{item}}", detail: "The item, in a list of texts" }]),
    { text: "{{index}}", detail: "Its position, from 1" },
  ];
}

/** What `{{` offers in a field on a node's card: the dates, after the
 * `fields` of its list in Select Item's template, or in Resolve References'
 * format field its media fields, where a date per file says nothing. */
export function fieldChoices(
  type: string,
  port: string,
  now: Date,
  fields?: readonly SourceKey[],
): PlaceholderChoice[] {
  if (type === "selectItem" && port === "template") return [...itemChoices(fields), ...dateChoices(now)];
  if (type !== RESOLVE_REFERENCES_NODE_TYPE || port !== "format") return dateChoices(now);
  return Object.entries(mediaFields).map(([name, detail]) => ({ text: `{{${name}}}`, detail }));
}

export function promptChoices(graph: FlowGraph, nodeId: string, now: Date): PlaceholderChoice[] {
  const named: PlaceholderChoice[] = [];
  const offer = (name: string, detail: string): void => {
    if (!named.some((choice) => choice.text === `{{${name}}}`)) named.push({ text: `{{${name}}}`, detail });
  };
  const fields: { name: string; detail: string }[] = [];
  for (const edge of graph.edges) {
    if (edge.source !== nodeId || edge.targetPort !== "source") continue;
    const target = graph.nodes.find((node) => node.id === edge.target);
    if (target?.type !== "templateVariables") continue;
    for (const slot of slotNumbers(TEMPLATE_VARIABLE_SLOTS)) {
      const typed = target.config[TEMPLATE_VARIABLE_SLOTS.configKey(slot)];
      const name = typeof typed === "string" ? typed.trim() : "";
      const port = TEMPLATE_VARIABLE_SLOTS.portId(slot);
      const wired = graph.edges.some((other) => other.target === target.id && other.targetPort === port);
      if (name && wired) offer(name, "From Template Variables");
    }
    const record = graph.edges.find((other) => other.target === target.id && other.targetPort === "object");
    const from = record && graph.nodes.find((node) => node.id === record.source);
    if (!record || !from) continue;
    const declared = nodePorts(from).outputs.find((port) => port.id === record.sourcePort)?.fields ?? [];
    for (const name of declared) fields.push({ name, detail: `From ${nodeLabel(from)}` });
  }
  for (const { name, detail } of fields) offer(name, detail);
  for (const { target, port } of textTargets(graph, nodeId)) {
    if (target.type !== RESOLVE_REFERENCES_NODE_TYPE) continue;
    if (port !== "template" && port !== "format") continue;
    for (const [name, detail] of Object.entries(port === "template" ? promptFields : mediaFields)) offer(name, detail);
  }
  return [...named, ...dateChoices(now)];
}

// An image a prompt brings, by its name, and the node it is first seen on.
interface BroughtImage {
  name: string;
  from: string;
}

/** The images the prompt wired into a node's `prompt` brings, as far as the
 * graph tells before a run, and whether that is all of them: a Prompt's,
 * its own after those it is brought, and Generate Text's given images, but
 * never the context pictures its reply may name. */
export function broughtImages(
  graph: FlowGraph,
  nodeId: string,
  seen: ReadonlySet<string> = new Set([nodeId]),
): { images: BroughtImage[]; complete: boolean } {
  const edge = graph.edges.find((each) => each.target === nodeId && each.targetPort === "prompt");
  if (!edge) return { images: [], complete: true };
  const source = graph.nodes.find((node) => node.id === edge.source);
  const port = source && FLOW_NODE_REGISTRY[source.type]?.outputs.find((each) => each.id === edge.sourcePort);
  if (!source || !port || seen.has(source.id)) return { images: [], complete: false };
  if (port.type === "text") return { images: [], complete: true };
  const from = nodeLabel(source);
  const next = new Set([...seen, source.id]);
  if (source.type === "prompt") {
    const before = broughtImages(graph, source.id, next);
    if (!before.complete) return before;
    const own = promptImagePaths(source.config).map((path) => ({ name: promptImageName(path), from }));
    return { images: [...before.images, ...own], complete: true };
  }
  if (source.type !== "generateText") return { images: [], complete: false };
  const given = broughtImages(graph, source.id, next);
  const images = given.complete && given.images.length === 0 ? pinImages(graph, source.id, from) : given.images;
  const context = graph.edges.some((each) => each.target === source.id && each.targetPort === "context");
  return { images, complete: given.complete && !context };
}

// The images on a Generate Text's pins, in pin order, by the file of the Load
// Image each comes from, adjusted or not, else by the pin.
function pinImages(graph: FlowGraph, nodeId: string, from: string): BroughtImage[] {
  const images: BroughtImage[] = [];
  for (const pin of slotNumbers(IMAGE_REFERENCE_SLOTS)) {
    const port = IMAGE_REFERENCE_SLOTS.portId(pin);
    const edge = graph.edges.find((each) => each.target === nodeId && each.targetPort === port);
    if (!edge) continue;
    const origin = pictureSource(graph, edge.source);
    const source = graph.nodes.find((node) => node.id === origin);
    const path = source?.type === "loadImage" ? source.config.imagePath : undefined;
    images.push({ name: typeof path === "string" && path ? promptImageName(path) : port, from });
  }
  return images;
}

// The reference pins wired into each Generate node a Prompt's `prompt`
// reaches, each image pin counted after the `before` images it brings.
function generatePins(graph: FlowGraph, promptId: string, before: number): PlaceholderChoice[] {
  const pins: PlaceholderChoice[] = [];
  for (const edge of graph.edges) {
    if (edge.source !== promptId || edge.sourcePort !== "prompt" || edge.targetPort !== "prompt") continue;
    const target = graph.nodes.find((node) => node.id === edge.target);
    const definition = target && FLOW_NODE_REGISTRY[target.type];
    if (!target || !definition?.slotGroups) continue;
    for (const spec of definition.slotGroups) {
      if (spec.kind !== "image" && spec.kind !== "video") continue;
      const shift = spec.kind === "image" ? before : 0;
      for (const pin of slotNumbers(spec)) {
        const port = spec.portId(pin);
        if (!graph.edges.some((other) => other.target === target.id && other.targetPort === port)) continue;
        const text = `@${spec.portId(pin + shift)}`;
        if (!pins.some((choice) => choice.text === text)) pins.push({ text, detail: `Wired into ${definition.label}` });
      }
    }
  }
  return pins;
}

/** What a Prompt's text offers after `@`: its own images, each by name, then
 * the pins of the Generate nodes it feeds, counted after them. A text offers what it names in the Prompt it goes
 * into, through a Template Variables too: that Prompt's images, its wired
 * prompt's first, as it hands them on, then those pins. */
export function promptPins(graph: FlowGraph, nodeId: string): PlaceholderChoice[] {
  const start = graph.nodes.find((node) => node.id === nodeId);
  const choices: PlaceholderChoice[] = [];
  const add = (choice: PlaceholderChoice): void => {
    if (!choices.some((each) => each.text === choice.text)) choices.push(choice);
  };
  const named = (details: readonly string[]): void => {
    for (const [index, detail] of details.entries())
      add({ text: `@${IMAGE_REFERENCE_SLOTS.portId(index + 1)}`, detail });
  };
  const theirs = (image: BroughtImage) => `${image.name}, from ${image.from}`;
  if (start?.type === "prompt") {
    named(promptImagePaths(start.config).map((path) => promptImageName(path)));
    generatePins(graph, nodeId, choices.length).forEach(add);
    if (choices.length) return choices;
  }
  for (const { target, port } of textTargets(graph, nodeId)) {
    if (target.type !== "prompt" || port !== "text") continue;
    const brought = broughtImages(graph, target.id);
    const own = brought.complete ? promptImagePaths(target.config) : [];
    const details = [
      ...brought.images.map(theirs),
      ...own.map((path) => `${promptImageName(path)}, in ${nodeLabel(target)}`),
    ];
    named(details);
    if (brought.complete) generatePins(graph, target.id, details.length).forEach(add);
  }
  return choices;
}

/** The placeholder the text before the caret begins: where its `{{` sits,
 * and what follows it; undefined while none is open. */
export function openPlaceholder(before: string): { start: number; typed: string } | undefined {
  const match = /\{\{([^{}\n]*)$/.exec(before);
  return match ? { start: match.index, typed: match[1] } : undefined;
}

/** The choices holding what's typed after the opener, case aside: those it
 * begins first, each group in the order given. A host's value is matched by
 * its name after the `$`, and once a `$` is typed only those are offered. */
export function matchingChoices(
  choices: readonly PlaceholderChoice[],
  typed: string,
  opener = "{{",
): PlaceholderChoice[] {
  const marked = typed.startsWith("$");
  const query = (marked ? typed.slice(1) : typed).toLowerCase();
  const ranked = choices.flatMap((choice) => {
    const written = choice.text.slice(opener.length);
    if (marked && !written.startsWith("$")) return [];
    const at = written.replace(/^\$/, "").toLowerCase().indexOf(query);
    return at === -1 ? [] : [{ choice, rank: at === 0 ? 0 : 1 }];
  });
  return ranked.sort((a, b) => a.rank - b.rank).map(({ choice }) => choice);
}

interface Begun {
  start: number;
  matches: PlaceholderChoice[];
}

interface Suggester {
  // Shows what the text before the caret begins, or closes.
  refresh(before: string): void;
  // Takes a key while the list is open; whether it did.
  key(key: string): boolean;
  close(): void;
}

// The list and its keys, for a field whose text and writes are the
// caller's: `begun` reads what the text before the caret starts, and
// `write` puts a pick in place of it, from `start` to the caret.
function createSuggester(
  field: HTMLElement,
  begun: (before: string) => Begun | undefined,
  write: (start: number, text: string) => void,
  anchor?: () => SuggestionAnchor,
): Suggester {
  let current: Begun | undefined;
  const list = createSuggestionList(field, {
    id: "placeholder-suggestions",
    label: "Placeholders",
    className: "placeholder-suggestions",
    onClose: () => {
      current = undefined;
    },
    anchor,
  });

  function row(choice: PlaceholderChoice): SuggestionRow {
    return {
      fill: (element) => {
        const text = document.createElement("span");
        text.className = "placeholder-suggestion-text";
        text.textContent = choice.text;
        const detail = document.createElement("span");
        detail.className = "context-menu-detail";
        detail.textContent = choice.detail;
        element.append(text, detail);
      },
      pick: () => pick(choice),
    };
  }

  function pick(choice: PlaceholderChoice): void {
    const start = current?.start;
    list.close();
    if (start !== undefined) write(start, choice.text);
  }

  return {
    refresh: (before) => {
      current = begun(before);
      if (!current || current.matches.length === 0) list.close();
      else list.show(current.matches.map(row), 0);
    },
    key: (key) => {
      const matches = current?.matches ?? [];
      if (!list.isOpen() || matches.length === 0) return false;
      if (key === "ArrowDown" || key === "ArrowUp") {
        list.highlight((list.active() + (key === "ArrowDown" ? 1 : -1) + matches.length) % matches.length);
      } else if (key === "Enter" || key === "Tab") {
        pick(matches[Math.max(0, list.active())]);
      } else if (key === "Escape") {
        list.close();
      } else {
        return false;
      }
      return true;
    },
    close: list.close,
  };
}

function placeholderBegun(before: string, choices: readonly PlaceholderChoice[]): Begun | undefined {
  const open = openPlaceholder(before);
  return open && { start: open.start, matches: matchingChoices(choices, open.typed) };
}

/** Offers `choices` in a text box once `{{` is typed. A pick goes in through
 * the box's own input handler, as typing would. */
export function attachPlaceholderSuggestions(
  field: HTMLInputElement | HTMLTextAreaElement,
  choices: () => readonly PlaceholderChoice[],
): void {
  const suggester = createSuggester(
    field,
    (before) => placeholderBegun(before, choices()),
    (start, text) => {
      field.setRangeText(text, start, field.selectionStart ?? field.value.length, "end");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    },
  );
  field.addEventListener("input", () => {
    const caret = field.selectionStart ?? field.value.length;
    suggester.refresh(field.selectionEnd === caret ? field.value.slice(0, caret) : "");
  });
  field.addEventListener("blur", suggester.close);
  field.addEventListener("keydown", (event) => {
    if (!(event instanceof KeyboardEvent) || event.isComposing || !suggester.key(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
  });
}

// The caret's own box, where the editor can draw one.
function caretAnchor(view: EditorView): SuggestionAnchor {
  try {
    const coords = view.coordsAtPos(view.state.selection.main.head);
    if (coords) return coords;
  } catch {
    // A view not laid out yet has no caret box; its own box stands in.
  }
  return view.contentDOM.getBoundingClientRect();
}

/** A Prompt editor's suggester: `choices` once `{{` is typed, and once `@`
 * is, `pins`. Only typing opens it, so moving the caret into a placeholder
 * already written doesn't. */
export function promptSuggestions(
  choices: () => readonly PlaceholderChoice[],
  pins: () => readonly PlaceholderChoice[],
) {
  const plugin = ViewPlugin.fromClass(
    class {
      lineFrom = 0;
      suggester: Suggester;
      constructor(view: EditorView) {
        this.suggester = createSuggester(
          view.contentDOM,
          (before) => {
            const mention = /@(\w*)$/.exec(before);
            if (!mention) return placeholderBegun(before, choices());
            return { start: mention.index, matches: matchingChoices(pins(), mention[1], "@") };
          },
          (start, text) => {
            const from = this.lineFrom + start;
            const to = view.state.selection.main.head;
            view.dispatch({ changes: { from, to, insert: text }, selection: { anchor: from + text.length } });
          },
          () => caretAnchor(view),
        );
      }
      update(update: ViewUpdate): void {
        const selection = update.state.selection.main;
        if (!update.view.hasFocus || !selection.empty || (update.selectionSet && !update.docChanged)) {
          if (update.focusChanged || update.selectionSet || update.docChanged) this.suggester.close();
          return;
        }
        if (!update.docChanged) return;
        const line = update.state.doc.lineAt(selection.head);
        const before = line.text.slice(0, selection.head - line.from);
        this.lineFrom = line.from;
        // Drawn once the update is over: the list hangs from the caret's box,
        // and CodeMirror refuses a layout read during an update.
        queueMicrotask(() => {
          if (update.view.hasFocus) this.suggester.refresh(before);
        });
      }
      destroy(): void {
        this.suggester.close();
      }
    },
  );
  const keys = ["ArrowDown", "ArrowUp", "Enter", "Tab", "Escape"].map((key) => ({
    key,
    run: (view: EditorView) => view.plugin(plugin)?.suggester.key(key) ?? false,
  }));
  return [plugin, Prec.highest(keymap.of(keys))];
}
