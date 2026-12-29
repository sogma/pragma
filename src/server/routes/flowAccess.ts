import type { Context, Hono } from "hono";
import type {
  AddRowResponse,
  CanvasReplacement,
  ContextScopesResponse,
  FlowAddRowRequestBody,
  FlowAddToNoteRequestBody,
  FlowCanvasPictureRequestBody,
  FlowCanvasPictureResponse,
  FlowClassRowsRequestBody,
  FlowClassRowsResponse,
  FlowDependenciesRequestBody,
  FlowDependenciesResponse,
  FlowFindImageResponse,
  FlowFindVideoResponse,
  FlowGenerateImageRequestBody,
  FlowGenerateObjectsRequestBody,
  FlowGenerateOptionsRequestBody,
  FlowGenerateVideoRequestBody,
  FlowGrantRequestBody,
  FlowImageRequestBody,
  FlowImageResponse,
  FlowMatchDocumentsResponse,
  FlowReadResult,
  FlowReferenceNotesRequestBody,
  FlowReferenceNotesResponse,
  FlowSaveImageRequestBody,
  FlowSaveImageResponse,
  FlowUnattendedRequestBody,
  FlowUpdateRowRequestBody,
  FlowWriteRequestBody,
  FlowWriteTableRequestBody,
  GenerateImageRequestBody,
  GenerateImageRouteResponse,
  GenerateObjectsRequestBody,
  GenerateObjectsResponse,
  GenerateOptionsRequestBody,
  GenerateOptionsResponse,
  GenerateRequestBody,
  GenerateResponse,
  GenerateVideoRequestBody,
  GenerateVideoRouteResponse,
  ReferenceImagePayload,
  TakeAsked,
  UpdateRowResponse,
  VideoReferencePayload,
  WriteTableResponse,
} from "../../protocol/api.ts";
import { RefusedReplacement } from "../../protocol/canvasCompile.ts";
import { EXPORT_QUALITY, isSaveImageFormat, SAVE_IMAGE_FORMATS, takesQuality } from "../../protocol/canvasExports.ts";
import { parseClock } from "../../protocol/datePlaceholders.ts";
import { modelSettingValues } from "../../protocol/flowNodes.ts";
import { type ClassQuery, readClassQuery } from "../../protocol/loadClassNode.ts";
import { localDay, parseLocalDay } from "../../protocol/localDay.ts";
import type { MediaGraph } from "../../protocol/mediaValue.ts";
import { REFERENCE_LIMITS } from "../../protocol/referenceMentions.ts";
import { IF_NAME_TAKEN, isIfNameTaken } from "../../protocol/savedMedia.ts";
import type { TableShape } from "../../protocol/types.ts";
import { readTableShape } from "../../protocol/writeTableNode.ts";
import {
  declaresCanvasLayer,
  declaresCapability,
  type FlowDocument,
  FlowRequestError,
  performFlowAddRow,
  performFlowAddToNote,
  performFlowCanvasPicture,
  performFlowClassRows,
  performFlowContextScopes,
  performFlowFindImage,
  performFlowFindVideo,
  performFlowGenerate,
  performFlowGenerateObjects,
  performFlowGenerateOptions,
  performFlowImage,
  performFlowMatchDocuments,
  performFlowRead,
  performFlowReferenceNotes,
  performFlowSaveImage,
  performFlowUpdateRow,
  performFlowWrite,
  performFlowWriteTable,
  readFlowDocument,
  startFlowGenerateImage,
  startFlowGenerateVideo,
} from "../flowAccess.ts";
import { createFlowSolidRequests } from "../flowCanvasSolids.ts";
import { checkSavedDependencies } from "../flowDependencies.ts";
import { traceOf } from "../generationLog.ts";
import { grantCapability, isCapabilityGranted, revokeCapability, setUnattended } from "../grants.ts";
import { jobRunner } from "../jobRunner.ts";
import { receivedMedia } from "../mediaPicture.ts";
import { PathAccessError } from "../rootedFiles.ts";
import {
  acpHost,
  type EveryField,
  type Incoming,
  type RouteContext,
  sendDispatchError,
  sendTextError,
} from "./shared.ts";

