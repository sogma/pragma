// The Info tab's "Selected Node" section: facts about the node selected on
// the graph, never its values. Those are the Flow's content, and its card
// already shows them. What Pragma doesn't use of the node is listed too: no
// card shows it.
import { APPLET_NODE_TYPE, appletNodeConfig } from "../../src/protocol/appletNode.ts";
import { NODE_FIELDS, unknownFields } from "../../src/protocol/flowGraph.ts";
import { FLOW_NODE_REGISTRY } from "../../src/protocol/flowNodes.ts";
import { unknownKeys } from "../../src/protocol/flowProblems.ts";
import type { FlowNodeInstance } from "../../src/protocol/types.ts";
import { inWords } from "../editProposal.ts";
import type { SelectedReads } from "../filePreview.ts";
import {
  appendCodeRow,
  appendMetaRow,
  appendSystemFolderRow,
  createInspectorSection,
  el,
  must,
  showSystemFolder,
} from "../lib/dom.ts";
import { flowTreePath } from "./flowPaths.ts";

export interface SelectedNodeSection {
  /** Hidden while no node is shown. */
  readonly section: HTMLElement;
  readonly heading: HTMLElement;
  /** Shows `node`, or hides the section. The node already shown draws
   * nothing again, so a caller may call it on every change. */
  show(node: FlowNodeInstance | undefined): void;
}

// A file may hold any amount under a key, and the whole value is its row's
// tooltip.
const UNUSED_MAX = 1000;

// What the node holds that Pragma doesn't use, by its key in the file.
function unusedRows(node: FlowNodeInstance): [key: string, value: string][] {
  const settings = unknownKeys(node).map((key): [string, unknown] => [key, node.config[key]]);
  return [...Object.entries(unknownFields(node, NODE_FIELDS)), ...settings].map(([key, value]) => {
    const text = inWords(value) ?? (typeof value === "string" ? value : JSON.stringify(value));
    return [key, text.length > UNUSED_MAX ? `${text.slice(0, UNUSED_MAX - 1)}…` : text];
  });
}

/** `flowPath` names the Flow shown, which the paths its nodes store are
 * read from. */
export function createSelectedNodeSection(
  reads: Pick<SelectedReads, "fileInfo">,
  flowPath: () => string,
): SelectedNodeSection {
  const { section, body } = createInspectorSection("Selected Node", "meta-rows flash-body");
  const heading = must<HTMLElement>(".inspector-section-title", section);
  heading.classList.add("flash-heading");
  let shown: string | undefined;

  return {
    section,
    heading,
    show(node) {
      const stored = node?.type === APPLET_NODE_TYPE ? appletNodeConfig(node.config).appletPath : undefined;
      const appletPath = stored ? flowTreePath(flowPath(), stored) : undefined;
      const unused = node ? unusedRows(node) : [];
      const key = node && JSON.stringify([node.id, node.type, appletPath, unused]);
      if (key === shown) return;
      shown = key;
      section.hidden = node === undefined;
      body.replaceChildren();
      if (!node) return;
      const definition = FLOW_NODE_REGISTRY[node.type];
      // Category, then name: the way to the node in the add-node menu.
      appendMetaRow(body, "Type", definition ? `${definition.category} / ${definition.label}` : node.type);
      // The type's own line. It isn't called Description, which is what a user
      // writes on the node: content, so its card shows it and Info doesn't.
      if (definition) appendMetaRow(body, "About", definition.description);
      appendCodeRow(body, "Id", node.id);
      // Current is the type's; Saved is the one stamped on the node as it was
      // made, absent counting as current: a flag that its config may predate
      // the type's shape, not a claim about which code ran.
      appendMetaRow(body, "Current version", definition?.version ?? "Unknown");
      appendMetaRow(body, "Saved version", node.typeVersion ?? definition?.version ?? "Unknown");
      if (appletPath) {
        // The folder holding the Applet on disk, as every Path row in Info
        // reads; its card names the file.
        const path = appendSystemFolderRow(body);
        reads.fileInfo(appletPath).then(
          ({ systemFolder }) => {
            if (systemFolder) showSystemFolder(path, systemFolder);
            else path.parentElement?.remove();
          },
          () => path.parentElement?.remove(),
        );
      }
      if (unused.length === 0) return;
      const group = el("div", "meta-unused");
      group.append(el("div", "caption", "Not used by Pragma"));
      for (const [name, value] of unused) appendCodeRow(group, name, value);
      body.append(group);
    },
  };
}
