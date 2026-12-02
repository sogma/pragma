// The paths documents hold: the space as a graph, for the inspector's Graph
// tab, and what links into entries a delete would take, for its confirmation.
import type { Hono } from "hono";
import type { LinkedFromRequestBody, LinkedFromResponse, SpaceGraphResponse } from "../../protocol/api.ts";
import { linksInto } from "../heldPaths.ts";
import { buildSpaceGraph } from "../spaceGraph.ts";
import type { RouteContext } from "./shared.ts";

export function mountGraphRoutes(app: Hono, { spaceRoot }: RouteContext): void {
  app.all("/api/space/graph", async (c) => {
    if (c.req.method !== "GET") return c.body(null, 405);
    return c.json<SpaceGraphResponse>(await buildSpaceGraph(spaceRoot));
  });

  // A POST only because a selection's paths may not fit in a URL: it reads.
  app.all("/api/space/linked-from", async (c) => {
    if (c.req.method !== "POST") return c.body(null, 405);
    const body = (await c.req.json()) as Partial<LinkedFromRequestBody>;
    const paths = body.paths;
    if (!Array.isArray(paths) || !paths.every((each) => typeof each === "string")) {
      return c.text("paths must be a list of paths", 400);
    }
    return c.json<LinkedFromResponse>(await linksInto(spaceRoot, paths));
  });
}