// Every /api/flow/* body as it arrives: the union of every route's fields,
// each validated by its handler, since a body is whatever the client sent.
type IncomingFlowBody = Incoming<
  FlowWriteRequestBody &
    FlowAddRowRequestBody &
    FlowUpdateRowRequestBody &
    FlowWriteTableRequestBody &
    FlowAddToNoteRequestBody &
    FlowClassRowsRequestBody &
    FlowDependenciesRequestBody &
    FlowCanvasPictureRequestBody &
    FlowImageRequestBody &
    FlowSaveImageRequestBody &
    FlowReferenceNotesRequestBody &
    FlowGrantRequestBody &
    FlowGenerateOptionsRequestBody &
    FlowGenerateObjectsRequestBody &
    FlowUnattendedRequestBody
>;

export function mountFlowAccessRoutes(app: Hono, routes: RouteContext): void {
  const { spaceRoot, canvasPictures, editorSandbox } = routes;
  // What a Flow may touch, over HTTP: one route family, `kind` in the body
  // picking how the document's identity and declared capabilities are read
  // (flowAccess.ts).
  //
  // Every handler re-checks declared-and-granted against the file as it is
  // on disk right now — the client's own check only decides whether to
  // prompt, and is never trusted on its own. A sandboxed frame can't reach
  // these at all (opaque origin, no allow-same-origin).
  function flowRoute(
    name: string,
    handle: (c: Context, body: IncomingFlowBody, doc: FlowDocument) => Promise<Response>,
    onError: (c: Context, error: unknown) => Response = sendTextError,
  ): void {
    app.all(`/api/flow/${name}`, async (c) => {
      if (c.req.method !== "POST") return c.body(null, 405);
      try {
        const body = (await c.req.json()) as IncomingFlowBody;
        const doc = await readFlowDocument(spaceRoot, body.kind, body.path);
        return await handle(c, body, doc);
      } catch (error) {
        if (error instanceof FlowRequestError) return c.text(error.message, error.status);
        // A refusal from the path resolver already knows which status says
        // why — an unregistered library is a 404, a read-only one a 403 —
        // and flattening either to 500 would tell the client to retry
        // something that will never succeed.
        if (error instanceof PathAccessError) return c.text(error.message, error.status);
        return onError(c, error);
      }
    });
  }

  function requireString(value: unknown, name: string): string {
    if (typeof value !== "string") throw new FlowRequestError(400, `Missing ${name}`);
    return value;
  }

  function requireClassQuery(value: unknown): ClassQuery {
    try {
      return readClassQuery(value);
    } catch (error) {
      throw new FlowRequestError(400, error instanceof Error ? error.message : String(error));
    }
  }

  function requireTake(value: unknown): TakeAsked {
    if (value !== "new" && value !== "newest") throw new FlowRequestError(400, 'take must be "new" or "newest"');
    return value;
  }

  // A row's cells arrive whole or not at all: one that isn't text refuses
  // the row rather than writing the rest of it.
  function textRecord(value: unknown, name: string): Record<string, string> {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      throw new FlowRequestError(400, `Missing ${name}`);
    }
    if (Object.values(value).some((cell) => typeof cell !== "string")) {
      throw new FlowRequestError(400, "Every cell must be text");
    }
    return value as Record<string, string>;
  }

  // A start's id goes back with its job to every window listing it, so only
  // a short token is kept. It never changes what the job makes, so any other
  // value is left out rather than refusing the start.
  function readStartId(value: unknown): string | undefined {
    return typeof value === "string" && /^[\w-]{1,64}$/.test(value) ? value : undefined;
  }

  // An image as a run passes it, or the request refused.
  function requireImage(value: unknown, name: string): MediaGraph {
    const image = receivedMedia(value);
    if (!image) throw new FlowRequestError(400, `${name} isn't an image a run passes on`);
    return image;
  }

  // A Generate node's references, each with the pin it came in on; one sent
  // without a pin takes its place in the list as one.
  function readReferences(value: unknown): ReferenceImagePayload[] {
    return (Array.isArray(value) ? value : []).map((reference, index) => {
      const fields = (reference ?? {}) as { pin?: unknown; image?: unknown };
      const pin =
        typeof fields.pin === "number" && Number.isInteger(fields.pin) && fields.pin > 0 ? fields.pin : index + 1;
      return { pin, image: requireImage(fields.image, `image_${pin}`) };
    });
  }

  // A Generate Video's clips, each by its pin, its address and the digest
  // its read gave. Read field by field, as every field here is: one this
  // route doesn't name never reaches the server half.
  function readClipReferences(kind: "video" | "audio", value: unknown): VideoReferencePayload[] | undefined {
    if (value === undefined) return undefined;
    const limit = REFERENCE_LIMITS[kind];
    if (!Array.isArray(value)) throw new FlowRequestError(400, `${kind}References must be a list`);
    if (value.length > limit) throw new FlowRequestError(400, `At most ${limit} ${kind} references are allowed`);
    const pins = new Set<number>();
    return value.map((reference) => {
      const fields = (reference ?? {}) as { pin?: unknown; path?: unknown; digest?: unknown };
      const pin = fields.pin;
      if (typeof pin !== "number" || !Number.isInteger(pin) || pin < 1 || pin > limit || pins.has(pin)) {
        throw new FlowRequestError(400, `Each ${kind} reference needs a unique pin from 1 to ${limit}`);
      }
      pins.add(pin);
      const path = requireString(fields.path, `${kind} reference path`);
      if (!path) throw new FlowRequestError(400, `Missing ${kind} reference path`);
      const digest = requireString(fields.digest, `${kind} reference digest`);
      if (!/^[0-9a-f]{64}$/.test(digest))
        throw new FlowRequestError(400, `The ${kind} reference's digest must be a SHA-256 in hex`);
      return { pin, path, digest };
    });
  }

  // The last day an unattended leave holds. One already gone is refused: the
  // leave would be withdrawn the moment it was given.
  function lastDay(value: unknown): string | undefined {
    if (value === undefined) return undefined;
    if (typeof value !== "string" || !parseLocalDay(value)) {
      throw new FlowRequestError(400, "until must be a day, as YYYY-MM-DD");
    }
    if (value < localDay(new Date())) throw new FlowRequestError(400, `${value} has already passed`);
    return value;
  }

  flowRoute("dependencies", async (c, body, doc) => {
    if (!Array.isArray(body.nodeIds) || !body.nodeIds.every((id) => typeof id === "string")) {
      throw new FlowRequestError(400, "Expected a list of node ids");
    }
    if (
      body.picked !== undefined &&
      (!Array.isArray(body.picked) || !body.picked.every((id) => typeof id === "string"))
    ) {
      throw new FlowRequestError(400, "Expected a list of picked image node ids");
    }
    const clock = typeof body.now === "string" ? parseClock(body.now) : undefined;
    if (body.now !== undefined && !clock) throw new FlowRequestError(400, "Expected a local time with its offset");
    const { nodeIds, picked } = body;
    return c.json<FlowDependenciesResponse>(
      await checkSavedDependencies(spaceRoot, doc, nodeIds, c.req.raw.signal, { picked, clock }),
    );
  });

  flowRoute("read", async (c, body, doc) => {
    const targetPath = requireString(body.targetPath, "targetPath");
    return c.json<FlowReadResult>(await performFlowRead(spaceRoot, doc, targetPath, traceOf(body).run, canvasPictures));
  });

  // Each replacement whole, or the request refused: a layer half given would
  // draw as the file has it while the run thinks it replaced it.
  function requireReplacements(value: unknown): CanvasReplacement<MediaGraph>[] {
    if (!Array.isArray(value)) throw new FlowRequestError(400, "Missing replacements");
    return value.map((raw: unknown) => {
      const each = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
      const id = requireString(each.id, "a replacement's id");
      const name = typeof each.name === "string" ? each.name : id;
      if (typeof each.text === "string") return { id, name, text: each.text };
      if (each.image === undefined) {
        throw new FlowRequestError(400, `The replacement of "${name}" holds no image or text`);
      }
      return { id, name, image: requireImage(each.image, `The replacement of "${name}"`) };
    });
  }

  flowRoute("image", async (c, body, doc) => {
    const image = requireImage(body.image, "This");
    return c.json<FlowImageResponse>(await performFlowImage(spaceRoot, doc, image, traceOf(body).run));
  });

  const solidRequests = createFlowSolidRequests();
  flowRoute("canvas-picture", async (c, body, doc) => {
    const targetPath = requireString(body.targetPath, "targetPath");
    const replacements = requireReplacements(body.replacements);
    const { run } = traceOf(body);
    const preview = body.preview === true;
    const identity = [doc.kind, doc.subject, targetPath, run, preview, replacements];
    try {
      const response = await solidRequests(identity, body.drawn, (prepare) =>
        performFlowCanvasPicture(spaceRoot, doc, targetPath, replacements, run, canvasPictures, preview, prepare),
      );
      return c.json<FlowCanvasPictureResponse>(response);
    } catch (error) {
      if (error instanceof RefusedReplacement) throw new FlowRequestError(400, error.message);
      throw error;
    }
  });

  flowRoute("class-rows", async (c, body, doc) => {
    const targetPath = requireString(body.targetPath, "targetPath");
    const query = requireClassQuery(body.query);
    const result = await performFlowClassRows(spaceRoot, doc, targetPath, query, traceOf(body).run);
    return c.json<FlowClassRowsResponse>(result);
  });

  flowRoute("match-documents", async (c, body, doc) => {
    const targetPath = requireString(body.targetPath, "targetPath");
    const text = requireString(body.text, "text");
    return c.json<FlowMatchDocumentsResponse>(await performFlowMatchDocuments(spaceRoot, doc, targetPath, text));
  });

  flowRoute("reference-notes", async (c, body, doc) => {
    const node = requireString(body.node, "node");
    const query = {
      text: requireString(body.text, "text"),
      children: body.children === undefined ? undefined : requireClassQuery(body.children),
    };
    return c.json<FlowReferenceNotesResponse>(
      await performFlowReferenceNotes(spaceRoot, doc, node, query, traceOf(body).run),
    );
  });

  flowRoute("write", async (c, body, doc) => {
    const targetPath = requireString(body.targetPath, "targetPath");
    const content = typeof body.content === "string" ? body.content : "";
    await performFlowWrite(spaceRoot, doc, targetPath, content);
    return c.body(null, 204);
  });

  flowRoute("save-image", async (c, body, doc) => {
    const { type, quality, ifNameTaken } = body as Incoming<FlowSaveImageRequestBody>;
    if (!isSaveImageFormat(type))
      throw new FlowRequestError(400, `type must be one of ${SAVE_IMAGE_FORMATS.join(", ")}`);
    const { min, max } = EXPORT_QUALITY;
    if (quality !== undefined) {
      const fits = takesQuality(type) && Number.isInteger(quality) && Number(quality) >= min && Number(quality) <= max;
      if (!fits) throw new FlowRequestError(400, `quality is a whole number from ${min} to ${max}, not for a PNG`);
    }
    if (!isIfNameTaken(ifNameTaken)) {
      throw new FlowRequestError(400, `ifNameTaken must be one of ${IF_NAME_TAKEN.join(", ")}`);
    }
    return c.json<FlowSaveImageResponse>(
      await performFlowSaveImage(spaceRoot, doc, {
        targetPath: requireString(body.targetPath, "targetPath"),
        image: requireImage(body.image, "This"),
        type,
        ...(quality === undefined ? {} : { quality: Number(quality) }),
        ifNameTaken,
        run: traceOf(body).run,
      }),
    );
  });

  flowRoute("add-row", async (c, body, doc) => {
    const targetPath = requireString(body.targetPath, "targetPath");
    const row = textRecord(body.values, "values");
    return c.json<AddRowResponse>(await performFlowAddRow(spaceRoot, doc, targetPath, row));
  });

  flowRoute("update-row", async (c, body, doc) => {
    const targetPath = requireString(body.targetPath, "targetPath");
    const match = textRecord(body.match, "match");
    const values = textRecord(body.values, "values");
    const { place, id, onlyUnchanged } = body;
    if (place !== undefined && !(Number.isInteger(place) && (place as number) >= 0)) {
      throw new FlowRequestError(400, "place must be a whole number from 0");
    }
    if (id !== undefined && (typeof id !== "string" || !id)) throw new FlowRequestError(400, "id must be text");
    if (onlyUnchanged !== undefined && typeof onlyUnchanged !== "boolean") {
      throw new FlowRequestError(400, "onlyUnchanged must be true or false");
    }
    const request = {
      match,
      values,
      ...(place === undefined ? {} : { place: place as number }),
      ...(id === undefined ? {} : { id: id as string }),
      ...(onlyUnchanged ? { onlyUnchanged: true } : {}),
    };
    return c.json<UpdateRowResponse>(await performFlowUpdateRow(spaceRoot, doc, targetPath, request));
  });

  flowRoute("write-table", async (c, body, doc) => {
    const targetPath = requireString(body.targetPath, "targetPath");
    let shape: TableShape;
    try {
      shape = readTableShape(body.shape);
    } catch (error) {
      throw new FlowRequestError(400, error instanceof Error ? error.message : String(error));
    }
    if (!Array.isArray(body.rows)) throw new FlowRequestError(400, "Missing rows");
    const rows = body.rows.map((row: unknown) => textRecord(row, "row"));
    return c.json<WriteTableResponse>(await performFlowWriteTable(spaceRoot, doc, targetPath, shape, rows));
  });

  flowRoute("add-to-note", async (c, body, doc) => {
    const targetPath = requireString(body.targetPath, "targetPath");
    const text = requireString(body.text, "text");
    const mode = body.affixMode;
    if (mode !== "prepend" && mode !== "append") {
      throw new FlowRequestError(400, "affixMode must be prepend or append");
    }
    await performFlowAddToNote(spaceRoot, doc, targetPath, text, mode);
    return c.body(null, 204);
  });

  // The consent pair. Grant only ever follows a human act naming the target —
  // the prompt's Allow click, or a drag of that exact file onto a Flow (docs/
  // protocol.md, Permission model); capabilities are user-granted, never
  // agent-granted.
  //
  // Both re-validate the key against the declarations, and against the paths
  // its wired pins could bring, so a tampered client can't record, or clear,
  // a capability the document never asked for.
  //
  // A canvas's layer is asked for as the canvas draws it now. A revoke also
  // takes any key already granted, so a layer the canvas has since dropped
  // can still be cleared.
  for (const [name, apply] of [
    ["grant", grantCapability],
    ["revoke", revokeCapability],
  ] as const) {
    flowRoute(name, async (c, body, doc) => {
      const key = requireString(body.capabilityKey, "capabilityKey");
      const asked =
        declaresCapability(doc, key) ||
        (await declaresCanvasLayer(spaceRoot, doc, key)) ||
        (name === "revoke" && (await isCapabilityGranted(spaceRoot, doc.subject, key)));
      if (!asked) throw new FlowRequestError(400, `${doc.label} doesn't declare "${key}"`);
      await apply(spaceRoot, doc.subject, key);
      return c.body(null, 204);
    });
  }

  // A Flow's leave to run unattended — consent of the same kind, set only by
  // a human in that Flow's Permissions panel.
  flowRoute("unattended", async (c, body, doc) => {
    if (typeof body.allowed !== "boolean") throw new FlowRequestError(400, "allowed must be a boolean");
    await setUnattended(spaceRoot, doc.subject, body.allowed, lastDay(body.until));
    return c.body(null, 204);
  });

  // Only a local editor request can supply an agent host. The
  // Flow's grants are still checked, including after a wait.
  flowRoute(
    "generate",
    async (c, body, doc) => {
      return c.json<GenerateResponse>(
        await performFlowGenerate(spaceRoot, doc, body as GenerateRequestBody, c.req.raw.signal, (agent) => {
          const site = c.req.header("sec-fetch-site");
          if (c.req.header("origin") !== new URL(c.req.url).origin || (site && site !== "same-origin"))
            throw new FlowRequestError(403, "Use a connected provider from the local editor.");
          const host = acpHost(routes, agent);
          if (editorSandbox && host?.available(spaceRoot, editorSandbox)) return host.completeText;
        }),
      );
    },
    sendDispatchError,
  );

  // What a Generate Image asks for, to make it or to find it made. `take`
  // means nothing to a find, which answers the newest.
  function readImageRequest(body: IncomingFlowBody): GenerateImageRequestBody {
    const request = body as Incoming<FlowGenerateImageRequestBody>;
    return {
      folder: requireString(request.folder, "folder"),
      prompt: requireString(request.prompt, "prompt"),
      references: readReferences(request.references),
      model: typeof request.model === "string" ? request.model : undefined,
      aspectRatio: typeof request.aspectRatio === "string" ? request.aspectRatio : undefined,
      resolution: typeof request.resolution === "string" ? request.resolution : undefined,
      seed: typeof request.seed === "string" ? request.seed : undefined,
      take: requireTake(request.take),
      prefix: typeof request.prefix === "string" ? request.prefix : undefined,
      prefixTyped: typeof request.prefixTyped === "string" ? request.prefixTyped : undefined,
      startId: readStartId(request.startId),
      run: traceOf(request).run,
      node: traceOf(request).node,
    } satisfies EveryField<GenerateImageRequestBody>;
  }

  function readVideoRequest(body: IncomingFlowBody): GenerateVideoRequestBody {
    const request = body as Incoming<FlowGenerateVideoRequestBody>;
    const optional = (value: unknown) => (typeof value === "string" ? value : undefined);
    const frame = (value: unknown, name: string) => (value == null ? undefined : requireImage(value, name));
    return {
      folder: requireString(request.folder, "folder"),
      prompt: requireString(request.prompt, "prompt"),
      startFrame: frame(request.startFrame, "startFrame"),
      endFrame: frame(request.endFrame, "endFrame"),
      references: readReferences(request.references),
      videoReferences: readClipReferences("video", request.videoReferences),
      audioReferences: readClipReferences("audio", request.audioReferences),
      model: optional(request.model),
      aspectRatio: optional(request.aspectRatio),
      resolution: optional(request.resolution),
      duration: optional(request.duration),
      take: requireTake(request.take),
      prefix: optional(request.prefix),
      prefixTyped: optional(request.prefixTyped),
      modelSettings: modelSettingValues(request.modelSettings),
      startId: readStartId(request.startId),
      run: traceOf(request).run,
      node: traceOf(request).node,
    } satisfies EveryField<GenerateVideoRequestBody>;
  }

  // An image made within the request comes back in it, and a request's own
  // abort stops that call. An image a provider makes as a job is answered
  // once the job is recorded, as a clip is.
  flowRoute("generate-image", async (c, body, doc) => {
    const started = await startFlowGenerateImage(spaceRoot, doc, readImageRequest(body), c.req.raw.signal);
    if ("found" in started) return c.json<GenerateImageRouteResponse>(started.found);
    await jobRunner().watched([started.job.id]);
    return c.json<GenerateImageRouteResponse>({ job: started.job.id, take: started.take, resumed: started.resumed });
  });

  // Answers once the job is recorded, so no request holds a connection for a
  // clip's minutes: the run waits on the job through /api/jobs, and the host
  // saves the clip whether or not it still waits.
  flowRoute("generate-video", async (c, body, doc) => {
    const started = await startFlowGenerateVideo(spaceRoot, doc, readVideoRequest(body));
    if ("found" in started) return c.json<GenerateVideoRouteResponse>(started.found);
    await jobRunner().watched([started.job.id]);
    return c.json<GenerateVideoRouteResponse>({ job: started.job.id, take: started.take, resumed: started.resumed });
  });

  flowRoute("find-image", async (c, body, doc) =>
    c.json<FlowFindImageResponse>(await performFlowFindImage(spaceRoot, doc, readImageRequest(body))),
  );

  flowRoute("find-video", async (c, body, doc) =>
    c.json<FlowFindVideoResponse>(await performFlowFindVideo(spaceRoot, doc, readVideoRequest(body))),
  );

  flowRoute("context-scopes", async (c, body, doc) =>
    c.json<ContextScopesResponse>(await performFlowContextScopes(spaceRoot, doc, body.context)),
  );

  flowRoute(
    "generate-options",
    async (c, body, doc) =>
      c.json<GenerateOptionsResponse>(
        await performFlowGenerateOptions(spaceRoot, doc, body as GenerateOptionsRequestBody, c.req.raw.signal),
      ),
    sendDispatchError,
  );

  flowRoute(
    "generate-objects",
    async (c, body, doc) =>
      c.json<GenerateObjectsResponse>(
        await performFlowGenerateObjects(spaceRoot, doc, body as GenerateObjectsRequestBody, c.req.raw.signal),
      ),
    sendDispatchError,
  );
}
