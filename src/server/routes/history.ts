import type { Hono } from "hono";
import { keepsHistory, loadGlobalConfig, saveGlobalConfig } from "../../config/loadConfig.ts";
import { isSpaceSkillAddress } from "../../protocol/agentsAddress.ts";
import type {
  HistoryFilesResponse,
  HistorySettings,
  HistoryVersionResponse,
  HistoryVersionsResponse,
} from "../../protocol/api.ts";
import { isLibraryRoot } from "../../protocol/rootedPath.ts";
import { contentFiles } from "../contentFiles.ts";
import { clearHistory, historyFiles, historyVersion, historyVersions } from "../history.ts";
import { resolveRootedPath } from "../rootedFiles.ts";
import { skillFilePath } from "../skills.ts";
import { type RouteContext, unreachableFolder } from "./shared.ts";

// Earlier versions of the space's files, a space skill's by the path its tab
// names it by. The app's own routes, never the agent endpoint's, and read by
// no tool: a version may hold what a note's `visibility: private` now keeps
// from agents and the assistant.
export function mountHistoryRoutes(app: Hono, { spaceRoot }: RouteContext): void {
  app.all("/api/history/settings", async (c) => {
    if (c.req.method === "GET") return c.json<HistorySettings>({ keepHistory: keepsHistory(loadGlobalConfig()) });
    if (c.req.method !== "POST") return c.body(null, 405);
    const { keepHistory } = (await c.req.json()) as Partial<HistorySettings>;
    if (typeof keepHistory !== "boolean") return c.text("keepHistory must be true or false", 400);
    saveGlobalConfig({ ...loadGlobalConfig(), keepHistory: keepHistory ? undefined : false });
    return c.body(null, 204);
  });

  app.all("/api/history", async (c) => {
    if (c.req.method !== "GET") return c.body(null, 405);
    return c.json<HistoryFilesResponse>({ files: await historyFiles(spaceRoot) });
  });

  app.all("/api/history/file", async (c) => {
    if (c.req.method !== "GET") return c.body(null, 405);
    const spacePath = c.req.query("path");
    if (!spacePath) return c.text("Missing path query parameter", 400);
    return c.json<HistoryVersionsResponse>({ versions: await historyVersions(spaceRoot, spacePath) });
  });

  app.all("/api/history/version", async (c) => {
    if (c.req.method !== "GET") return c.body(null, 405);
    const spacePath = c.req.query("path");
    const id = c.req.query("id");
    if (!spacePath || !id) return c.text("Missing path or id query parameter", 400);
    const version = await historyVersion(spaceRoot, spacePath, id);
    if (version === undefined) return c.text("No such version", 404);
    const current = await currentText(spaceRoot, spacePath);
    return c.json<HistoryVersionResponse>(current === undefined ? version : { ...version, current });
  });

  app.all("/api/history/clear", async (c) => {
    if (c.req.method !== "POST") return c.body(null, 405);
    await clearHistory(spaceRoot);
    return c.body(null, 204);
  });
}

// The file's text now, or undefined when it is gone. A skill's file is found
// through the skills' own resolver, since the rooted one refuses a dot path.
async function currentText(spaceRoot: string, spacePath: string): Promise<string | undefined> {
  const resolved = isSpaceSkillAddress(spacePath) ? undefined : resolveRootedPath(spaceRoot, spacePath, "read");
  if (resolved && isLibraryRoot(resolved.rooted.root)) return undefined;
  try {
    return await contentFiles.readText(resolved?.filePath ?? skillFilePath(spaceRoot, spacePath));
  } catch (error: unknown) {
    if (unreachableFolder(spaceRoot, spacePath) !== undefined) throw error;
    return undefined;
  }
}
