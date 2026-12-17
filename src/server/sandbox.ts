// The sandbox broker's server half: given a request's `kind` and document
// path, the grant subject its approvals are checked against (grants.ts) and
// which capabilities the document declares — a Flow's, derived from its
// graph.
//
// The /api/sandbox/* routes do nothing kind-specific themselves: everything
// that differs between kinds is a row in KINDS below, so another kind is
// another row, not another set of handlers.
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { findSpaceId, loadGlobalConfig } from "../config/loadConfig.ts";
import {
  type AddRowResponse,
  type CanvasLayerRead,
  type CanvasReplacement,
  type ClipFacts,
  type ContextScopesResponse,
  EFFORT_LEVELS,
  type GenerateImageRequestBody,
  type GenerateImageResponse,
  type GenerateObjectsRequestBody,
  type GenerateObjectsResponse,
  type GenerateOptionsRequestBody,
  type GenerateOptionsResponse,
  type GenerateRequestBody,
  type GenerateResponse,
  type GenerateVideoRequestBody,
  type GenerateVideoResponse,
  isEffortLevel,
  type ReferenceImagePayload,
  type RootPathsResponse,
  type SandboxKind,
  type SandboxMatchDocumentsResponse,
  type SandboxReadResult,
  type SandboxUpdateRowRequestBody,
  type UpdateRowResponse,
  type VideoReferencePayload,
  type WriteTableResponse,
} from "../protocol/api.ts";
import { generationEffort, substituteVariables } from "../protocol/dispatchAction.ts";
import { columnAddresses } from "../protocol/flowExecutors.ts";
import { capabilityDigest } from "../protocol/flowFile.ts";
import type { AffixMode, FrameKind } from "../protocol/flowNodes.ts";
import {
  columnCapabilityOfKey,
  computeFlowCapabilities,
  type GenerationUse,
  modelSettingValues,
  nodesLeftOut,
  pathClasses,
  rowColumnUses,
  seedForTake,
  type WiredAccess,
  type WiredPin,
  wiredCapability,
  wiredCapabilityOfKey,
  wiredPathAccess,
} from "../protocol/flowNodes.ts";
import { createGlossaryIndex, resolveGlossaryName } from "../protocol/glossaryNames.ts";
import { callImageModel } from "../protocol/imageGeneration.ts";
import { isImageResolution } from "../protocol/imageResolution.ts";
import type { ClassQuery, ClassQueryResult } from "../protocol/loadClassNode.ts";
import { addTextToNote } from "../protocol/markdownTitle.ts";
import { documentsNamedIn, type NamedDocument } from "../protocol/matchDocumentsNode.ts";
import { stampTableDates } from "../protocol/metadata.ts";
import { textCallOf } from "../protocol/modelProvider.ts";
import type { MentionKind } from "../protocol/referenceMentions.ts";
import {
  formatRootPath,
  formatWrittenPath,
  isDeclaredAddress,
  isHiddenPath,
  readWrittenPath,
  resolveDeclaredPath,
} from "../protocol/relativeReference.ts";
import {
  RESOLVE_REFERENCES_NODE_TYPE,
  type ReferenceQuery,
  type ReferenceSelection,
  type ReferenceSource,
  referenceSource,
} from "../protocol/resolveReferencesNode.ts";
import {
  dirnameOf,
  formatDeclaredPath,
  formatRootedPath,
  isLibraryRoot,
  parseRootedPath,
  type RootedPath,
} from "../protocol/rootedPath.ts";
import type { ScopeFolders } from "../protocol/scopes.ts";
import { parseTableFile } from "../protocol/tableFile.ts";
import { serializeTableFile } from "../protocol/tableHtml.ts";
import {
  audioMediaTypeForPath,
  type ContextFile,
  type ContextMessage,
  type ContextSent,
  emptyTable,
  extensionForMediaType,
  type FlowGraph,
  type FlowReadClassCapability,
  type FlowReadColumnCapability,
  type FlowWriteColumnCapability,
  flowCapabilityKey,
  holdsPath,
  isCanvasFile,
  isClassFile,
  isColumnCapability,
  isFlowFile,
  isInlineImage,
  isMarkdownFile,
  isNewerFormatVersion,
  isTableFile,
  newTableRow,
  noFileAt,
  notAVideo,
  RASTER_IMAGE_EXTENSIONS,
  type RasterImageMediaType,
  rasterImageMediaTypeForPath,
  rowWithId,
  type TableColumn,
  type TableFile,
  type TableRow,
  type TableShape,
  videoMediaTypeForPath,
} from "../protocol/types.ts";
import { type DeclaredVideoInputs, imageJobSettings, jobSettings, startVideoJob } from "../protocol/videoGeneration.ts";
import { resolutionName, resolutionShortSide, resolutionSize } from "../protocol/videoResolution.ts";
import { runGenerate, runGenerateObjects, runGenerateOptions } from "./actionHandler.ts";
import { canvasLayerReads, drawCanvasFor, findCanvas, RefusedReplacement, UndrawableCanvas } from "./canvasPicture.ts";
import { type CanvasPictureStore, createDiskCanvasPictureStore } from "./canvasPictureStore.ts";
import { classRows, queryClassRows } from "./classRows.ts";
import { type ContextLook, lookFurther, refusesTools } from "./contextLook.ts";
import { findResult, highestTake, pickTake, resultStart, saveResult } from "./generatedResults.ts";
import { type CallFacts, recordCall, recordRead, spaceIdOf, traceOf } from "./generationLog.ts";
import { type GrantSubject, grantedCapabilities, grantPath, isCapabilityGranted } from "./grants.ts";
import { withHeaderReader } from "./headerReader.ts";
import { writeDocument } from "./history.ts";
import { inlinePicture } from "./imageProcessor.ts";
import { type JobOutcome, type JobRunner, jobRunner, type NewJob } from "./jobRunner.ts";
import { type JobRecord, jobSummary } from "./jobs.ts";
import { type ResolvedImageModel, type ResolvedVideoModel, resolveImageModel } from "./mediaModels.ts";
import { type ModelSupport, modelSupport, supportWith } from "./modelSupport.ts";
import {
  type ContextAllows,
  type ContextPlace,
  contextScopes,
  createPictureBudget,
  type PictureBudget,
  placeContext,
  readContext,
} from "./pathContext.ts";
import { readFlowFile } from "./readFlowFile.ts";
import { keptReferences, ReferencesRefused } from "./referenceImages.ts";
import { readReferenceNotes } from "./referenceNotes.ts";
import { resolveHeldPath } from "./rootedFiles.ts";
import { recordDocumentChange } from "./saveDocument.ts";
import { readSpaceFile, resolveWithinSpace, withFileLock, writeFileAtomic } from "./spaceFiles.ts";
import { walkSpace } from "./spaceWalk.ts";
import { isPrivateFile, listRootPaths, rootScopesOnDisk } from "./tree.ts";
import { readClipHeader, UnreadableVideoFormat } from "./videoFormat.ts";

// One declared capability, kind-agnostic: its grant key, plus the type and
// target address the read and write routes match a request against.
export interface SandboxCapability {
  key: string;
  type: string;
  path?: string;
  // A column grant's column id, beside its Table's `path`.
  column?: string;
}

export interface SandboxDocument {
  kind: SandboxKind;
  // The grant key (grants.ts) of the file the request named.
  path: string;
  subject: GrantSubject;
  // "This flow" — the subject of a refusal message.
  label: string;
  capabilities: SandboxCapability[];
  // What the document's wired path pins may ask for, beyond `capabilities`:
  // a path a wire chose is no declaration, so it is allowed by the pin and
  // asked for per file, or for a context per scope. Empty for a document
  // with no such pin.
  wired: ReadonlySet<WiredPin>;
  // The columns a Button's rows hand a node in a zone, by access: allowed
  // for whichever Table a toolkit runs in, which the graph never names.
  rowColumns: readonly { access: WiredAccess; column: string }[];
  // The Classes, by address, whose notes a Load Class hands a node's wired
  // path: a read of one of them is allowed by the Class's grant.
  classNotes: readonly string[];
  referenceSources: ReadonlyMap<string, ReferenceSource>;
}

// A request the broker refuses before touching anything: a malformed body,
// a kind the path doesn't match, an undeclared capability (400), or a
// declared one the user hasn't granted (403).
// 502 is a provider that failed the call, as opposed to a request pragma
// refused.
export class SandboxRequestError extends Error {
  readonly status: 400 | 403 | 404 | 502;

  constructor(status: 400 | 403 | 404 | 502, message: string) {
    super(message);
    this.status = status;
  }
}

interface KindRow {
  isFile(filePath: string): boolean;
  read(filePath: string): Promise<FlowGraph>;
  // `docPath` is the document's path in the space, which its paths are read
  // from.
  describe(
    graph: FlowGraph,
    docPath: string,
  ): {
    contentHash: string;
    capabilities: SandboxCapability[];
    wired: ReadonlySet<WiredPin>;
    rowColumns: readonly { access: WiredAccess; column: string }[];
    classNotes: readonly string[];
    referenceSources: ReadonlyMap<string, ReferenceSource>;
  };
}

// Each Class's address, once; one whose path names nothing gives none.
function classAddresses(capabilities: Iterable<FlowReadClassCapability>, docPath: string): string[] {
  const addresses = new Set<string>();
  for (const capability of capabilities) {
    try {
      addresses.add(formatDeclaredPath(resolveDeclaredPath(dirnameOf(docPath), capability.path)));
    } catch {
      // Its Load Class fails; it hands on nothing.
    }
  }
  return [...addresses];
}

const KINDS: Record<SandboxKind, KindRow> = {
  flow: {
    isFile: isFlowFile,
    read: async (filePath) => (await readFlowFile(filePath)).graph,
    describe(graph, docPath) {
      const referenceSources = new Map<string, ReferenceSource>();
      const skipped = nodesLeftOut(graph);
      for (const node of graph.nodes) {
        if (node.type !== RESOLVE_REFERENCES_NODE_TYPE || skipped.has(node.id)) continue;
        const source = referenceSource(node.config);
        if (source) referenceSources.set(node.id, source);
      }
      return {
        referenceSources,
        contentHash: capabilityDigest(graph),
        capabilities: computeFlowCapabilities(graph, docPath).map((capability) => ({
          key: flowCapabilityKey(capability),
          type: capability.type,
          path: "path" in capability ? capability.path : undefined,
          ...(isColumnCapability(capability) ? { column: capability.column } : {}),
        })),
        wired: wiredPathAccess(graph),
        rowColumns: rowColumnUses(graph),
        classNotes: classAddresses(pathClasses(graph).values(), docPath),
      };
    },
  },
};

function isSandboxKind(value: unknown): value is SandboxKind {
  return typeof value === "string" && Object.keys(KINDS).includes(value);
}

/** Reads the document a broker request names. A kind the path's extension
 * doesn't match is refused: a request can't borrow one kind's rules for a
 * file of another. Given its `graph`, read already, the document is that
 * graph and the file isn't read again. */
