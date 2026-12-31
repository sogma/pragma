// Personal Curves presets live in host configuration. The space's
// _presets.json lists folders and never receives personal settings.
import type { Hono } from "hono";
import type {
  CurvePresetsResponse,
  SaveCurvePresetRequestBody,
  SpacePresetChangeRequestBody,
  SpacePresetsResponse,
} from "../../protocol/api.ts";
import { readCurvePreset } from "../../protocol/curvePresets.ts";
import { isPresetKind, type PresetChange } from "../../protocol/presets.ts";
import { CurvePresetConflict } from "../curvePresetStore.ts";
import { changeSpacePresets, PresetRefusal, readSpacePresets } from "../presets.ts";
import type { Incoming, RouteContext } from "./shared.ts";

// The body as a change, or why it isn't one.
function readChange(body: Incoming<SpacePresetChangeRequestBody>): PresetChange | string {
  const fields = body as Record<string, unknown>;
  const named = (["add", "remove"] as const).filter((key) => fields[key] !== undefined);
  if (named.length !== 1) return "a change must add or remove one folder";
  const [key] = named;
  const kind = fields[key];
  if (!isPresetKind(kind)) return `${key} must name a kind of preset: templates or luts`;
  if (typeof fields.folder !== "string") return "folder must be a path in the space or a library";
  return key === "add" ? { add: kind, folder: fields.folder } : { remove: kind, folder: fields.folder };
}

export function mountPresetRoutes(app: Hono, { spaceRoot, curvePresets }: RouteContext): void {
  app.all("/api/presets/curves", async (c) => {
    if (c.req.method === "GET") return c.json<CurvePresetsResponse>(await curvePresets.list());
    if (c.req.method !== "POST") return c.body(null, 405);
    const body = await c.req.json<Incoming<SaveCurvePresetRequestBody>>().catch(() => undefined);
    const preset = readCurvePreset(body);
    if (!body || !preset) return c.text("A preset needs a name and valid Curves settings.", 400);
    if (Object.keys(body).some((key) => !["name", "settings", "replace"].includes(key)))
      return c.text("Unexpected Curves preset field.", 400);
    if (body.replace !== undefined && typeof body.replace !== "boolean") return c.text("Invalid replace flag", 400);
    try {
      return c.json<CurvePresetsResponse>(await curvePresets.save(preset, body.replace === true));
    } catch (error) {
      if (error instanceof CurvePresetConflict) return c.text(error.message, 409);
      throw error;
    }
  });

  app.all("/api/space/presets", async (c) => {
    try {
      if (c.req.method === "GET") return c.json<SpacePresetsResponse>(await readSpacePresets(spaceRoot));
      if (c.req.method !== "POST") return c.body(null, 405);
      const change = readChange((await c.req.json()) as Incoming<SpacePresetChangeRequestBody>);
      if (typeof change === "string") return c.text(change, 400);
      return c.json<SpacePresetsResponse>(await changeSpacePresets(spaceRoot, change));
    } catch (error) {
      if (error instanceof PresetRefusal) return c.text(error.message, 409);
      throw error;
    }
  });
}
