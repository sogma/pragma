// Templates: Pragma's own, listed for New ▸ Template, the name a copy starts
// with, and a copy of one or of the space's own, made where New was chosen.
// The other presets Pragma ships are here too: its size Tables, and its LUT
// files with the copy of one a canvas or a Flow links.
import type { Hono } from "hono";
import type {
  CopyLutRequestBody,
  CopyLutResponse,
  CreateEntryResponse,
  CreateFromTemplateRequestBody,
  PragmaLutsResponse,
  PragmaSizesResponse,
  PragmaTemplatesResponse,
  TemplateNameResponse,
} from "../../protocol/api.ts";
import { copyPragmaLut } from "../lutCopy.ts";
import { listPragmaLuts, pragmaLutFile } from "../pragmaLuts.ts";
import { PresetRefusal } from "../presets.ts";
import { listPragmaSizes } from "../sizePresets.ts";
import { copyTemplate, listPragmaTemplates, templateStartingName } from "../templateCopy.ts";
import { serveRawFile } from "./file.ts";
import type { Incoming, RouteContext } from "./shared.ts";

export function mountTemplateRoutes(app: Hono, { spaceRoot, editorSandbox }: RouteContext): void {
  app.all("/api/templates", async (c) => {
    if (c.req.method !== "GET") return c.body(null, 405);
    return c.json<PragmaTemplatesResponse>({ templates: await listPragmaTemplates() });
  });

  app.all("/api/sizes", async (c) => {
    if (c.req.method !== "GET") return c.body(null, 405);
    return c.json<PragmaSizesResponse>({ sizes: await listPragmaSizes() });
  });

  app.all("/api/luts", async (c) => {
    if (c.req.method !== "GET") return c.body(null, 405);
    return c.json<PragmaLutsResponse>({ luts: await listPragmaLuts() });
  });

  app.all("/api/luts/raw", async (c) => {
    if (c.req.method !== "GET" && c.req.method !== "HEAD") return c.body(null, 405);
    const file = await pragmaLutFile(c.req.query("path") ?? "");
    return file === undefined ? c.text("Not found", 404) : serveRawFile(c, file);
  });

  app.all("/api/space/copy-lut", async (c) => {
    if (c.req.method !== "POST") return c.body(null, 405);
    const { lut } = (await c.req.json()) as Incoming<CopyLutRequestBody>;
    if (typeof lut !== "string") return c.text("lut must be the address of a LUT Pragma ships", 400);
    try {
      return c.json<CopyLutResponse>(await copyPragmaLut(spaceRoot, lut, editorSandbox));
    } catch (error) {
      if (error instanceof PresetRefusal) return c.text(error.message, 409);
      throw error;
    }
  });

  app.all("/api/space/template-name", async (c) => {
    if (c.req.method !== "GET") return c.body(null, 405);
    const { template, source, now } = c.req.query();
    const result = await templateStartingName(spaceRoot, { template, source, now });
    return "name" in result ? c.json<TemplateNameResponse>(result) : c.text(result.message, result.status);
  });

  app.all("/api/space/create-from-template", async (c) => {
    if (c.req.method !== "POST") return c.body(null, 405);
    const result = await copyTemplate(spaceRoot, (await c.req.json()) as Incoming<CreateFromTemplateRequestBody>);
    return "created" in result ? c.json<CreateEntryResponse>(result.created) : c.text(result.message, result.status);
  });
}