export async function readSandboxDocument(
  spaceRoot: string,
  kind: unknown,
  relativePath: unknown,
  graph?: FlowGraph,
): Promise<SandboxDocument> {
  if (!isSandboxKind(kind)) throw new SandboxRequestError(400, "Unknown sandbox kind");
  if (typeof relativePath !== "string" || !relativePath) throw new SandboxRequestError(400, "Missing path");
  const row = KINDS[kind];
  if (!row.isFile(relativePath)) throw new SandboxRequestError(400, `Not a ${kind} document: ${relativePath}`);
  const filePath = resolveWithinSpace(spaceRoot, relativePath);
  const docPath = grantPath(spaceRoot, filePath);
  const described = row.describe(graph ?? (await row.read(filePath)), docPath);
  const { contentHash, ...access } = described;
  const subject = { path: docPath, contentHash };
  return { kind, path: docPath, subject, label: `This ${kind}`, ...access };
}

/** The declaration of `type` a request for `target` falls under, if any:
 * one naming the file itself or its folder — flat containment, matching a
 * Flow's folder nodes' non-recursive listing.
 *
 * Compared as addresses, so a request finds its declaration however either
 * spells the path, and a library's file only matches a declaration naming
 * that library. */
function declaredFor(doc: SandboxDocument, type: string, target: RootedPath): SandboxCapability | undefined {
  const address = formatDeclaredPath(target);
  const folder = target.path === "" ? undefined : formatDeclaredPath(folderOf(target));
  return doc.capabilities.find(
    (capability) => capability.type === type && (capability.path === address || capability.path === folder),
  );
}

/** The declared read `target` falls under, if any: the file or its folder. */
export function findReadCapability(doc: SandboxDocument, target: RootedPath): SandboxCapability | undefined {
  return declaredFor(doc, "readFile", target);
}

/** The SHA-256 of a file's bytes, as hex, read through rather than held. */
export async function fileDigest(filePath: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(filePath)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

// A clip's facts and digest, never its bytes: a run hands the clip on by
// reference, and whoever sends it reads the bytes then (protocol.md's Ports
// and types).
async function readClip(filePath: string, mediaType: string, shown: string): Promise<ClipFacts> {
  try {
    const header = await withHeaderReader(filePath, (read, size) => readClipHeader(mediaType, read, size));
    const { width, height, duration, frameRate, variableFrameRate } = header;
    const digest = await fileDigest(filePath);
    return { mediaType, digest, width, height, duration, frameRate, variableFrameRate };
  } catch (error) {
    if (error instanceof UnreadableVideoFormat) throw new SandboxRequestError(400, `"${shown}": ${error.message}`);
    throw error;
  }
}

// A raster image as a run carries it: base64, in a type a model takes.
async function imageValue(mediaType: RasterImageMediaType, data: Uint8Array, shown: string) {
  try {
    const picture = await inlinePicture({ mediaType, data });
    const bytes = Buffer.from(picture.data.buffer, picture.data.byteOffset, picture.data.byteLength);
    return { mediaType: picture.mediaType, data: bytes.toString("base64") };
  } catch (error) {
    throw new SandboxRequestError(400, `"${shown}": ${error instanceof Error ? error.message : error}`);
  }
}

// A generation's result as its run is handed it.
async function resultImage(name: string, data: Buffer): Promise<{ mediaType: string; data: string }> {
  const mediaType = rasterImageMediaTypeForPath(name);
  if (!mediaType) return { mediaType: "application/octet-stream", data: data.toString("base64") };
  return imageValue(mediaType, data, name);
}

/** Reads a granted target, parsed by its kind. `resolvedTargetPath` is a
 * rooted path (the space written bare), already
 * resolved from its document-relative form; the rooted resolver, not the
 * space's, lands a library path in its own root and refuses an unregistered
 * library.
 *
 * Only raster images, audio and video are read from a library. Listing a
 * library for display gives no authority to hand its documents to a run.
 */
export async function readSandboxTarget(spaceRoot: string, resolvedTargetPath: string): Promise<SandboxReadResult> {
  const { filePath, rooted } = resolveHeldPath(spaceRoot, resolvedTargetPath, "read");
  const inLibrary = isLibraryRoot(rooted.root);

  try {
    const mediaType = rasterImageMediaTypeForPath(filePath);
    if (mediaType) {
      return { kind: "image", ...(await imageValue(mediaType, await readFile(filePath), resolvedTargetPath)) };
    }
    const videoType = videoMediaTypeForPath(filePath);
    if (videoType) return { kind: "video", ...(await readClip(filePath, videoType, resolvedTargetPath)) };
    const audioType = audioMediaTypeForPath(filePath);
    if (audioType) return { kind: "audio", mediaType: audioType, digest: await fileDigest(filePath) };
    // Not readTableFile: it reads a file that isn't there as an empty one,
    // and a Flow would run on nothing. Blank or unparseable text still reads
    // as empty, as it does there. Through the space read, so a private one is
    // refused as a private note is.
    if (!inLibrary && isTableFile(filePath)) {
      const table = parseTableFile(await readSpaceFile(spaceRoot, rooted.path)) ?? emptyTable();
      return { kind: "table", columns: table.columns, rows: table.rows };
    }

    if (inLibrary) {
      throw new SandboxRequestError(
        400,
        `Only raster images, audio and video clips can be read from a library: "${resolvedTargetPath}"`,
      );
    }
    return { kind: "text", content: await readSpaceFile(spaceRoot, rooted.path) };
  } catch (error) {
    // A graph keeps a path after its file moves or goes, and the raw ENOENT
    // names the absolute path on disk rather than the one the graph stores.
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new SandboxRequestError(404, noFileAt(resolvedTargetPath));
    }
    throw error;
  }
}

// ── Performing a granted capability ─────────────────────────────────────
//
// The enforcement half, kept here rather than inside the /api/sandbox/*
// route closures so a second caller can't get a second copy of it: the
// headless Flow runner (flowRun.ts) calls these rather than re-deriving the
// checks, since server-side enforcement only holds while there is one
// implementation of it.

async function requireGranted(spaceRoot: string, doc: SandboxDocument, key: string): Promise<void> {
  if (!(await isCapabilityGranted(spaceRoot, doc.subject, key))) {
    throw new SandboxRequestError(403, `${doc.label} hasn't been granted "${key}"`);
  }
}

/** Where a path a request names leads, read from the document's folder as
 * the document's own paths are, before any capability is matched. */
function resolveDeclared(doc: SandboxDocument, declaredPath: string): RootedPath {
  try {
    return resolveDeclaredPath(dirnameOf(doc.path), declaredPath);
  } catch (error) {
    throw new SandboxRequestError(400, error instanceof Error ? error.message : String(error));
  }
}

/** The capability a wired path asks for, when the document has a pin a wire
 * could bring it on. It is no declaration: its key is as good as a user's
 * allowing it. */
function wiredRequest(
  doc: SandboxDocument,
  access: WiredAccess | GenerationUse | "class" | "documents",
  target: RootedPath,
): SandboxCapability | undefined {
  const capability = wiredCapability(doc.wired, access, formatDeclaredPath(target));
  return capability && { key: flowCapabilityKey(capability), type: capability.type, path: capability.path };
}

function folderOf(target: RootedPath): RootedPath {
  return { root: target.root, path: dirnameOf(target.path) };
}

/** Refuses a write of `target` the document doesn't declare, or hasn't been
 * granted: every write the sandbox makes asks here, by the same match. A
 * wired path asks for its file, or for its folder when a node writes into
 * one, so either key allows the write once granted. */
async function requireWrite(spaceRoot: string, doc: SandboxDocument, target: RootedPath, asked: string): Promise<void> {
  const candidates = [
    declaredFor(doc, "writeDocument", target),
    wiredRequest(doc, "write", target),
    target.path === "" ? undefined : wiredRequest(doc, "write", folderOf(target)),
  ].filter((capability) => capability !== undefined);
  if (candidates.length === 0) throw new SandboxRequestError(400, `${doc.label} doesn't declare a write of "${asked}"`);
  for (const capability of candidates) {
    if (await isCapabilityGranted(spaceRoot, doc.subject, capability.key)) return;
  }
  if (await columnGrantCovers(spaceRoot, doc, "writeColumn", target)) return;
  throw new SandboxRequestError(403, `${doc.label} hasn't been granted "${candidates[0].key}"`);
}

/** Whether a granted column grant reaches `target`: the Table's column names
 * it as the request comes, read as a run hands the column on
 * (docs/protocol.md, For Each zones). Checked against the Table on disk, so
 * a value changed since the run read the row reaches only what it says now. */
async function columnGrantCovers(
  spaceRoot: string,
  doc: SandboxDocument,
  type: "readColumn" | "writeColumn",
  target: RootedPath,
): Promise<boolean> {
  const address = formatDeclaredPath(target);
  const declared = doc.capabilities.flatMap((capability) =>
    capability.type === type && capability.path !== undefined && capability.column !== undefined
      ? [{ key: capability.key, path: capability.path, column: capability.column, granted: false }]
      : [],
  );
  // A Button's column grant is no declaration: it is found among the keys
  // granted, each naming the Table it was asked in.
  const fromRows =
    doc.rowColumns.length === 0
      ? []
      : (await grantedCapabilities(spaceRoot, doc.subject)).flatMap((key) => {
          const capability = rowColumnOf(doc, key);
          return capability?.type === type
            ? [{ key, path: capability.path, column: capability.column, granted: true }]
            : [];
        });
  for (const candidate of [...declared, ...fromRows]) {
    if (!candidate.granted && !(await isCapabilityGranted(spaceRoot, doc.subject, candidate.key))) continue;
    const table = parseRootedPath(candidate.path);
    if (table.root !== "space") continue;
    const raw = await readSpaceFile(spaceRoot, table.path).catch(() => undefined);
    const file = raw === undefined ? undefined : parseTableFile(raw);
    if (file && columnAddresses(doc.path, candidate.path, file, candidate.column).has(address)) return true;
  }
  return false;
}

/** Whether a granted Class grant reaches `target`: a Class whose notes a
 * Load Class hands a node holds it as the request comes, read on disk, so a
 * note that left the Class since the run read it is reached no more. */
async function classGrantCovers(spaceRoot: string, doc: SandboxDocument, target: RootedPath): Promise<boolean> {
  if (target.root !== "space") return false;
  const wanted = formatRootedPath(target);
  for (const address of doc.classNotes) {
    if (!(await isCapabilityGranted(spaceRoot, doc.subject, `readClass:${address}`))) continue;
    const held = parseRootedPath(address);
    if (held.root !== "space") continue;
    const rows = await classRows(spaceRoot, held.path).catch(() => []);
    if (rows.some((row) => row.path === wanted)) return true;
  }
  return false;
}

/** A column grant a Button's rows may ask for: a column the graph's Button
 * zones use with that access, in a Table of the space, by its address in
 * its one spelling. */
