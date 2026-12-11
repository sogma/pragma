// The space's generation log as the app reaches it: whether it's kept, a
// clear, and a window's runs of a Flow as each starts and ends. A run's calls
// and reads are logged by the routes that make them; this takes only what
// the window alone knows.
import type { Hono } from "hono";
import { keepsGenerationLog, loadGlobalConfig, saveGlobalConfig } from "../../config/loadConfig.ts";
import type { GenerationLogSettings, RunLogRequestBody, RunStart } from "../../protocol/api.ts";
import { recordRun, spaceIdOf, traceOf } from "../generationLog.ts";
import { generationStore } from "../generationStore.ts";
import { readSandboxDocument, SandboxRequestError } from "../sandbox.ts";
import type { Incoming, RouteContext } from "./shared.ts";

const WINDOW_STARTS: readonly RunStart[] = ["canvas", "app", "generate", "toolkit"];
const OUTCOMES = ["finished", "failed", "cancelled"] as const;

const shortText = (value: unknown, limit: number): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= limit;

function readErrors(value: unknown): { node: string; message: string }[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new SandboxRequestError(400, "errors must be a list");
  return value.slice(0, 200).flatMap((each) => {
    const { node, message } = (each ?? {}) as { node?: unknown; message?: unknown };
    return shortText(node, 128) && typeof message === "string" ? [{ node, message }] : [];
  });
}

export function mountGenerationRoutes(app: Hono, { spaceRoot }: RouteContext): void {
  app.all("/api/generations/settings", async (c) => {
    if (c.req.method === "GET") {
      return c.json<GenerationLogSettings>({ keepGenerationLog: keepsGenerationLog(loadGlobalConfig()) });
    }
    if (c.req.method !== "POST") return c.body(null, 405);
    const { keepGenerationLog } = (await c.req.json()) as Partial<GenerationLogSettings>;
    if (typeof keepGenerationLog !== "boolean") return c.text("keepGenerationLog must be true or false", 400);
    saveGlobalConfig({ ...loadGlobalConfig(), keepGenerationLog: keepGenerationLog ? undefined : false });
    return c.body(null, 204);
  });

  app.post("/api/generations/clear", async (c) => {
    const spaceId = spaceIdOf(spaceRoot);
    if (spaceId !== undefined) await generationStore().clear(spaceId);
    return c.body(null, 204);
  });

  app.post("/api/generations/runs", async (c) => {
    try {
      const body = (await c.req.json()) as Incoming<RunLogRequestBody>;
      const { run, node } = traceOf(body);
      if (run === undefined) return c.text("A run names itself by a short id.", 400);
      if (body.event !== "start" && body.event !== "end") return c.text("event must be start or end", 400);
      if (body.started !== undefined && !WINDOW_STARTS.includes(body.started as RunStart)) {
        return c.text(`started must be one of ${WINDOW_STARTS.join(", ")}`, 400);
      }
      const outcome = OUTCOMES.find((each) => each === body.outcome);
      if (body.outcome !== undefined && outcome === undefined) {
        return c.text(`outcome must be one of ${OUTCOMES.join(", ")}`, 400);
      }
      // The Flow by the path every sandbox request names it by.
      const doc = await readSandboxDocument(spaceRoot, "flow", body.path);
      const errors = readErrors(body.errors);
      await recordRun(spaceIdOf(spaceRoot), {
        flow: doc.path,
        run,
        event: body.event,
        ...(body.started !== undefined ? { started: body.started as RunStart } : {}),
        ...(node !== undefined ? { node } : {}),
        ...(shortText(body.document, 1024) ? { document: body.document } : {}),
        ...(outcome ? { outcome } : {}),
        ...(errors?.length ? { errors } : {}),
      });
      return c.body(null, 204);
    } catch (error) {
      if (error instanceof SandboxRequestError) return c.text(error.message, error.status);
      throw error;
    }
  });
}
