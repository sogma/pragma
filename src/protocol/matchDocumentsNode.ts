// Match Documents (docs/flow-nodes.md): the documents under a folder a text
// names, read by the same rule a screenplay's action line is, so a Flow
// finds what a screenplay would link.

import { KIND_NAMES } from "./class.ts";
import { findNames, type NameResolver } from "./glossaryNames.ts";
import { basenameOf } from "./rootedPath.ts";
import { fileKindForPath, splitDocumentName } from "./types.ts";

export const MATCH_DOCUMENTS_NODE_TYPE = "matchDocuments";

/** A document a text names: its path as the caller's resolver gives it, and
 * the name as the text first spells it. */
export interface NamedDocument {
  path: string;
  name: string;
}

/** Every document `resolve` finds a name of in `text`, once each, in the
 * order the text first names them. Each line is read alone, so a name never
 * runs on from one line into the next. */
export function documentsNamedIn(text: string, resolve: NameResolver): NamedDocument[] {
  const found = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    for (const name of findNames(line, resolve)) {
      if (!found.has(name.path)) found.set(name.path, line.slice(name.from, name.to));
    }
  }
  return [...found].map(([path, name]) => ({ path, name }));
}

// A Class row's kind names, and those of the documents no Class lists.
const DOCUMENT_KIND_NAMES: Readonly<Record<string, string>> = {
  ...KIND_NAMES,
  class: "Class",
  flow: "Flow",
  applet: "Applet",
  canvas: "Canvas",
};

/** One entry of the node's `documents`: the name as the text spells it,
 * then the document's facts under the keys a Class row gives them, so a Get
 * Field set up for Load Class reads it too. `path` is from the root. */
export function matchedDocument(document: NamedDocument): Record<string, string> {
  const kind = fileKindForPath(document.path);
  return {
    name: document.name,
    "file.name": splitDocumentName(basenameOf(document.path)).stem,
    "file.kind": kind && Object.hasOwn(DOCUMENT_KIND_NAMES, kind) ? DOCUMENT_KIND_NAMES[kind] : "",
    "file.path": document.path,
  };
}