function rowColumnOf(
  doc: SandboxDocument,
  key: string,
): FlowReadColumnCapability | FlowWriteColumnCapability | undefined {
  const capability = columnCapabilityOfKey(key);
  const access = capability?.type === "readColumn" ? "read" : "write";
  if (!capability || !doc.rowColumns.some((use) => use.access === access && use.column === capability.column)) {
    return undefined;
  }
  if (!isDeclaredAddress(capability.path)) return undefined;
  const table = parseRootedPath(capability.path);
  return table.root === "space" && isTableFile(table.path) && !isHiddenPath(table.path) ? capability : undefined;
}

/** Whether the document may be asked to grant `key`: a capability it
 * declares, or a wired path its pins could bring. The consent routes check
 * this, so a tampered client can't record or clear one it never asked for. */
export function declaresCapability(doc: SandboxDocument, key: string): boolean {
  return (
    doc.capabilities.some((candidate) => candidate.key === key) ||
    wiredCapabilityOfKey(doc.wired, key) !== undefined ||
    rowColumnOf(doc, key) !== undefined
  );
}

/** Reads a target the document declares, or one a wire chose, and has been
 * granted. Throws SandboxRequestError when it allows no such read, or allows
 * one that nobody has approved. */
export async function performSandboxRead(
  spaceRoot: string,
  doc: SandboxDocument,
  targetPath: string,
  run?: string,
  pictures: CanvasPictureStore = createDiskCanvasPictureStore(),
): Promise<SandboxReadResult> {
  const target = await requireReadable(spaceRoot, doc, targetPath);
  const canvas = target.root === "space" && isCanvasFile(target.path);
  const { read, layers } = canvas
    ? await readCanvasPicture(spaceRoot, doc, target, pictures)
    : { read: await readSandboxTarget(spaceRoot, formatRootedPath(target)), layers: [] };
  if (run !== undefined) {
    for (const path of [formatRootedPath(target), ...layers]) {
      await recordRead(spaceIdOf(spaceRoot), { flow: doc.path, run, path });
    }
  }
  return read;
}

// The target a read names, once the document declares the read, or a wire
// chose it, and it is granted.
async function requireReadable(spaceRoot: string, doc: SandboxDocument, targetPath: string): Promise<RootedPath> {
  const target = resolveDeclared(doc, targetPath);
  const declared = findReadCapability(doc, target);
  if (declared) await requireGranted(spaceRoot, doc, declared.key);
  else if (
    !(await columnGrantCovers(spaceRoot, doc, "readColumn", target)) &&
    !(await classGrantCovers(spaceRoot, doc, target))
  ) {
    const wired = wiredRequest(doc, "read", target);
    if (!wired) throw new SandboxRequestError(400, `${doc.label} doesn't declare a read of "${targetPath}"`);
    await requireGranted(spaceRoot, doc, wired.key);
  }
  return target;
}

/** A canvas's picture with `replacements` drawn in place of their layers,
 * for this run alone: read as performSandboxRead reads the canvas, except
 * that a replaced image layer's own image is never read, so it needs no
 * grant. */
export async function performSandboxCanvasPicture(
  spaceRoot: string,
  doc: SandboxDocument,
  targetPath: string,
  replacements: readonly CanvasReplacement[],
  run?: string,
  pictures: CanvasPictureStore = createDiskCanvasPictureStore(),
): Promise<SandboxReadResult> {
  const target = await requireReadable(spaceRoot, doc, targetPath);
  if (target.root !== "space" || !isCanvasFile(target.path)) {
    throw new SandboxRequestError(400, `"${targetPath}" isn't a canvas`);
  }
  const { read, layers } = await readCanvasPicture(spaceRoot, doc, target, pictures, replacements);
  if (run !== undefined) {
    for (const path of [formatRootedPath(target), ...layers]) {
      await recordRead(spaceIdOf(spaceRoot), { flow: doc.path, run, path });
    }
  }
  return read;
}

/** A canvas as a run reads it: its flattened picture, drawn only once each
 * image its layers draw is allowed too, so a grant of the canvas never reads
 * an image nobody allowed. Answers the picture and the images it read. */
async function readCanvasPicture(
  spaceRoot: string,
  doc: SandboxDocument,
  target: RootedPath,
  pictures: CanvasPictureStore,
  replacements: readonly CanvasReplacement[] = [],
): Promise<{ read: SandboxReadResult; layers: string[] }> {
  const shown = formatRootedPath(target);
  try {
    const allow = (layer: CanvasLayerRead) => requireLayer(spaceRoot, doc, layer, shown);
    const drawn = await drawCanvasFor(spaceRoot, shown, allow, pictures, replacements);
    if (!drawn) throw new SandboxRequestError(400, `"${shown}" isn't a canvas this version of Pragma can read`);
    return { read: { kind: "image", ...(await imageValue("image/png", drawn.data, shown)) }, layers: drawn.images };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new SandboxRequestError(404, noFileAt(shown));
    if (error instanceof UndrawableCanvas) throw new SandboxRequestError(400, `"${shown}": ${error.message}`);
    if (error instanceof RefusedReplacement) throw new SandboxRequestError(400, error.message);
    throw error;
  }
}

/** Refuses a layer's image the document may not draw: allowed by a granted
 * key of the scope it sits in, which covers every image there, or by a
 * granted read that covers the image itself. */
async function requireLayer(
  spaceRoot: string,
  doc: SandboxDocument,
  layer: CanvasLayerRead,
  canvas: string,
): Promise<void> {
  const key = flowCapabilityKey({ type: "readLayers", path: layer.scope });
  if (await isCapabilityGranted(spaceRoot, doc.subject, key)) return;
  if (await isCapabilityGranted(spaceRoot, doc.subject, flowCapabilityKey({ type: "readFile", path: layer.path }))) {
    return;
  }
  const declared = findReadCapability(doc, parseRootedPath(layer.path));
  if (declared && (await isCapabilityGranted(spaceRoot, doc.subject, declared.key))) return;
  throw new SandboxRequestError(
    403,
    `${doc.label} hasn't been granted "${key}" for layer "${layer.name}" of "${canvas}"`,
  );
}

/** Whether `key` lets the document's canvases draw from a scope one of them
 * draws an image in now, or, with a pin a wire could bring a canvas on, from
 * any scope: a key the consent routes accept beside the declared ones. */
export async function declaresCanvasLayer(spaceRoot: string, doc: SandboxDocument, key: string): Promise<boolean> {
  if (!key.startsWith("readLayers:")) return false;
  const scope = key.slice("readLayers:".length);
  if (doc.wired.has("read")) return isDeclaredAddress(scope);
  for (const capability of doc.capabilities) {
    if (capability.type !== "readFile" || capability.path === undefined || !isCanvasFile(capability.path)) continue;
    const canvas = parseRootedPath(capability.path);
    if (canvas.root !== "space") continue;
    try {
      const { filePath } = resolveHeldPath(spaceRoot, canvas.path, "read");
      const found = await findCanvas(spaceRoot, canvas.path, filePath);
      if (found && canvasLayerReads(spaceRoot, found).some((layer) => layer.scope === scope)) return true;
    } catch {
      // A canvas that can't be read now draws no layer to allow.
    }
  }
  return false;
}

/** The rows of a Class the document declares a read of, or one a wire
 * chose, and has been granted, as `query` keeps them. Only the Class itself
 * is matched, never its folder: a grant reads one Class's notes. Each note
 * handed on is recorded as a read of the run. */
export async function performSandboxClassRows(
  spaceRoot: string,
  doc: SandboxDocument,
  targetPath: string,
  query: ClassQuery,
  run?: string,
): Promise<ClassQueryResult> {
  const target = resolveDeclared(doc, targetPath);
  const address = formatDeclaredPath(target);
  const asked =
    doc.capabilities.find((capability) => capability.type === "readClass" && capability.path === address) ??
    wiredRequest(doc, "class", target);
  if (!asked) throw new SandboxRequestError(400, `${doc.label} doesn't declare a read of the Class "${targetPath}"`);
  await requireGranted(spaceRoot, doc, asked.key);
  if (target.root !== "space" || !isClassFile(target.path)) {
    throw new SandboxRequestError(400, `"${targetPath}" isn't a Class of the space`);
  }
  const { paths, ...result } = await queryClassRows(spaceRoot, formatRootedPath(target), query);
  if (run !== undefined) {
    for (const path of [formatRootedPath(target), ...paths]) {
      await recordRead(spaceIdOf(spaceRoot), { flow: doc.path, run, path });
    }
  }
  return result;
}

/** The documents under a folder the document declares a read of, or one a
 * wire chose, and has been granted, that `text` names, by the folder's own
 * grant alone: one for a folder above it reaches nothing here. A private
 * document is never named, though it still counts when a name is matched,
 * so leaving it out never makes another document match in its place. */
export async function performSandboxMatchDocuments(
  spaceRoot: string,
  doc: SandboxDocument,
  targetPath: string,
  text: string,
): Promise<SandboxMatchDocumentsResponse> {
  const target = resolveDeclared(doc, targetPath);
  const address = formatDeclaredPath(target);
  const asked =
    doc.capabilities.find((capability) => capability.type === "readDocuments" && capability.path === address) ??
    wiredRequest(doc, "documents", target);
  if (!asked) {
    throw new SandboxRequestError(400, `${doc.label} doesn't declare a read of the documents under "${targetPath}"`);
  }
  await requireGranted(spaceRoot, doc, asked.key);
  if (target.root !== "space") throw new SandboxRequestError(400, `"${targetPath}" isn't a folder of the space`);
  const shown = formatRootPath(target, true);
  const { filePath: folder } = resolveHeldPath(spaceRoot, formatRootedPath(target), "read");
  const found = await stat(folder).catch(() => undefined);
  if (!found) throw new SandboxRequestError(404, noFileAt(shown));
  if (!found.isDirectory()) throw new SandboxRequestError(400, `"${formatRootPath(target)}" isn't a folder`);
  const { files } = await walkSpace(folder, "skip");
  const index = createGlossaryIndex(
    files.map((file) => (target.path === "" ? file : `${target.path}/${file}`)),
    target.path,
  );
  const documents: NamedDocument[] = [];
  for (const named of documentsNamedIn(text, (name) => resolveGlossaryName(index, name))) {
    if (await isPrivateFile(path.join(spaceRoot, ...named.path.split("/")))) continue;
    documents.push({ name: named.name, path: formatRootPath({ root: "space", path: named.path }) });
  }
  return { documents };
}

/** The saved node chooses the collection. A grant for a different folder
 * or Class in the same graph cannot be used to substitute it. */
