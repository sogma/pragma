// The space's bookmarks (`.pragma/bookmarks.json`). A change names one
// bookmark or group and the server applies it to the file as it stands, so
// two windows changing different ones never write over each other.
import type { Hono } from "hono";
import type { SpaceBookmarkChangeRequestBody, SpaceBookmarksResponse } from "../../protocol/api.ts";
import {
  type BookmarkChange,
  BookmarkChangeRefused,
  type BookmarkItem,
  type BookmarkPlace,
  bookmarkName,
  bookmarkPath,
} from "../../protocol/bookmarks.ts";
import { changeSpaceBookmark, readSpaceBookmarks } from "../spaceBookmarks.ts";
import type { Incoming, RouteContext } from "./shared.ts";

const KINDS = ["add", "remove", "relabel", "move", "addGroup", "renameGroup", "removeGroup"] as const;

const BAD_PLACE = "to must be a {group} by its names, with an optional {path} or {group} before";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

// A group's names from the top; with `named`, at least one.
function groupNames(value: unknown, named: boolean): string[] | undefined {
  if (!Array.isArray(value) || (named && value.length === 0)) return undefined;
  return value.every((name) => typeof name === "string") ? value : undefined;
}

const pathIn = (value: unknown) => (typeof value === "string" ? bookmarkPath(value) : undefined);

function readItem(value: unknown): BookmarkItem | undefined {
  if (!isRecord(value)) return undefined;
  if (value.path !== undefined) {
    const path = pathIn(value.path);
    return path === undefined ? undefined : { path };
  }
  const group = groupNames(value.group, true);
  return group && { group };
}

function readPlace(value: unknown): BookmarkPlace | undefined {
  if (!isRecord(value)) return undefined;
  const group = groupNames(value.group, false);
  if (!group) return undefined;
  const before = value.before;
  if (before === undefined) return { group };
  if (!isRecord(before)) return undefined;
  if (before.path !== undefined) {
    const path = pathIn(before.path);
    return path === undefined ? undefined : { group, before: { path } };
  }
  return typeof before.group === "string" ? { group, before: { group: before.group } } : undefined;
}

// The body as a change, or why it isn't one.
function readChange(body: Incoming<SpaceBookmarkChangeRequestBody>): BookmarkChange | string {
  const fields = body as Record<string, unknown>;
  const named = KINDS.filter((kind) => fields[kind] !== undefined);
  if (named.length !== 1) {
    return "a change must add, remove, relabel or move one bookmark, or add, rename or remove one group";
  }
  const [kind] = named;
  if (kind === "add" || kind === "remove") {
    const path = pathIn(fields[kind]);
    if (path === undefined) return `${kind} must be a path in the space or a library`;
    if (kind === "remove") return { remove: path };
    if (fields.to === undefined) return { add: path };
    const to = readPlace(fields.to);
    return to ? { add: path, to } : BAD_PLACE;
  }
  if (kind === "relabel") {
    const path = pathIn(fields.relabel);
    if (path === undefined) return "relabel must be a path in the space or a library";
    if (fields.label === undefined) return { relabel: path };
    const label = typeof fields.label === "string" ? bookmarkName(fields.label) : undefined;
    return label === undefined ? "label must have something to show on one line" : { relabel: path, label };
  }
  if (kind === "move") {
    const item = readItem(fields.move);
    if (!item) return "move must be a {path} in the space or a library, or a {group} by its names";
    const to = readPlace(fields.to);
    return to ? { move: item, to } : BAD_PLACE;
  }
  if (kind === "addGroup") {
    const name = typeof fields.addGroup === "string" ? bookmarkName(fields.addGroup) : undefined;
    if (name === undefined) return "addGroup must be a name with something to show on one line";
    const parent = groupNames(fields.parent, false);
    return parent ? { addGroup: name, parent } : "parent must be a group by its names, [] for the top level";
  }
  if (kind === "renameGroup") {
    const group = groupNames(fields.renameGroup, true);
    if (!group) return "renameGroup must be a group by its names";
    const name = typeof fields.name === "string" ? bookmarkName(fields.name) : undefined;
    return name === undefined ? "name must have something to show on one line" : { renameGroup: group, name };
  }
  const group = groupNames(fields.removeGroup, true);
  return group ? { removeGroup: group } : "removeGroup must be a group by its names";
}

export function mountBookmarkRoutes(app: Hono, { spaceRoot }: RouteContext): void {
  app.all("/api/space/bookmarks", async (c) => {
    if (c.req.method === "GET") return c.json<SpaceBookmarksResponse>(readSpaceBookmarks(spaceRoot));
    if (c.req.method !== "POST") return c.body(null, 405);

    const change = readChange((await c.req.json()) as Incoming<SpaceBookmarkChangeRequestBody>);
    if (typeof change === "string") return c.text(change, 400);
    try {
      return c.json<SpaceBookmarksResponse>(await changeSpaceBookmark(spaceRoot, change));
    } catch (error) {
      if (error instanceof BookmarkChangeRefused) return c.text(error.message, 409);
      throw error;
    }
  });
}
