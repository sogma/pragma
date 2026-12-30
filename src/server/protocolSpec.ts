// The assistant and agent API share the installed spec so a space cannot
// change the rules models read. Every spec document must ship through
// electron-builder.yml and scripts/pack-npm.mjs.
import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { PACKAGE_ROOT } from "../config/packageRoot.ts";
import { findSection, type MarkdownOutline, outlineOf, sectionText } from "../protocol/markdownSections.ts";

const DOCS_DIR = path.join(PACKAGE_ROOT, "docs");

/** A `##` heading with the anchors of the `###` sections under it. */
export interface SpecPart {
  anchor: string;
  sections: string[];
}

export interface ProtocolSpec {
  /** The protocol, Flow and Canvas parts in reading order. */
  parts: SpecPart[];
  /** The category anchors in the built-in node catalog. */
  nodeCategories: string[];
  /** Any heading's section including its subsections, by anchor or title. */
  read(name: string): string | undefined;
}

const topSections = (doc: MarkdownOutline) => doc.sections.filter((section) => section.level === 2);

const partsOf = (doc: MarkdownOutline): SpecPart[] =>
  topSections(doc).map((part) => ({
    anchor: part.anchor,
    sections: doc.sections
      .filter((section) => section.level === 3 && section.start > part.start && section.start < part.end)
      .map((section) => section.anchor),
  }));

/** Links resolve by anchor alone. scripts/check-docs.mjs keeps anchors
 * unique across the spec. */
export function parseProtocolSpec(protocol: string, flow: string, canvas: string): ProtocolSpec {
  const core = outlineOf(protocol);
  const workflows = outlineOf(flow);
  const pictures = outlineOf(canvas);
  const docs = [core, workflows, pictures];
  // The headings after the catalog introduction are categories. Listing
  // them as ordinary parts would put every node ID in the tool description.
  const flowParts = partsOf(workflows);
  const firstCategory = flowParts.findIndex((part) => part.anchor === "built-in-flow-nodes") + 1;
  return {
    parts: [...partsOf(core), ...flowParts.slice(0, firstCategory), ...partsOf(pictures)],
    nodeCategories: flowParts.slice(firstCategory).map((part) => part.anchor),
    read(name) {
      for (const doc of docs) {
        const section = findSection(doc, name);
        if (section) return sectionText(doc, section);
      }
      return undefined;
    },
  };
}

let loading: Promise<ProtocolSpec | undefined> | undefined;

/** Offer the spec only if all its documents are installed. */
export function loadProtocolSpec(): Promise<ProtocolSpec | undefined> {
  const read = (name: string) => readFile(path.join(DOCS_DIR, name), "utf8");
  loading ??= Promise.all([read("protocol.md"), read("flow.md"), read("canvas.md")]).then(
    (docs) => parseProtocolSpec(...docs),
    () => undefined,
  );
  return loading;
}

export function sectionAnchors(spec: ProtocolSpec): string[] {
  return spec.parts.flatMap((part) => [part.anchor, ...part.sections]);
}

// Each part with the sections under it: a model offered only the parts picks
// a whole part, which can run to tens of thousands of characters.
function sectionMenu(spec: ProtocolSpec): string {
  return spec.parts
    .map((part) => (part.sections.length ? `${part.anchor} (${part.sections.join(", ")})` : part.anchor))
    .join("; ");
}

/** The spec tool's description, one wording for the assistant and MCP alike. */
export function specToolDescription(spec: ProtocolSpec): string {
  return (
    "Read Pragma's document rules by section or linked anchor. Before creating or editing a Flow (.flow.html), " +
    "Table (.table.html), Class (.class.html), Applet (.applet.html) or Canvas (.canvas.html), read its format. " +
    "For Flows also read each node type used. Examples may omit fields. " +
    `Sections include ${sectionMenu(spec)}. Node categories include ${spec.nodeCategories.join(", ")}.`
  );
}

export const specSectionInput = z
  .string()
  .describe("Section anchor (flows), node category (text) or node type ID (generateImage)");

export function noSuchSection(spec: ProtocolSpec, name: string): string {
  return (
    `No section ${JSON.stringify(name)} in Pragma's spec. Sections: ${sectionMenu(spec)}. ` +
    `Node types, by category: ${spec.nodeCategories.join(", ")}.`
  );
}