export async function performSandboxReferenceNotes(
  spaceRoot: string,
  doc: SandboxDocument,
  node: string,
  query: ReferenceQuery,
  run?: string,
): Promise<ReferenceSelection> {
  const source = doc.referenceSources.get(node);
  if (!source) throw new SandboxRequestError(400, "No reference source on this node");
  const target = resolveDeclared(doc, source.path);
  const address = formatDeclaredPath(target);
  await requireGranted(spaceRoot, doc, `${source.type}:${address}`);
  const byClass = source.type === "readClass";
  if (target.root !== "space" || (byClass && !isClassFile(target.path))) {
    throw new SandboxRequestError(400, "Choose a folder or Class in the space");
  }
  const { filePath } = resolveHeldPath(spaceRoot, target.path, "read");
  const found = await stat(filePath).catch(() => undefined);
  if (!found || (byClass && (await isPrivateFile(filePath)))) throw new SandboxRequestError(404, noFileAt(source.path));
  if (byClass ? !found.isFile() : !found.isDirectory()) {
    throw new SandboxRequestError(400, `Expected a ${byClass ? "Class" : "folder"} at "${source.path}"`);
  }
  const result = await readReferenceNotes(spaceRoot, target.path, byClass, query);
  if (run !== undefined) {
    const spaceId = spaceIdOf(spaceRoot);
    if (byClass) await recordRead(spaceId, { flow: doc.path, run, path: target.path });
    for (const note of result.notes) {
      for (const { path } of [note, ...note.children]) {
        await recordRead(spaceId, { flow: doc.path, run, path: path.slice(1) });
      }
    }
  }
  return result;
}

/** Writes `content` over a target the document declares and has been
 * granted: a plain utf8 write with no format enforcement, deliberately, since
 * a write to a granted path is the same overwrite as the document's own
 * save. */
export async function performSandboxWrite(
  spaceRoot: string,
  doc: SandboxDocument,
  targetPath: string,
  content: string,
): Promise<void> {
  const target = resolveDeclared(doc, targetPath);
  await requireWrite(spaceRoot, doc, target, targetPath);
  // Resolved for write, not read: no node produces a `writeDocument` naming a
  // library, so only a hand-edited graph carries one, and the doorway is
  // what refuses it on a read-only library.
  const { filePath, rooted } = resolveHeldPath(spaceRoot, formatRootedPath(target), "write");
  // A missing folder is refused, never made: a mistyped path would leave a
  // stray one behind.
  if (!(await stat(path.dirname(filePath)).catch(() => undefined))?.isDirectory()) {
    throw new SandboxRequestError(400, `"${formatRootPath(folderOf(target), true)}" isn't a folder`);
  }
  await writeDocument(spaceRoot, filePath, content, { source: "flow", sourceRef: doc.path });
  await recordGrantedWrite(spaceRoot, filePath, rooted, content);
}

/** A granted write still owes the site the pending entry and `updated`
 * stamp an editor save does. Not the editor's save path: that would also
 * carry a flow's grants across the write, and consent belongs to the human
 * who granted it. A library target belongs to no site, so it skips this. */
async function recordGrantedWrite(
  spaceRoot: string,
  filePath: string,
  rooted: RootedPath,
  content: string,
): Promise<void> {
  if (isLibraryRoot(rooted.root)) return;
  const relativePath = path.relative(spaceRoot, filePath).split(path.sep).join("/");
  await recordDocumentChange(spaceRoot, { filePath, relativePath }, content);
}

/** Adds `text` to a note the document declares a write of and has been
 * granted: at its end, or where its body starts. Under the lock an editor
 * save takes, as Add Row's append is, and a gone note is refused rather than
 * read as an empty one. */
export async function performSandboxAddToNote(
  spaceRoot: string,
  doc: SandboxDocument,
  targetPath: string,
  text: string,
  mode: AffixMode,
): Promise<void> {
  const resolved = resolveDeclared(doc, targetPath);
  await requireWrite(spaceRoot, doc, resolved, targetPath);
  const target = formatRootedPath(resolved);
  if (!isMarkdownFile(target)) throw new SandboxRequestError(400, `"${targetPath}" isn't a markdown note`);
  const { filePath, rooted } = resolveHeldPath(spaceRoot, target, "write");

  await withFileLock(filePath, async () => {
    const before = await readFile(filePath, "utf8").catch(() => undefined);
    if (before === undefined) throw new SandboxRequestError(400, noFileAt(target));
    const content = addTextToNote(before, text, mode);
    if (content === before) return;
    await writeDocument(spaceRoot, filePath, content, { source: "flow", sourceRef: doc.path });
    await recordGrantedWrite(spaceRoot, filePath, rooted, content);
  });
}

// A Flow names an entry from its own folder; a Table's media or path cell
// names one from the Table's, as a note's link does, by the scope rule. The
// same entry, re-spelled for where it is written, a folder keeping its `/`.
function cellPath(flowDir: string, tableDir: string, value: string, scopes: ScopeFolders): string {
  let target: RootedPath;
  try {
    target = resolveDeclaredPath(flowDir, value);
  } catch (error) {
    throw new SandboxRequestError(400, error instanceof Error ? error.message : String(error));
  }
  const folder = /[/\\]$/.test(value);
  const reference = formatWrittenPath(tableDir, target, { form: "markdown", scopes, folder });
  if (reference === undefined) {
    throw new SandboxRequestError(400, `A Table in a library can only name files in that library, not "${value}"`);
  }
  return reference;
}

// What a change to a Table is handed, read under its lock: the Table, the
// change's instant, and a value a Flow gives a column as the Table writes it.
// A path-holding cell and a path the Flow names compare as the entries they
// name, since a Flow spells a path from its folder and the Table from its own.
interface TableChange {
  table: TableFile;
  now: Date;
  written(column: TableColumn, given: string): string;
  sameEntry(cell: string, given: string): boolean;
}

/** Changes a Table the document declares a write of and has been granted,
 * returning its path from the space root, under the lock an editor save
 * takes: a change reads then writes, and a save landing between the two
 * would be overwritten rather than refused as stale.
 *
 * `columns` are the ids the change names. `change` answers whether it
 * changed anything; a Table it left as it was isn't written. */
async function changeGrantedTable(
  spaceRoot: string,
  doc: SandboxDocument,
  targetPath: string,
  columns: readonly string[],
  change: (edit: TableChange) => boolean,
): Promise<AddRowResponse> {
  const resolved = resolveDeclared(doc, targetPath);
  await requireWrite(spaceRoot, doc, resolved, targetPath);
  const flowDir = dirnameOf(doc.path);
  const target = formatRootedPath(resolved);
  if (!isTableFile(target)) throw new SandboxRequestError(400, `"${targetPath}" isn't a table`);
  const { filePath, rooted } = resolveHeldPath(spaceRoot, target, "write");
  const tableDir = dirnameOf(formatRootedPath(rooted));

  return withFileLock(filePath, async () => {
    const raw = await readFile(filePath, "utf8").catch(() => undefined);
    // The resolved path, unlike the messages below: a read's 404 names it so,
    // and a gone Table should read the same from Add Row as from a loader.
    if (raw === undefined) throw new SandboxRequestError(400, noFileAt(target));
    const table = parseTableFile(raw);
    // Written back whole, as any save is, so a file this build can't fully
    // read is refused rather than saved over with what it could.
    if (!table || isNewerFormatVersion(table.version)) {
      throw new SandboxRequestError(400, `"${targetPath}" is a Table this version of Pragma can't fully read`);
    }
    if (table.columns.length === 0) throw new SandboxRequestError(400, `"${targetPath}" has no columns yet`);
    const unknown = columns.find((id) => !table.columns.some((column) => column.id === id));
    if (unknown !== undefined) throw new SandboxRequestError(400, `"${targetPath}" has no column "${unknown}"`);

    const scopes = rootScopesOnDisk(spaceRoot, formatRootedPath(rooted));
    const entry = (dir: string, value: string) => {
      const read = readWrittenPath(dir, value.trim(), "markdown");
      return read ? formatRootPath(read.target, read.folder) : value.trim();
    };
    const now = new Date();
    const path = formatRootedPath(rooted);
    const changed = change({
      table,
      now,
      written: (column, given) =>
        holdsPath(column.type) && given.trim() ? cellPath(flowDir, tableDir, given.trim(), scopes) : given,
      sameEntry: (cell, given) => entry(tableDir, cell) === entry(flowDir, given),
    });
    if (!changed) return { path };
    table.metadata = stampTableDates(table.metadata, now.toISOString().slice(0, 10));
    const content = serializeTableFile(table);
    await writeDocument(spaceRoot, filePath, content, { source: "flow", sourceRef: doc.path });
    await recordGrantedWrite(spaceRoot, filePath, rooted, content);
    return { path };
  });
}

/** Adds one row to a Table the document declares a write of and has been
 * granted, returning the Table's path from the space root. */
export async function performSandboxAddRow(
  spaceRoot: string,
  doc: SandboxDocument,
  targetPath: string,
  values: Record<string, string>,
): Promise<AddRowResponse> {
  return changeGrantedTable(spaceRoot, doc, targetPath, Object.keys(values), ({ table, now, written }) => {
    const given: Record<string, string> = {};
    for (const column of table.columns) {
      if (values[column.id] !== undefined) given[column.id] = written(column, values[column.id]);
    }
    table.rows.push(newTableRow(table, given, now));
    return true;
  });
}

// A long value is cut in a refusal, which a node shows on one line.
function quotedCell(value: string): string {
  return JSON.stringify(value.length > 60 ? `${value.slice(0, 59)}…` : value);
}

// Why no single row holds every field of the row to find, as a node shows it.
// A row read from the Table names its place, from 1; a lookup by one field
// names that field's column and value.
function noSingleRow(targetPath: string, found: number, place: number | undefined, key?: [string, string]): string {
  if (place !== undefined) {
    const row = `Row ${place + 1} of "${targetPath}" is no longer as the run read it`;
    return found === 0 ? row : `${row}, and ${found} rows now match it`;
  }
  const what = key ? `${key[0]} ${quotedCell(key[1])}` : "every field of the row to find";
  if (found === 0) return `No row of "${targetPath}" has ${what}`;
  return `${found} rows of "${targetPath}" have ${what}. Give a field that tells them apart.`;
}

/** Sets `values` on one row of a Table the document declares a write of and
 * has been granted: the row with `id` alone, refused with `onlyUnchanged`
 * when it changed; else the one whose cells hold every field of `match`, the
 * row at `place` first. None, or several, refuse the write rather than guess.
 * Returns the Table's path from the space root. */
