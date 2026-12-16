import {
  type MarkupElement,
  type MarkupRoot,
  readCardBlock,
  readClassFields,
  readMetadataBlock,
  readSmallCardBlock,
} from "./tableReader.ts";
import type { ClassFile, ClassRule, ClassView } from "./types.ts";
import { parseTableLayout } from "./types.ts";

/** A parsed `.class.html` page as a Class, or undefined when it isn't one:
 * the server's parse and the browser's DOM read it alike. */
export function readClassPage(root: MarkupRoot): ClassFile | undefined {
  const html = root.querySelector("html");
  if (html?.getAttribute("data-format") !== "class") return undefined;
  // The filter, views and links are read from the body's own children: a
  // view carries a filter of its own, which a document-wide query would
  // take for the Class's.
  const body = root.querySelector("body") ?? html;
  const paths = (role: string) =>
    childElements(childElements(body, "ul", role)[0], "li").map((li) => (li.textContent ?? "").trim());
  const card = readCardBlock(childElements(body, "ol", "card")[0]);
  const smallCard = readSmallCardBlock(childElements(body, "ol", "small-card")[0]);
  const title = root.querySelector("head > title");

  return {
    version: html.getAttribute("data-format-version") || "1.0",
    name: (title?.textContent ?? "").trim() || undefined,
    metadata: readMetadataBlock(root),
    filter: readRules(childElements(body, "ul", "filter")[0]),
    fields: readClassFields(root.querySelector("table[data-role=fields] thead") ?? null),
    views: childElements(childElements(body, "ol", "views")[0], "li").map(readView),
    links: paths("links").filter(Boolean),
    ...(card ? { card } : {}),
    ...(smallCard ? { smallCard } : {}),
  };
}

function childElements(parent: MarkupElement | undefined, tag: string, role?: string): MarkupElement[] {
  return [...(parent?.children ?? [])].filter(
    (node) => node.tagName.toLowerCase() === tag && (role === undefined || node.getAttribute("data-role") === role),
  );
}

// A rule's values and a view's fields are comma-separated, as a select's
// options are.
function commaList(text: string): string[] {
  return text
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
}

function readRules(list: MarkupElement | undefined): ClassRule[] {
  return childElements(list, "li").flatMap((li) => {
    const property = li.getAttribute("data-property")?.trim();
    const test = li.getAttribute("data-test")?.trim();
    if (!property || !test) return [];
    return [{ property, test, values: commaList(li.textContent ?? "") }];
  });
}

function readView(li: MarkupElement): ClassView {
  const sort = li.getAttribute("data-sort")?.trim();
  const groupBy = li.getAttribute("data-group-by")?.trim();
  const fields = li.getAttribute("data-fields");
  return {
    name: li.getAttribute("data-name")?.trim() ?? "",
    layout: parseTableLayout(li.getAttribute("data-layout")) ?? "list",
    ...(sort ? { sort: { property: sort, order: li.getAttribute("data-order") === "desc" ? "desc" : "asc" } } : {}),
    ...(groupBy ? { groupBy } : {}),
    ...(typeof fields === "string" ? { fields: commaList(fields) } : {}),
    filter: readRules(childElements(li, "ul", "filter")[0]),
  };
}