export async function performSandboxUpdateRow(
  spaceRoot: string,
  doc: SandboxDocument,
  targetPath: string,
  request: Pick<SandboxUpdateRowRequestBody, "match" | "place" | "id" | "onlyUnchanged" | "values">,
): Promise<UpdateRowResponse> {
  const { match, place, id, onlyUnchanged, values } = request;
  const fields = Object.keys(match);
  if (fields.length === 0) throw new SandboxRequestError(400, "The row to find has no fields to match");
  return changeGrantedTable(spaceRoot, doc, targetPath, [...fields, ...Object.keys(values)], (edit) => {
    const { table, written, sameEntry } = edit;
    const columns = new Map(table.columns.map((column) => [column.id, column]));
    const holds = (row: TableRow) =>
      fields.every((id) => {
        const cell = row.values[id] ?? "";
        const wanted = match[id];
        const paths = holdsPath(columns.get(id)?.type ?? "text") && cell.trim() && wanted.trim();
        return paths ? sameEntry(cell, wanted) : cell === wanted;
      });
    // A row read with an id is found by it alone: falling back to its cells
    // would hand a deleted row's update to a survivor holding the same ones.
    const withId = id === undefined ? [] : table.rows.filter((row) => row.id === id);
    if (id !== undefined && withId.length !== 1) {
      const places = withId.map((row) => table.rows.indexOf(row) + 1);
      const read =
        place === undefined ? `The row with id "${id}" in "${targetPath}"` : `Row ${place + 1} of "${targetPath}"`;
      const shared = `Rows ${places.slice(0, -1).join(", ")} and ${places.at(-1)} of "${targetPath}"`;
      throw new SandboxRequestError(
        400,
        places.length === 0
          ? `${read} was deleted since the run read it`
          : `${shared} share the id of the row the run read, so none was changed`,
      );
    }
    const [byId] = withId;
    if (byId && onlyUnchanged && !holds(byId)) {
      const shown = `Row ${table.rows.indexOf(byId) + 1} of "${targetPath}"`;
      throw new SandboxRequestError(400, `${shown} changed since the run read it, so it was left alone`);
    }
    const atPlace = place === undefined ? undefined : table.rows[place];
    const found = byId ? [byId] : atPlace && holds(atPlace) ? [atPlace] : table.rows.filter(holds);
    if (found.length !== 1) {
      const column = fields.length === 1 ? columns.get(fields[0]) : undefined;
      const key: [string, string] | undefined = column && [column.label || column.id, match[column.id]];
      throw new SandboxRequestError(400, noSingleRow(targetPath, found.length, place, key));
    }
    const [row] = found;
    let changed = false;
    for (const column of table.columns) {
      const given = values[column.id];
      if (given === undefined) continue;
      const cell = written(column, given);
      if ((row.values[column.id] ?? "") === cell) continue;
      row.values[column.id] = cell;
      changed = true;
    }
    return changed;
  });
}

/** Writes a whole Table at `targetPath`, in a folder the document declares a
 * write of and has been granted: `shape`'s columns and layouts, and `rows` by
 * column id, a column given none filled as a new row's is. A Table already
 * there keeps its title, metadata and links, and a file this build can't
 * fully read is refused. Returns the Table's path from the space root. */
export async function performSandboxWriteTable(
  spaceRoot: string,
  doc: SandboxDocument,
  targetPath: string,
  shape: TableShape,
  rows: readonly Record<string, string>[],
): Promise<WriteTableResponse> {
  const resolved = resolveDeclared(doc, targetPath);
  await requireWrite(spaceRoot, doc, resolved, targetPath);
  const target = formatRootedPath(resolved);
  if (!isTableFile(target)) throw new SandboxRequestError(400, `"${targetPath}" isn't a table`);
  if (shape.columns.length === 0) throw new SandboxRequestError(400, "The Table to write has no columns");
  const ids = new Set(shape.columns.map((column) => column.id));
  rows.forEach((row, index) => {
    const unknown = Object.keys(row).find((id) => !ids.has(id));
    if (unknown !== undefined) throw new SandboxRequestError(400, `Row ${index + 1} has no column "${unknown}"`);
  });
  const { filePath, rooted } = resolveHeldPath(spaceRoot, target, "write");
  if (!(await stat(path.dirname(filePath)).catch(() => undefined))?.isDirectory()) {
    throw new SandboxRequestError(400, `"${formatRootPath(folderOf(resolved), true)}" isn't a folder`);
  }
  const flowDir = dirnameOf(doc.path);
  const tableDir = dirnameOf(formatRootedPath(rooted));
  const scopes = rootScopesOnDisk(spaceRoot, tableDir);

  return withFileLock(filePath, async () => {
    // Only a Table that isn't there starts blank: any other failed read would
    // write an empty title and metadata over one that is.
    const before = await readFile(filePath, "utf8").catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    });
    const kept = before?.trim() ? parseTableFile(before) : emptyTable();
    if (!kept || isNewerFormatVersion(kept.version)) {
      throw new SandboxRequestError(400, `"${targetPath}" is a file this version of Pragma can't fully read`);
    }
    const now = new Date();
    // A value the run gives a column, as the Table writes it.
    const spelled = (row: Record<string, string>) => {
      const given: Record<string, string> = {};
      for (const column of shape.columns) {
        const value = row[column.id];
        if (value === undefined) continue;
        given[column.id] =
          holdsPath(column.type) && value.trim() ? cellPath(flowDir, tableDir, value.trim(), scopes) : value;
      }
      return given;
    };
    // A row the run writes where one with the same cells stood keeps that
    // row's id, so a run that changes nothing writes nothing and a run still
    // holding the row finds it. Every other row is new.
    const same = (a: TableRow, b: TableRow) =>
      shape.columns.every(({ id }) => (a.values[id] ?? "") === (b.values[id] ?? ""));
    const out: TableRow[] = [];
    for (const [index, row] of rows.entries()) {
      const made = newTableRow({ columns: shape.columns, rows: [...out, ...kept.rows] }, spelled(row), now);
      const old = kept.rows[index];
      out.push(old?.id && rowWithId(kept.rows, old.id) === old && same(old, made) ? { ...made, id: old.id } : made);
    }
    const table: TableFile = {
      version: kept.version,
      name: kept.name,
      metadata: kept.metadata ?? [],
      ...shape,
      rows: out,
      links: kept.links,
    };
    const written = formatRootedPath(rooted);
    if (serializeTableFile(table) === before) return { path: written };
    table.metadata = stampTableDates(table.metadata, now.toISOString().slice(0, 10));
    const content = serializeTableFile(table);
    await writeDocument(spaceRoot, filePath, content, { source: "flow", sourceRef: doc.path });
    await recordGrantedWrite(spaceRoot, filePath, rooted, content);
    return { path: written };
  });
}

/** One `generateText` grant covers generate-options too: a different response
 * shape off the same model-call trust boundary, not a separate grantable
 * capability. */
async function requireGenerate(spaceRoot: string, doc: SandboxDocument): Promise<void> {
  if (!doc.capabilities.some((candidate) => candidate.type === "generateText")) {
    throw new SandboxRequestError(400, `${doc.label} doesn't declare the generateText capability`);
  }
  await requireGranted(spaceRoot, doc, "generateText");
}

interface RequestContext {
  // The path as the trace shows it.
  shown: string;
  files: ContextFile[];
  messages: ContextMessage[];
  look: ContextLook;
  pictures: PictureBudget;
}

/** Where a request's `context` path leads, and the grant for the scope it
 * sits in, which the Flow may hold only while it wires a context pin. The
 * scope is worked out here, never taken from the request, so a grant covers
 * only its folder. */
async function placeRequested(
  spaceRoot: string,
  doc: SandboxDocument,
  address: unknown,
): Promise<{ listing: RootPathsResponse; place: ContextPlace; key: string }> {
  if (typeof address !== "string" || !address.trim()) throw new SandboxRequestError(400, "context must be a path");
  const target = resolveDeclared(doc, address);
  if (isLibraryRoot(target.root)) {
    throw new SandboxRequestError(400, `"${address}" is in a library, which has no context to send`);
  }
  const listing = await listRootPaths(spaceRoot);
  const place = placeContext(listing, target.path);
  if (!place) throw new SandboxRequestError(404, noFileAt(formatRootPath(target)));
  const capability = wiredCapability(doc.wired, "context", formatDeclaredPath({ root: "space", path: place.scope }));
  if (!capability) throw new SandboxRequestError(400, `${doc.label} has no context pin with a wire`);
  return { listing, place, key: flowCapabilityKey(capability) };
}

/** The files a generation request's `context` starts from, once the scope
 * its path sits in is granted, and the look further in that scope's folder.
 * Undefined for a request without one. A file or picture from another
 * scope goes only while the Flow holds that scope's grant: with no one
 * present to ask, the rest is left out and said. */
async function requestContext(
  spaceRoot: string,
  doc: SandboxDocument,
  body: GenerateRequestBody,
): Promise<RequestContext | undefined> {
  if (body.context === undefined) return undefined;
  const { listing, place, key } = await placeRequested(spaceRoot, doc, body.context);
  await requireGranted(spaceRoot, doc, key);
  const granted = new Set(await grantedCapabilities(spaceRoot, doc.subject));
  const allows: ContextAllows = (scope) => {
    const capability = wiredCapability(doc.wired, "context", scope);
    return capability !== undefined && granted.has(flowCapabilityKey(capability));
  };
  // A context's pictures are labeled past every image pin the node sent.
  const sentPins = Object.keys(body.images ?? {}).map((key) => Number(/^image_(\d+)$/.exec(key)?.[1] ?? 0));
  const pictures = createPictureBudget(Math.max(0, ...sentPins) + 1);
  const { files, messages } = await readContext(spaceRoot, listing, place, { pictures, allows });
  const shown = formatRootPath({ root: "space", path: place.path }, place.type === "directory");
  // The look reaches as far as the level the generation will run at.
  const look = await lookFurther(
    spaceRoot,
    listing,
    place,
    files.map((file) => file.path),
    { effort: generationEffort(body.model, body.effort), pictures, allows },
  );
  return { shown, files, messages, look, pictures };
}

/** Every scope a generation's `context` would send from, its path's own
 * first, so a run can ask for those not yet allowed, in one prompt, before
 * its call. Answered only to a Flow that may generate. */
export async function performSandboxContextScopes(
  spaceRoot: string,
  doc: SandboxDocument,
  context: unknown,
): Promise<ContextScopesResponse> {
  await requireGenerate(spaceRoot, doc);
  const { listing, place } = await placeRequested(spaceRoot, doc, context);
  return { scopes: await contextScopes(spaceRoot, listing, place) };
}

// A model that takes no tools answers from the starting files alone, and the
// trace says so rather than the run failing over a search it can't make.
async function generateLooking<T>(context: RequestContext, generate: (look?: ContextLook) => Promise<T>): Promise<T> {
  try {
    return await generate(context.look);
  } catch (error) {
    if (!refusesTools(error)) throw error;
    const trace = context.look.trace;
    trace.files = [];
    trace.searches = [];
    const why = (error as Error).message.replace(/\.$/, "");
    trace.messages = [{ level: "warn", text: `Didn't look further: the model can't use tools (${why}).` }];
    return generate();
  }
}

function contextSent(context: RequestContext): ContextSent {
  const { files, searches, messages } = context.look.trace;
  const pictures = context.pictures.sent.map((picture) => picture.path);
  return {
    path: context.shown,
    files: [...context.files.map((file) => file.path), ...files],
    searches,
    messages: [...context.messages, ...messages],
    ...(pictures.length ? { pictures } : {}),
  };
}

// A Flow file names its effort as written, so one that names no level is
// refused, naming the ones there are, rather than run at another.
function requireEffort(effort: unknown): void {
  if (effort !== undefined && !isEffortLevel(effort)) {
    throw new SandboxRequestError(400, `effort must be one of ${EFFORT_LEVELS.join(", ")}`);
  }
}

function requireImages(images: GenerateRequestBody["images"]): void {
  for (const [key, image] of Object.entries(images ?? {})) {
    if (!isInlineImage(image?.mediaType, image?.data)) {
      throw new SandboxRequestError(400, `images.${key} must be a JPEG, PNG, GIF or WebP image as base64`);
    }
  }
}

type TextResponse = GenerateResponse | GenerateOptionsResponse | GenerateObjectsResponse;

// A text call as the generation log keeps it: the instruction as its
// placeholders filled it, the values beside it, and what came back or why
// nothing did.
function logText(
  spaceRoot: string,
  doc: SandboxDocument,
  body: GenerateRequestBody & { numOptions?: number; numObjects?: number },
  media: "text" | "options" | "objects",
  started: number,
  answer: { result: TextResponse } | { error: unknown },
): Promise<void> {
  const result = "result" in answer ? answer.result : undefined;
  const sent = result?.context;
  const images = Object.keys(body.images ?? {});
  const settings = {
    ...(body.effort ? { effort: body.effort } : {}),
    ...(body.numOptions !== undefined ? { numOptions: body.numOptions } : {}),
    ...(body.numObjects !== undefined ? { numObjects: body.numObjects } : {}),
    ...(body.context !== undefined ? { context: body.context } : {}),
    ...(images.length ? { images: images.join(", ") } : {}),
  };
  const reply =
    result === undefined
      ? undefined
      : "reply" in result
        ? result.reply
        : "options" in result
          ? JSON.stringify(result.options)
          : JSON.stringify(result.objects);
  return recordCall(spaceIdOf(spaceRoot), {
    media,
    flow: doc.path,
    ...traceOf(body),
    model: result?.model ?? textCallOf(body.model || undefined, body.effort).model ?? "",
    ...(result?.effort ? { effort: result.effort } : {}),
    prompt: substituteVariables(body.instruction, body.values ?? {}),
    ...(body.values ? { values: body.values } : {}),
    ...(Object.keys(settings).length ? { settings } : {}),
    ...(sent ? { files: [...sent.files, ...(sent.pictures ?? [])], searches: sent.searches } : {}),
    ...(reply !== undefined ? { reply } : {}),
    outcome: result ? "answered" : "failed",
    ...("error" in answer
      ? { error: answer.error instanceof Error ? answer.error.message : String(answer.error) }
      : {}),
    ...(sent ? { warnings: sent.messages.filter((each) => each.level === "warn").map((each) => each.text) } : {}),
    ms: Date.now() - started,
  });
}

// What every text generation checks before its call, and the files its
// context pin sends with it, looked further among when it can.
async function performTextGeneration<T extends TextResponse>(
  spaceRoot: string,
  doc: SandboxDocument,
  body: GenerateRequestBody,
  media: "text" | "options" | "objects",
  run: (files?: ContextFile[], look?: ContextLook) => Promise<T>,
): Promise<T> {
  await requireGenerate(spaceRoot, doc);
  requireEffort(body.effort);
  requireImages(body.images);
  const context = await requestContext(spaceRoot, doc, body);
  const started = Date.now();
  let result: T;
  try {
    result = context
      ? { ...(await generateLooking(context, (look) => run(context.files, look))), context: contextSent(context) }
      : await run();
  } catch (error) {
    await logText(spaceRoot, doc, body, media, started, { error });
    throw error;
  }
  await logText(spaceRoot, doc, body, media, started, { result });
  return result;
}

export async function performSandboxGenerate(
  spaceRoot: string,
  doc: SandboxDocument,
  body: GenerateRequestBody,
  signal?: AbortSignal,
): Promise<GenerateResponse> {
  return performTextGeneration(spaceRoot, doc, body, "text", (files, look) => runGenerate(body, signal, files, look));
}

export async function performSandboxGenerateOptions(
  spaceRoot: string,
  doc: SandboxDocument,
  body: GenerateOptionsRequestBody,
  signal?: AbortSignal,
): Promise<GenerateOptionsResponse> {
  return performTextGeneration(spaceRoot, doc, body, "options", (files, look) =>
    runGenerateOptions(body, signal, files, look),
  );
}

// A count that isn't a whole number from 1 is refused: the node sends none
// rather than one it couldn't mean.
export async function performSandboxGenerateObjects(
  spaceRoot: string,
  doc: SandboxDocument,
  body: GenerateObjectsRequestBody,
  signal?: AbortSignal,
): Promise<GenerateObjectsResponse> {
  const count = body.numObjects;
  if (count !== undefined && !(Number.isInteger(count) && count >= 1)) {
    throw new SandboxRequestError(400, "numObjects must be a whole number from 1");
  }
  return performTextGeneration(spaceRoot, doc, body, "objects", (files, look) =>
    runGenerateObjects(body, signal, files, look),
  );
}

// A found result's bytes written under a new name, its extension kept.
function copyOf(data: Parameters<typeof writeFileAtomic>[1], found: string) {
  return async (base: string): Promise<string> => {
    const copy = `${base}${path.extname(found)}`;
    await writeFileAtomic(copy, data);
    return copy;
  };
}

const IMAGE_NAME_EXTENSION = /\.(png|jpe?g|webp|gif|avif)$/i;
const VIDEO_NAME_EXTENSION = /\.(mp4|m4v|webm|mov)$/i;

// The folder a generation writes into: the one the document declares for
// `type`, or one a wire into its path pin brought, and has been granted, as
// a file path, and as the request names it.
async function resultsFolder(
  spaceRoot: string,
  doc: SandboxDocument,
  declared: string,
  type: GenerationUse,
): Promise<{ folderPath: string; folder: string; rooted: string }> {
  const target = resolveDeclared(doc, declared);
  const address = formatDeclaredPath(target);
  const capability =
    doc.capabilities.find((candidate) => candidate.type === type && candidate.path === address) ??
    wiredRequest(doc, type, target);
  if (!capability) {
    const what = type === "generateImage" ? "image" : "video";
    throw new SandboxRequestError(400, `${doc.label} doesn't declare ${what} generation into "${declared}"`);
  }
  await requireGranted(spaceRoot, doc, capability.key);
  const rooted = formatRootedPath(target);
  const { filePath: folderPath } = resolveHeldPath(spaceRoot, rooted, "write");
  const folderStat = await stat(folderPath).catch(() => undefined);
  if (!folderStat?.isDirectory()) throw new SandboxRequestError(400, `"${declared}" isn't a folder`);
  return { folderPath, folder: declared.replace(/\/+$/, ""), rooted };
}

interface SentReferences {
  prompt: string;
  references: Array<{ mediaType: string; data: Uint8Array }>;
  warnings: string[];
}

// A prompt naming a reference that isn't sent is the request's to fix.
function keptForRequest<T extends { pin: number }>(...args: Parameters<typeof keptReferences<T>>) {
  try {
    return keptReferences(...args);
  } catch (error) {
    if (error instanceof ReferencesRefused) throw new SandboxRequestError(400, error.message);
    throw error;
  }
}

// The reference images a model gets, decoded for it.
function sentImages(
  prompt: string,
  given: readonly ReferenceImagePayload[],
  support: ModelSupport,
  limit: number | undefined,
  model: string,
): SentReferences {
  const {
    prompt: spelled,
    kept,
    warnings,
  } = keptForRequest(prompt, "image", given, limit, support.mention.image, model);
  const references = kept.map((reference) => ({
    mediaType: reference.mediaType,
    data: new Uint8Array(Buffer.from(reference.data, "base64")),
  }));
  return { prompt: spelled, references, warnings };
}

// What a video model takes: the support file's word first, then, for what it
// leaves unsaid about what a request sends, its server's catalog. A catalog
// that can't be read says nothing, so everything goes and the job's start
// reports what it couldn't place.
async function videoModelTakes(
  resolved: ResolvedVideoModel,
  support: ModelSupport,
  sends: Record<MentionKind | "frames", boolean>,
): Promise<ReturnType<typeof supportWith>> {
  const unsaid =
    (sends.image && support.references.image === undefined) ||
    (sends.video && support.references.video === undefined) ||
    (sends.audio && support.references.audio === undefined) ||
    (sends.frames && support.frames === undefined);
  if (!unsaid || !resolved.inputs) return supportWith(support);
  let declared: DeclaredVideoInputs;
  try {
    declared = await resolved.inputs();
  } catch {
    return supportWith(support);
  }
  return supportWith(support, declared);
}

// The frames a model gets. One it has no place for is left out and said so
// before the result is named, so a frame it would ignore never changes the
// name or rides into the job.
function sentFrames(
  given: Record<FrameKind, Uint8Array | undefined>,
  taken: readonly FrameKind[] | undefined,
  model: string,
): { frames: Record<FrameKind, Uint8Array | undefined>; warnings: string[] } {
  const warnings: string[] = [];
  const keep = (kind: FrameKind): Uint8Array | undefined => {
    const frame = given[kind];
    if (!frame || !taken || taken.includes(kind)) return frame;
    warnings.push(`${model} takes no ${kind} frame, so ${kind}_frame was left out`);
    return undefined;
  };
  return { frames: { start: keep("start"), end: keep("end") }, warnings };
}

// The most a request's clips may come to in all. They are read whole for
// the provider, so this bounds the host's memory; past it nothing is read.
const VIDEO_REFERENCE_BYTES_MAX = 256 * 1024 * 1024;

/** Reads each clip a request sends, by the address its value names, under
 * the document's grants, once, so the bytes sent are the bytes checked
 * against the digest its read gave. */
async function readClipReferences(
  spaceRoot: string,
  doc: SandboxDocument,
  videos: readonly VideoReferencePayload[],
  audio: readonly VideoReferencePayload[],
): Promise<Array<{ mediaType: string; data: Uint8Array }>> {
  const files: Array<{ clip: VideoReferencePayload; filePath: string; mediaType: string }> = [];
  let total = 0;
  for (const [index, clip] of [...videos, ...audio].entries()) {
    const target = resolveDeclared(doc, clip.path);
    const capability = findReadCapability(doc, target) ?? wiredRequest(doc, "read", target);
    if (!capability) throw new SandboxRequestError(400, `${doc.label} doesn't declare a read of "${clip.path}"`);
    await requireGranted(spaceRoot, doc, capability.key);
    const { filePath } = resolveHeldPath(spaceRoot, formatRootedPath(target), "read");
    const video = index < videos.length;
    const mediaType = video ? videoMediaTypeForPath(filePath) : audioMediaTypeForPath(filePath);
    if (!mediaType)
      throw new SandboxRequestError(400, video ? notAVideo(clip.path) : `"${clip.path}" is not an audio file`);
    const size = await stat(filePath).then(
      (found) => found.size,
      (error: NodeJS.ErrnoException) => {
        throw error.code === "ENOENT" ? new SandboxRequestError(404, noFileAt(clip.path)) : error;
      },
    );
    total += size;
    files.push({ clip, filePath, mediaType });
  }
  if (total > VIDEO_REFERENCE_BYTES_MAX) {
    const mib = (bytes: number) => `${Math.ceil(bytes / (1024 * 1024))} MiB`;
    throw new SandboxRequestError(
      400,
      `The reference clips come to ${mib(total)}, over the ${mib(VIDEO_REFERENCE_BYTES_MAX)} one generation can send`,
    );
  }
  const read: Array<{ mediaType: string; data: Uint8Array }> = [];
  for (const { clip, filePath, mediaType } of files) {
    const data = await readFile(filePath);
    const digest = createHash("sha256").update(data).digest("hex");
    if (digest !== clip.digest) {
      throw new SandboxRequestError(
        400,
        `"${clip.path}" changed after the Flow read it. Run again to send the new version`,
      );
    }
    read.push({ mediaType, data });
  }
  return read;
}

// An image or clip call's settings as the generation log keeps them.
function imageLogSettings(
  body: Pick<GenerateImageRequestBody, "aspectRatio" | "resolution" | "seed" | "prefix">,
  take: number,
  references: number,
): Record<string, string | number> {
  return {
    ...(body.aspectRatio ? { aspectRatio: body.aspectRatio } : {}),
    ...(body.resolution ? { resolution: body.resolution } : {}),
    ...(body.seed ? { seed: body.seed } : {}),
    ...(body.prefix ? { prefix: body.prefix } : {}),
    take,
    ...(references ? { references } : {}),
  };
}

// A job's call, kept as it starts or as a request joins it, or as its start
// failed: its end is a line of the job runner's.
async function beganOrFailed(
  logged: (take: number, facts: Pick<CallFacts, "outcome"> & Partial<CallFacts>) => Promise<void>,
  take: number,
  begin: () => Promise<{ job: JobRecord; resumed: boolean }>,
): Promise<{ job: JobRecord; resumed: boolean }> {
  const calledAt = Date.now();
  let begun: { job: JobRecord; resumed: boolean };
  try {
    begun = await begin();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await logged(take, { outcome: "failed", error: message, ms: Date.now() - calledAt });
    throw error;
  }
  const { job, resumed } = begun;
  const provider = job.provider;
  await logged(take, {
    outcome: resumed ? "joined" : "started",
    job: job.id,
    ...(provider && !resumed
      ? { warnings: provider.warnings, notes: provider.notes, ...(provider.quote ? { cost: provider.quote } : {}) }
      : {}),
  });
  return begun;
}

/** An image already in the folder for a request's inputs, one made at
 * once, or the job recorded to make it, with whether an earlier request
 * started that job. */
export type StartedImage =
  | { found: GenerateImageResponse }
  | { job: JobRecord; resumed: boolean; folder: string; model: string; take: number };

/** Generates an image into the folder the document declares and has been
 * granted, or hands back the one already there for the same inputs and take.
 * The inputs are the resolved model ref, the prompt, the reference images'
 * bytes, the aspect ratio and the seed; a result is found by their digest
 * and its take in its name, so each set of inputs counts its own takes.
 *
 * The `prefix` is not one of the inputs: a new prefix on the same inputs
 * copies the image to it rather than paying again. `take` asks for one
 * past the highest take of these inputs in the folder, or that highest.
 *
 * A model whose provider makes each image as a job has the job recorded and
 * followed, as a clip's is; any other makes it within the request. */
export async function startSandboxGenerateImage(
  spaceRoot: string,
  doc: SandboxDocument,
  body: GenerateImageRequestBody,
  signal?: AbortSignal,
  // Tests stand a mock model, and a runner over a mock store, in for the configured ones.
  resolve: (ref: string | undefined) => ResolvedImageModel = resolveImageModel,
  runner: JobRunner = jobRunner(),
): Promise<StartedImage> {
  const { folderPath, folder, rooted } = await resultsFolder(spaceRoot, doc, body.folder, "generateImage");
  if (body.resolution !== undefined && !isImageResolution(body.resolution)) {
    throw new SandboxRequestError(400, `Resolution "${body.resolution}" isn't a size name, such as 2k`);
  }

  let resolved: ResolvedImageModel;
  try {
    resolved = resolve(body.model);
  } catch (error) {
    throw new SandboxRequestError(400, error instanceof Error ? error.message : String(error));
  }
  const model = `${resolved.providerId}/${resolved.modelId}`;
  const support = modelSupport(resolved.modelId, resolved.host);
  const { prompt, references, warnings } = sentImages(
    body.prompt,
    body.references,
    support,
    support.references.image,
    model,
  );
  const key = createHash("sha256")
    .update(
      JSON.stringify({
        model,
        prompt,
        references: references.map((reference) => createHash("sha256").update(reference.data).digest("hex")),
        aspectRatio: body.aspectRatio ?? "",
        seed: body.seed ?? "",
        // Keyed only when asked, so an image asked at the model's own size
        // keeps the name it was saved under and a Run still finds it.
        ...(body.resolution ? { resolution: body.resolution } : {}),
      }),
    )
    .digest("hex");
  const digest = key.slice(0, 12);
  const start = resultStart(body.prefix, body.prefixTyped, IMAGE_NAME_EXTENSION);
  const aspectRatio = body.aspectRatio as `${number}:${number}` | undefined;
  const resolution = body.resolution;
  const jobs = resolved.jobs;
  const logged = (take: number, facts: Pick<CallFacts, "outcome"> & Partial<CallFacts>) =>
    recordCall(spaceIdOf(spaceRoot), {
      media: "image",
      flow: doc.path,
      ...traceOf(body),
      model,
      prompt,
      settings: imageLogSettings(body, take, references.length),
      ...facts,
    });

  // One request for these inputs at a time: two at once would both pay for
  // one take, or both pick the same next take. The next waits, then finds
  // the image. Keyed by the digest, not the name, since a new prefix on the
  // same inputs copies rather than pays.
  return withFileLock(path.join(folderPath, digest), async (): Promise<StartedImage> => {
    const live = jobs ? await liveHighestTake(runner, spaceRoot, rooted, key) : 0;
    const highest = Math.max(await highestTake(folderPath, digest), live);
    const take = pickTake(body.take, highest);
    const existing = await findResult(folderPath, digest, take, start);
    if (existing) {
      // Copied to this prefix's name when its own doesn't carry the prefix.
      const { found, carried } = existing;
      const data = await readFile(path.join(folderPath, found));
      const kept = carried
        ? found
        : path.basename(await saveResult(folderPath, start, digest, take, copyOf(data, found)));
      await logged(take, { outcome: "reused", outputs: [`${folder}/${kept}`] });
      return {
        found: {
          image: await resultImage(kept, data),
          path: `${folder}/${kept}`,
          model,
          take,
          reused: true,
          warnings: [],
        },
      };
    }

    const seed = seedForTake(body.seed, take);
    if (jobs) {
      const { job, resumed } = await beganOrFailed(logged, take, () =>
        beginOrJoin(
          runner,
          spaceRoot,
          {
            kind: "image",
            digest: key,
            take,
            document: doc.path,
            ...(body.startId !== undefined ? { startId: body.startId } : {}),
            folder: rooted,
            folderName: folder,
            stem: start.filled,
            prefix: start.typed,
            model,
            summary: jobSummary(body.prompt),
            settings: imageJobSettings(body.aspectRatio, resolution),
          },
          async () => {
            const started = await jobs.start({ prompt, references, aspectRatio, resolution, seed });
            return { ...started, warnings: [...warnings, ...started.warnings] };
          },
        ),
      );
      return { job, resumed, folder, model, take };
    }

    let result: Awaited<ReturnType<typeof callImageModel>>;
    const calledAt = Date.now();
    try {
      result = await callImageModel(resolved.model, { prompt, references, aspectRatio, resolution, seed, signal });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await logged(take, { outcome: "failed", error: message, warnings, ms: Date.now() - calledAt });
      throw new SandboxRequestError(502, message);
    }
    const extension = extensionForMediaType(result.mediaType, RASTER_IMAGE_EXTENSIONS) ?? "png";
    const written = await saveResult(folderPath, start, digest, take, async (base) => {
      await writeFileAtomic(`${base}.${extension}`, result.data);
      return `${base}.${extension}`;
    });
    await logged(take, {
      outcome: "answered",
      outputs: [`${folder}/${path.basename(written)}`],
      warnings: [...warnings, ...result.warnings],
      notes: result.notes,
      ...(result.cost ? { cost: result.cost } : {}),
      ms: Date.now() - calledAt,
    });
    return {
      found: {
        image: { mediaType: result.mediaType, data: Buffer.from(result.data).toString("base64") },
        path: `${folder}/${path.basename(written)}`,
        model,
        take,
        reused: false,
        warnings: [...warnings, ...result.warnings],
        ...(result.notes.length ? { notes: result.notes } : {}),
        ...(result.cost ? { cost: result.cost } : {}),
      },
    };
  });
}

/** What a run hands on once its image job saved `file`, as a clip's run
 * does: only the request that started the job reports what it cost. */
async function imageResponse(
  spaceRoot: string,
  started: { job: JobRecord; resumed: boolean; folder: string; model: string; take: number },
  file: string,
): Promise<GenerateImageResponse> {
  const { job, resumed, folder, model, take } = started;
  const { filePath } = resolveHeldPath(spaceRoot, `${job.folder}/${file}`, "read");
  const data = await readFile(filePath);
  const provider = job.provider;
  return {
    image: await resultImage(file, data),
    path: `${folder}/${file}`,
    model,
    take,
    reused: false,
    warnings: provider?.warnings ?? [],
    ...(!resumed && provider?.notes.length ? { notes: provider.notes } : {}),
    ...(!resumed && provider?.quote ? { cost: provider.quote } : {}),
  };
}

/** Generates an image, or finds it, waiting for a job in-process: a headless
 * run's call. The editor's route answers once a job is recorded instead. */
export async function performSandboxGenerateImage(
  spaceRoot: string,
  doc: SandboxDocument,
  body: GenerateImageRequestBody,
  signal?: AbortSignal,
  resolve: (ref: string | undefined) => ResolvedImageModel = resolveImageModel,
  runner: JobRunner = jobRunner(),
): Promise<GenerateImageResponse> {
  const started = await startSandboxGenerateImage(spaceRoot, doc, body, signal, resolve, runner);
  if ("found" in started) return started.found;
  return imageResponse(spaceRoot, started, await collectJob(runner, started, signal, "image"));
}

// The job `record`'s digest and take name: joined while one runs, else
// begun with `start`, and followed by this host from here whether the caller
// waits or not. Never stopped by a request's abort: a start stopped midway
// could submit a job and never record it, paid for and lost.
async function beginOrJoin(
  runner: JobRunner,
  spaceRoot: string,
  record: Omit<NewJob, "spaceId">,
  start: Parameters<JobRunner["begin"]>[1],
): Promise<{ job: JobRecord; resumed: boolean }> {
  const spaceId = findSpaceId(loadGlobalConfig(), spaceRoot);
  if (spaceId === undefined) throw new Error(`${spaceRoot} is not a registered space`);
  let job = await runner.live({ spaceId, folder: record.folder, digest: record.digest }, record.take);
  let resumed = job !== undefined;
  if (!job) {
    try {
      const begun = await runner.begin({ ...record, spaceId }, start);
      job = begun.job;
      resumed = begun.joined;
    } catch (error) {
      throw new SandboxRequestError(502, error instanceof Error ? error.message : String(error));
    }
  }
  runner.follow(job);
  return { job, resumed };
}

// The highest take a job not yet ended makes of these inputs into this folder
// of this space; none in a space the config doesn't know, which starts none.
async function liveHighestTake(runner: JobRunner, spaceRoot: string, folder: string, digest: string): Promise<number> {
  const spaceId = findSpaceId(loadGlobalConfig(), spaceRoot);
  return spaceId === undefined ? 0 : runner.highestTake({ spaceId, folder, digest });
}

// Waits in-process for a started job, as a headless run does, and answers
// with the file it saved. A stopped wait says the `noun` is still being made.
async function collectJob(
  runner: JobRunner,
  started: { job: JobRecord; folder: string },
  signal: AbortSignal | undefined,
  noun: string,
): Promise<string> {
  let outcome: JobOutcome;
  try {
    outcome = await runner.collect(started.job, signal);
  } catch (error) {
    if (signal?.aborted) {
      const reason = signal.reason instanceof Error ? signal.reason.message : "the request stopped";
      throw new SandboxRequestError(
        502,
        `Stopped waiting for the ${noun}: ${reason}. It is still being made, and Pragma saves it into ${started.folder}/ when it's done.`,
      );
    }
    throw new SandboxRequestError(502, error instanceof Error ? error.message : String(error));
  }
  if (outcome.file === undefined) throw new SandboxRequestError(502, outcome.error);
  return outcome.file;
}

/** A clip already in the folder for a request's inputs, or the job recorded
 * to make it, with whether an earlier request started that job. */
export type StartedVideo =
  | { found: GenerateVideoResponse }
  | { job: JobRecord; resumed: boolean; folder: string; model: string; take: number };

/** Finds the clip already in the folder the document declares and has been
 * granted for the same inputs and take, or starts the job that makes it: the
 * resolved model ref, the prompt, the frames' or references' bytes, the
 * aspect ratio, the resolution and the duration. As for an image, a new
 * `prefix` copies the clip, and `take` asks for the next take or the newest.
 *
 * A job outlives the request that started it. It is recorded as it starts,
 * and the host saves its clip whether or not the request still waits, so a
 * stopped run, a closed page or a restart never loses it; a request asking
 * for the same inputs joins the job instead of paying again. */
export async function startSandboxGenerateVideo(
  spaceRoot: string,
  doc: SandboxDocument,
  body: GenerateVideoRequestBody,
  // Tests stand a runner over a mock model and store in for the configured ones.
  runner: JobRunner = jobRunner(),
): Promise<StartedVideo> {
  const { folderPath, folder, rooted } = await resultsFolder(spaceRoot, doc, body.folder, "generateVideo");

  let resolved: ResolvedVideoModel;
  try {
    resolved = runner.model(body.model);
  } catch (error) {
    throw new SandboxRequestError(400, error instanceof Error ? error.message : String(error));
  }
  const bytes = (frame: GenerateVideoRequestBody["startFrame"]) =>
    frame ? new Uint8Array(Buffer.from(frame.data, "base64")) : undefined;
  const startFrame = bytes(body.startFrame);
  const endFrame = bytes(body.endFrame);
  const clipsGiven = body.videoReferences ?? [];
  const audioGiven = body.audioReferences ?? [];
  if ((startFrame || endFrame) && (body.references?.length || clipsGiven.length || audioGiven.length)) {
    throw new SandboxRequestError(400, "A video generation takes frames or references, not both");
  }
  const duration = body.duration && /^\d+$/.test(body.duration) ? Number(body.duration) : undefined;
  const shortSide = body.resolution ? resolutionShortSide(body.resolution) : undefined;
  const asked = modelSettingValues(body.modelSettings);
  // In name order, so the digest doesn't follow the order a node saved them in.
  const modelSettings = Object.fromEntries(Object.entries(asked).sort(([a], [b]) => (a < b ? -1 : 1)));
  const model = `${resolved.providerId}/${resolved.modelId}`;
  // What the model takes is settled before the result is named: an input it
  // would ignore is left out of the name as it is out of the job.
  const support = modelSupport(resolved.modelId, resolved.host);
  const takes = await videoModelTakes(resolved, support, {
    image: (body.references?.length ?? 0) > 0,
    video: clipsGiven.length > 0,
    audio: audioGiven.length > 0,
    frames: startFrame !== undefined || endFrame !== undefined,
  });
  const images = sentImages(body.prompt, body.references ?? [], support, takes.references.image, model);
  const clips = keptForRequest(
    images.prompt,
    "video",
    clipsGiven,
    takes.references.video,
    support.mention.video,
    model,
  );
  const audio = keptForRequest(clips.prompt, "audio", audioGiven, takes.references.audio, support.mention.audio, model);
  const prompt = audio.prompt;
  const { frames, warnings: frameWarnings } = sentFrames({ start: startFrame, end: endFrame }, takes.frames, model);
  const files = await readClipReferences(spaceRoot, doc, clips.kept, audio.kept);
  const references = [...images.references, ...files];
  const warnings = [...frameWarnings, ...images.warnings, ...clips.warnings, ...audio.warnings];
  const hashOf = (data: Uint8Array | undefined) => (data ? createHash("sha256").update(data).digest("hex") : "");
  // The take stays out: it ends the name after the digest, so every take of
  // these inputs shares one digest and the next take is found beside them.
  // A field is left out while unused, so a clip made without it keeps its
  // digest.
  const key = createHash("sha256")
    .update(
      JSON.stringify({
        model,
        prompt,
        startFrame: hashOf(frames.start),
        endFrame: hashOf(frames.end),
        ...(images.references.length
          ? { references: images.references.map((reference) => hashOf(reference.data)) }
          : {}),
        ...(clips.kept.length ? { videoReferences: clips.kept.map((clip) => clip.digest) } : {}),
        ...(audio.kept.length ? { audioReferences: audio.kept.map((clip) => clip.digest) } : {}),
        aspectRatio: body.aspectRatio ?? "",
        ...(shortSide ? { resolution: resolutionName(shortSide) } : {}),
        duration: duration ?? "",
        ...(Object.keys(modelSettings).length ? { modelSettings } : {}),
      }),
    )
    .digest("hex");
  const digest = key.slice(0, 12);
  const start = resultStart(body.prefix, body.prefixTyped, VIDEO_NAME_EXTENSION);
  const logged = (take: number, facts: Pick<CallFacts, "outcome"> & Partial<CallFacts>) =>
    recordCall(spaceIdOf(spaceRoot), {
      media: "video",
      flow: doc.path,
      ...traceOf(body),
      model,
      prompt,
      settings: {
        ...imageLogSettings(body, take, images.references.length),
        ...(body.duration ? { duration: body.duration } : {}),
        ...(frames.start ? { startFrame: true } : {}),
        ...(frames.end ? { endFrame: true } : {}),
        ...modelSettings,
      },
      ...(files.length ? { files: [...clips.kept, ...audio.kept].map((clip) => clip.path) } : {}),
      ...facts,
    });

  // One request for these inputs at a time, as for an image, so two new takes
  // never pick the same number.
  return withFileLock(path.join(folderPath, digest), async (): Promise<StartedVideo> => {
    const highest = Math.max(
      await highestTake(folderPath, digest),
      await liveHighestTake(runner, spaceRoot, rooted, key),
    );
    const take = pickTake(body.take, highest);
    const existing = await findResult(folderPath, digest, take, start);
    if (existing) {
      const { found, carried } = existing;
      const kept = carried
        ? found
        : path.basename(
            await saveResult(
              folderPath,
              start,
              digest,
              take,
              copyOf(createReadStream(path.join(folderPath, found)), found),
            ),
          );
      await logged(take, { outcome: "reused", outputs: [`${folder}/${kept}`] });
      return { found: { path: `${folder}/${kept}`, model, take, reused: true, resumed: false, warnings } };
    }

    const { job, resumed } = await beganOrFailed(logged, take, () =>
      beginOrJoin(
        runner,
        spaceRoot,
        {
          kind: "video",
          digest: key,
          take,
          document: doc.path,
          ...(body.startId !== undefined ? { startId: body.startId } : {}),
          folder: rooted,
          folderName: folder,
          stem: start.filled,
          prefix: start.typed,
          model,
          summary: jobSummary(body.prompt),
          settings: jobSettings({ aspectRatio: body.aspectRatio, resolution: body.resolution, duration }),
        },
        async () => {
          const started = await startVideoJob(resolved.model, {
            prompt,
            startFrame: frames.start,
            endFrame: frames.end,
            references,
            aspectRatio: body.aspectRatio as `${number}:${number}` | undefined,
            resolution: shortSide ? resolutionSize(shortSide) : undefined,
            duration,
            modelSettings,
          });
          return { ...started, warnings: [...warnings, ...started.warnings] };
        },
      ),
    );
    return { job, resumed, folder, model, take };
  });
}

/** What a run hands on once its job saved `file`. One job, one price: only
 * the request that started it reports the quote. */
function videoResponse(
  started: { job: JobRecord; resumed: boolean; folder: string; model: string; take: number },
  file: string,
): GenerateVideoResponse {
  const { job, resumed, folder, model, take } = started;
  const provider = job.provider;
  return {
    path: `${folder}/${file}`,
    model,
    take,
    reused: false,
    resumed,
    warnings: provider?.warnings ?? [],
    ...(!resumed && provider?.notes.length ? { notes: provider.notes } : {}),
    ...(!resumed && provider?.quote ? { quote: provider.quote } : {}),
  };
}

/** Generates a clip, or finds it, and waits for it in-process: a headless
 * run's call. The editor's route answers once the job is recorded instead,
 * and its run waits through /api/jobs. */
export async function performSandboxGenerateVideo(
  spaceRoot: string,
  doc: SandboxDocument,
  body: GenerateVideoRequestBody,
  signal?: AbortSignal,
  runner: JobRunner = jobRunner(),
): Promise<GenerateVideoResponse> {
  const started = await startSandboxGenerateVideo(spaceRoot, doc, body, runner);
  if ("found" in started) return started.found;
  return videoResponse(started, await collectJob(runner, started, signal, "clip"));
}
