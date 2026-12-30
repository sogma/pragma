// What a Flow may touch, checked and then done: given a request's `kind` and
// document path, the grant subject its approvals are checked against
// (grants.ts) and which capabilities the document declares — a Flow's,
// derived from its graph.
//
// The /api/flow/* routes do nothing kind-specific themselves: everything
// that differs between kinds is a row in KINDS below, so another kind is
// another row, not another set of handlers.

import { createHash } from "node:crypto";
import path from "node:path";
import { findSpaceId, loadGlobalConfig } from "../config/loadConfig.ts";
import {
  AGENT_FLOW_NODE_ONLY,
  AGENT_FLOW_UNSUPPORTED_SETTINGS,
  type FlowAgent,
  flowAgentOf,
  isAgentModelRef,
} from "../protocol/agentSetup.ts";
import {
  type AccessKind,
  type AddRowResponse,
  type CanvasLayerRead,
  type CanvasReplacement,
  type ClipFacts,
  type ContextScopesResponse,
  EFFORT_LEVELS,
  type FlowMatchDocumentsResponse,
  type FlowReadResult,
  type FlowRequestBody,
  type FlowSaveImageRequestBody,
  type FlowSaveImageResponse,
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
  type PickedImagePayload,
  type ReferenceImagePayload,
  type UpdateRowResponse,
  type VideoReferencePayload,
  type WriteTableResponse,
} from "../protocol/api.ts";
import { parseClassFile } from "../protocol/classFile.ts";
import {
  type ContextAllows,
  type ContextPlace,
  contextScopes,
  createPictureBudget,
  type PictureBudget,
  type PreparedContext,
  placeContext,
  prepareContext,
  readContext,
} from "../protocol/contextLibrary.ts";
import { columnAddresses } from "../protocol/flowExecutors.ts";
import { capabilityDigest } from "../protocol/flowFile.ts";
import type { AffixMode, FrameKind } from "../protocol/flowNodes.ts";
import {
  columnCapabilityOfKey,
  computeFlowCapabilities,
  type GenerationUse,
  IMAGE_REFERENCE_SLOTS,
  modelSettingValues,
  nodesLeftOut,
  pathClasses,
  rowColumnUses,
  runCapabilities,
  seedForTake,
  type WiredAccess,
  type WiredPin,
  wiredCapability,
  wiredCapabilityOfKey,
  wiredPathAccess,
} from "../protocol/flowNodes.ts";
import { slotNumbers } from "../protocol/flowSlots.ts";
import { heldByFolder, readFolderOfKey } from "../protocol/folderGrants.ts";
import { createGlossaryIndex, resolveGlossaryName } from "../protocol/glossaryNames.ts";
import { callImageModel } from "../protocol/imageGeneration.ts";
import { isImageResolution } from "../protocol/imageResolution.ts";
import { canvasReadsForRun, replacedCanvasLayers } from "../protocol/loadCanvasNode.ts";
import type { ClassQuery, ClassQueryResult } from "../protocol/loadClassNode.ts";
import { addTextToNote } from "../protocol/markdownTitle.ts";
import { documentsNamedIn, type NamedDocument } from "../protocol/matchDocumentsNode.ts";
import { isMediaStep, type MediaFile, type MediaGraph } from "../protocol/mediaValue.ts";
import { isPrivateMetadata } from "../protocol/metadata.ts";
import { defaultTextModel, noTextModelError, textCallOf } from "../protocol/modelProvider.ts";
import type { MentionKind } from "../protocol/referenceMentions.ts";
import { formatRootPath, isDeclaredAddress, isHiddenPath, resolveDeclaredPath } from "../protocol/relativeReference.ts";
import {
  RESOLVE_REFERENCES_NODE_TYPE,
  type ReferenceQuery,
  type ReferenceSelection,
  type ReferenceSource,
  referenceKind,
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
import {
  addRow,
  emptyTable,
  type PreparedTable,
  parseTableFile,
  prepareTable,
  RefusedTableChange,
  type RowUpdate,
  serializeTableFile,
  type TableFile,
  type TableShape,
  type TableWriteContext,
  updateRow,
  writeTable,
} from "../protocol/tableLibrary.ts";
import { dispatchAgentText, generationEffort, substituteVariables } from "../protocol/textGeneration.ts";
import { usageOf } from "../protocol/tokenUsage.ts";
import {
  audioMediaTypeForPath,
  type ContextFile,
  type ContextMessage,
  type ContextSent,
  extensionForMediaType,
  type FlowGraph,
  type FlowReadClassCapability,
  type FlowReadColumnCapability,
  type FlowWriteColumnCapability,
  flowCapabilityKey,
  isCanvasFile,
  isClassFile,
  isColumnCapability,
  isFlowFile,
  isInlineImage,
  isLutFile,
  isMarkdownFile,
  isTableFile,
  noFileAt,
  notARasterImage,
  notAVideo,
  notReadableFromLibrary,
  RASTER_IMAGE_EXTENSIONS,
  type RasterImageMediaType,
  rasterImageMediaTypeForPath,
  videoMediaTypeForPath,
} from "../protocol/types.ts";
import { type DeclaredVideoInputs, imageJobSettings, jobSettings, startVideoJob } from "../protocol/videoGeneration.ts";
import { resolutionName, resolutionShortSide, resolutionSize } from "../protocol/videoResolution.ts";
import { audioFormatOf } from "./audioFormat.ts";
import { canvasLayerReads, drawCanvasFor, findCanvas, RefusedReplacement, UndrawableCanvas } from "./canvasPicture.ts";
import { type CanvasPictureStore, createDiskCanvasPictureStore } from "./canvasPictureStore.ts";
import { type GrantedClass, queryClassRows, readClassRows } from "./classRows.ts";
import { contentFiles } from "./contentFiles.ts";
import { type ContextLook, lookFurther, refusesTools } from "./contextLook.ts";
import { flowSolids, type PrepareSolids } from "./flowCanvasSolids.ts";
import { findResult, highestTake, pickTake, type ResultStart, resultStart, saveResult } from "./generatedResults.ts";
import { type CallFacts, recordCall, recordRead, spaceIdOf, traceOf } from "./generationLog.ts";
import { type GrantSubject, grantedCapabilities, grantPath, isCapabilityGranted } from "./grants.ts";
import { withHeaderReader } from "./headerReader.ts";
import { writeDocument } from "./history.ts";
import { type InlinePicture, inlinePicture, type Picture, shownSize } from "./imageProcessor.ts";
import { type JobOutcome, type JobRunner, jobRunner, type NewJob } from "./jobRunner.ts";
import { type JobRecord, jobSummary } from "./jobs.ts";
import { lutTable } from "./lutTables.ts";
import { type ResolvedImageModel, type ResolvedVideoModel, resolveImageModel } from "./mediaModels.ts";
import { digestOf, type MediaPicture, mediaPicture } from "./mediaPicture.ts";
import { type ModelSupport, modelSupport, supportWith } from "./modelSupport.ts";
import { diskContextHost } from "./pathContext.ts";
import { readFlowFile } from "./readFlowFile.ts";
import { keptReferences, ReferencesRefused } from "./referenceImages.ts";
import { readReferenceNotes } from "./referenceNotes.ts";
import { inspectHeldWrite, PathAccessError, resolveHeldPath, resolveWithinSpace } from "./rootedFiles.ts";
import { keepRunRead, runReadKey } from "./runReads.ts";
import { recordDocumentChange } from "./saveDocument.ts";
import { saveImage } from "./savedImages.ts";
import { readSpaceFile, withFileLock, writeFileAtomic } from "./spaceFiles.ts";
import { walkSpace } from "./spaceWalk.ts";
import { runGenerate, runGenerateObjects, runGenerateOptions } from "./textGeneration.ts";
import { isPrivateFile, listRootPaths, rootScopesOnDisk } from "./tree.ts";
import { readClipHeader, UnreadableVideoFormat } from "./videoFormat.ts";
import type { AgentImage } from "./workArea/agentHost.ts";
import { agentImage, checkAgentImageBudget } from "./workArea/agentImages.ts";
import { WorkAreaError } from "./workArea/spaceFS.ts";

// One declared capability, kind-agnostic: its grant key, plus the type and
// target address the read and write routes match a request against.
export interface DeclaredCapability {
  key: string;
  type: string;
  path?: string;
  // A column grant's column id, beside its Table's `path`.
  column?: string;
}

export interface FlowDocument {
  graph: FlowGraph;
  kind: AccessKind;
  // The grant key (grants.ts) of the file the request named.
  path: string;
  subject: GrantSubject;
  // "This flow" — the subject of a refusal message.
  label: string;
  capabilities: DeclaredCapability[];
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

// A request refused before touching anything: a malformed body, a kind the
// path doesn't match, an undeclared capability (400), or a declared one the
// user hasn't granted (403).
// 502 is a provider that failed the call, as opposed to a request pragma
// refused.
export class FlowRequestError extends Error {
  readonly status: 400 | 403 | 404 | 409 | 502;

  constructor(status: 400 | 403 | 404 | 409 | 502, message: string) {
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
    capabilities: DeclaredCapability[];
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

const KINDS: Record<AccessKind, KindRow> = {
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

function isAccessKind(value: unknown): value is AccessKind {
  return typeof value === "string" && Object.keys(KINDS).includes(value);
}

/** Reads the document a request names. A kind the path's extension
 * doesn't match is refused: a request can't borrow one kind's rules for a
 * file of another. Given its `graph`, read already, the document is that
 * graph and the file isn't read again. */
export async function readFlowDocument(
  spaceRoot: string,
  kind: unknown,
  relativePath: unknown,
  graph?: FlowGraph,
): Promise<FlowDocument> {
  if (!isAccessKind(kind)) throw new FlowRequestError(400, "Unknown document kind");
  if (typeof relativePath !== "string" || !relativePath) throw new FlowRequestError(400, "Missing path");
  const row = KINDS[kind];
  if (!row.isFile(relativePath)) throw new FlowRequestError(400, `Not a ${kind} document: ${relativePath}`);
  const filePath = resolveWithinSpace(spaceRoot, relativePath);
  const docPath = grantPath(spaceRoot, filePath);
  const saved = graph ?? (await row.read(filePath));
  const described = row.describe(saved, docPath);
  const { contentHash, ...access } = described;
  const subject = { path: docPath, contentHash };
  return { kind, graph: saved, path: docPath, subject, label: `This ${kind}`, ...access };
}

/** The declaration of `type` a request for `target` falls under, if any:
 * one naming the file itself or its folder — flat containment, matching a
 * Flow's folder nodes' non-recursive listing.
 *
 * Compared as addresses, so a request finds its declaration however either
 * spells the path, and a library's file only matches a declaration naming
 * that library. */
function declaredFor(doc: FlowDocument, type: string, target: RootedPath): DeclaredCapability | undefined {
  const address = formatDeclaredPath(target);
  const folder = target.path === "" ? undefined : formatDeclaredPath(folderOf(target));
  return doc.capabilities.find(
    (capability) => capability.type === type && (capability.path === address || capability.path === folder),
  );
}

/** The declared read `target` falls under, if any: the file or its folder. */
export function findReadCapability(doc: FlowDocument, target: RootedPath): DeclaredCapability | undefined {
  return declaredFor(doc, "readFile", target);
}

/** The SHA-256 of a file's bytes, as hex, read through rather than held. */
export async function fileDigest(filePath: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of contentFiles.stream(filePath)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

// A clip's facts and digest, never its bytes: a run hands the clip on by
// reference, and whoever sends it reads the bytes then (docs/flow.md's Ports
// and types).
async function readClip(filePath: string, mediaType: string, shown: string): Promise<ClipFacts> {
  try {
    const header = await withHeaderReader(filePath, (read, size) => readClipHeader(mediaType, read, size));
    const { width, height, duration, frameRate, variableFrameRate } = header;
    const digest = await fileDigest(filePath);
    return { mediaType, digest, width, height, duration, frameRate, variableFrameRate };
  } catch (error) {
    if (error instanceof UnreadableVideoFormat) throw new FlowRequestError(400, `"${shown}": ${error.message}`);
    throw error;
  }
}

// A LUT is read here, so a broken one fails the node that names it and not
// whichever draws the picture.
async function lutDigest(filePath: string, shown: string): Promise<string> {
  const data = await contentFiles.readBytes(filePath);
  const digest = digestOf(data);
  const read = lutTable(digest, data);
  if ("problem" in read) throw new FlowRequestError(400, `"${shown}": ${read.problem}`);
  return digest;
}

// A raster image as a run carries it: base64, in a type a model takes.
async function imageValue(mediaType: RasterImageMediaType, data: Uint8Array, shown: string) {
  try {
    const picture = await inlinePicture({ mediaType, data });
    const bytes = Buffer.from(picture.data.buffer, picture.data.byteOffset, picture.data.byteLength);
    return { mediaType: picture.mediaType, data: bytes.toString("base64") };
  } catch (error) {
    throw new FlowRequestError(400, `"${shown}": ${error instanceof Error ? error.message : error}`);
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
 * Only raster images, audio, video and LUTs are read from a library. Listing
 * a library for display gives no authority to hand its documents to a run.
 */
export async function readFlowTarget(spaceRoot: string, resolvedTargetPath: string): Promise<FlowReadResult> {
  const { filePath, rooted } = resolveHeldPath(spaceRoot, resolvedTargetPath, "read");
  const inLibrary = isLibraryRoot(rooted.root);

  try {
    const mediaType = rasterImageMediaTypeForPath(filePath);
    if (mediaType) {
      const data = await contentFiles.readBytes(filePath);
      const { width = null, height = null } = (await shownSize({ mediaType, data })) ?? {};
      return { kind: "image", mediaType, digest: digestOf(data), size: data.byteLength, width, height };
    }
    const videoType = videoMediaTypeForPath(filePath);
    if (videoType) return { kind: "video", ...(await readClip(filePath, videoType, resolvedTargetPath)) };
    const audioType = audioMediaTypeForPath(filePath);
    if (audioType) {
      const { duration } = await audioFormatOf(filePath);
      return { kind: "audio", mediaType: audioType, digest: await fileDigest(filePath), duration };
    }
    if (isLutFile(filePath)) return { kind: "lut", digest: await lutDigest(filePath, resolvedTargetPath) };
    // Not readTableFile: it reads a file that isn't there as an empty one,
    // and a Flow would run on nothing. Blank or unparseable text still reads
    // as empty, as it does there. Through the space read, so a private one is
    // refused as a private note is.
    if (!inLibrary && isTableFile(filePath)) {
      const table = parseTableFile(await readSpaceFile(spaceRoot, rooted.path)) ?? emptyTable();
      return { kind: "table", columns: table.columns, rows: table.rows };
    }

    if (inLibrary) throw new FlowRequestError(400, notReadableFromLibrary(resolvedTargetPath));
    return { kind: "text", content: await readSpaceFile(spaceRoot, rooted.path) };
  } catch (error) {
    // A graph keeps a path after its file moves or goes, and the raw ENOENT
    // names the absolute path on disk rather than the one the graph stores.
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new FlowRequestError(404, noFileAt(resolvedTargetPath));
    }
    throw error;
  }
}

// ── Performing a granted capability ─────────────────────────────────────
//
// The enforcement half, kept here rather than inside the /api/flow/*
// route closures so a second caller can't get a second copy of it: the
// headless Flow runner (flowRun.ts) calls these rather than re-deriving the
// checks, since server-side enforcement only holds while there is one
// implementation of it.

async function requireGranted(spaceRoot: string, doc: FlowDocument, key: string): Promise<void> {
  checkGrant(doc, key, await isCapabilityGranted(spaceRoot, doc.subject, key));
}

function checkGrant(doc: FlowDocument, key: string, granted: boolean): void {
  if (!granted) {
    throw new FlowRequestError(403, `${doc.label} hasn't been granted "${key}"`);
  }
}

/** Where a path a request names leads, read from the document's folder as
 * the document's own paths are, before any capability is matched. */
function resolveDeclared(doc: FlowDocument, declaredPath: string): RootedPath {
  try {
    return resolveDeclaredPath(dirnameOf(doc.path), declaredPath);
  } catch (error) {
    throw new FlowRequestError(400, error instanceof Error ? error.message : String(error));
  }
}

/** The capability a wired path asks for, when the document has a pin a wire
 * could bring it on. It is no declaration: its key is as good as a user's
 * allowing it. */
function wiredRequest(
  doc: FlowDocument,
  access: WiredAccess | GenerationUse | "class" | "documents",
  target: RootedPath,
): DeclaredCapability | undefined {
  const capability = wiredCapability(doc.wired, access, formatDeclaredPath(target));
  return capability && { key: flowCapabilityKey(capability), type: capability.type, path: capability.path };
}

function folderOf(target: RootedPath): RootedPath {
  return { root: target.root, path: dirnameOf(target.path) };
}

/** Refuses a write of `target` the document doesn't declare, or hasn't been
 * granted: every write made for a document asks here, by the same match. A
 * wired path asks for its file, or for its folder when a node writes into
 * one, so either key allows the write once granted. */
async function requireWrite(spaceRoot: string, doc: FlowDocument, target: RootedPath, asked: string): Promise<void> {
  const candidates = [
    declaredFor(doc, "writeDocument", target),
    wiredRequest(doc, "write", target),
    target.path === "" ? undefined : wiredRequest(doc, "write", folderOf(target)),
  ].filter((capability) => capability !== undefined);
  if (candidates.length === 0) throw new FlowRequestError(400, `${doc.label} doesn't declare a write of "${asked}"`);
  for (const capability of candidates) {
    if (await isCapabilityGranted(spaceRoot, doc.subject, capability.key)) return;
  }
  if ((await columnGrantCovering(spaceRoot, doc, "writeColumn", target)) !== undefined) return;
  throw new FlowRequestError(403, `${doc.label} hasn't been granted "${candidates[0].key}"`);
}

/** The granted column grant that reaches `target`, if one does: the Table's
 * column names it as the request comes, read as a run hands the column on
 * (docs/protocol.md, For Each zones). Checked against the Table on disk, so
 * a value changed since the run read the row reaches only what it says now. */
async function columnGrantCovering(
  spaceRoot: string,
  doc: FlowDocument,
  type: "readColumn" | "writeColumn",
  target: RootedPath,
): Promise<string | undefined> {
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
    if (file && columnAddresses(doc.path, candidate.path, file, candidate.column).has(address)) return candidate.key;
  }
  return undefined;
}

/** The granted Class grant that reaches `target`, if one does: a Class whose
 * notes a Load Class hands a node holds it as the request comes, read on
 * disk, so a note that left the Class since the run read it is reached no
 * more. */
async function classGrantCovering(
  spaceRoot: string,
  doc: FlowDocument,
  target: RootedPath,
): Promise<string | undefined> {
  if (target.root !== "space") return undefined;
  const wanted = formatRootedPath(target);
  for (const address of doc.classNotes) {
    const key = `readClass:${address}`;
    if (!(await isCapabilityGranted(spaceRoot, doc.subject, key))) continue;
    const held = parseRootedPath(address);
    if (held.root !== "space" || !isClassFile(held.path)) continue;
    const granted = await readGrantedClass(spaceRoot, held.path).catch(() => undefined);
    if (!granted) continue;
    const read = await readClassRows(spaceRoot, { kind: "flow", ...granted }).catch(() => undefined);
    if (read?.rows.some((row) => row.path === wanted)) return key;
  }
  return undefined;
}

/** A column grant a Button's rows may ask for: a column the graph's Button
 * zones use with that access, in a Table of the space, by its address in
 * its one spelling. */
function rowColumnOf(doc: FlowDocument, key: string): FlowReadColumnCapability | FlowWriteColumnCapability | undefined {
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
export function declaresCapability(doc: FlowDocument, key: string): boolean {
  return (
    doc.capabilities.some((candidate) => candidate.key === key) ||
    wiredCapabilityOfKey(doc.wired, key) !== undefined ||
    rowColumnOf(doc, key) !== undefined ||
    readsUnderFolder(doc, key)
  );
}

/** Whether `key` is a folder grant the document has a use for: it declares a
 * read under that folder, or a wire or a text could name a file there. */
function readsUnderFolder(doc: FlowDocument, key: string): boolean {
  if (!readFolderOfKey(key)) return false;
  if (doc.wired.has("read") || doc.wired.has("referenceMedia")) return true;
  const folder = new Set([key]);
  return doc.capabilities.some((capability) => heldByFolder(folder, capability.key));
}

/** Reads a target the document declares, or one a wire chose, and has been
 * granted. Throws FlowRequestError when it allows no such read, or allows
 * one that nobody has approved. */
export async function performFlowRead(
  spaceRoot: string,
  doc: FlowDocument,
  targetPath: string,
  run?: string,
  pictures: CanvasPictureStore = createDiskCanvasPictureStore(),
): Promise<FlowReadResult> {
  const target = await requireReadable(spaceRoot, doc, targetPath, run);
  const canvas = target.root === "space" && isCanvasFile(target.path);
  const { read, layers } = canvas
    ? await readCanvasPicture(spaceRoot, doc, target, pictures)
    : { read: await readFlowTarget(spaceRoot, formatRootedPath(target)), layers: [] };
  if (run !== undefined) {
    for (const path of [formatRootedPath(target), ...layers]) {
      await recordRead(spaceIdOf(spaceRoot), { flow: doc.path, run, path });
    }
  }
  return read;
}

// The target a read names, once the document declares the read, or a wire
// chose it, and it is granted. What let a run read it is kept for the run.
async function requireReadable(
  spaceRoot: string,
  doc: FlowDocument,
  targetPath: string,
  run?: string,
): Promise<RootedPath> {
  const target = resolveDeclared(doc, targetPath);
  const key = await readingKey(spaceRoot, doc, target, targetPath);
  if (run !== undefined) keepRunRead(doc.path, run, formatDeclaredPath(target), key);
  return target;
}

/** The granted key that lets the document read `target`, or a refusal. */
async function readingKey(spaceRoot: string, doc: FlowDocument, target: RootedPath, asked: string): Promise<string> {
  const declared = findReadCapability(doc, target);
  if (declared) {
    await requireGranted(spaceRoot, doc, declared.key);
    return declared.key;
  }
  const covering =
    (await columnGrantCovering(spaceRoot, doc, "readColumn", target)) ??
    (await classGrantCovering(spaceRoot, doc, target));
  if (covering !== undefined) return covering;
  const wired = wiredRequest(doc, "read", target);
  if (!wired) throw new FlowRequestError(400, `${doc.label} doesn't declare a read of "${asked}"`);
  await requireGranted(spaceRoot, doc, wired.key);
  return wired.key;
}

/** Refuses a file a run passed on by reference unless the document may read
 * it now, or this run read it under a grant that still stands. */
async function requireStillReadable(
  spaceRoot: string,
  doc: FlowDocument,
  target: RootedPath,
  shown: string,
  run: string | undefined,
): Promise<void> {
  try {
    await readingKey(spaceRoot, doc, target, shown);
  } catch (error) {
    const key = run === undefined ? undefined : runReadKey(doc.path, run, formatDeclaredPath(target));
    if (key === undefined || !(await isCapabilityGranted(spaceRoot, doc.subject, key))) throw error;
  }
}

const changedSinceRead = (path: string): string =>
  `"${path}" changed after the Flow read it. Run again to use the new version`;

// What can't be done with a picture is the request's to fix, whoever says so.
async function refusing<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof FlowRequestError || error instanceof PathAccessError) throw error;
    throw new FlowRequestError(400, error instanceof Error ? error.message : String(error));
  }
}

/** The picture an image pin stands for, each of its files checked and read
 * again for this use. */
async function pictureOf(
  spaceRoot: string,
  doc: FlowDocument,
  image: MediaGraph,
  run: string | undefined,
): Promise<MediaPicture> {
  const { digest, sent, whole } = await refusing(() =>
    mediaPicture(image, (file) => openMediaFile(spaceRoot, doc, file, run)),
  );
  return { digest, sent: () => refusing(sent), whole: () => refusing(whole) };
}

async function openMediaFile(
  spaceRoot: string,
  doc: FlowDocument,
  { path: address, id }: MediaFile,
  run: string | undefined,
): Promise<Uint8Array> {
  // An address, not a path as a document writes one: a `#` in it is a
  // character of the file's name.
  let target: RootedPath;
  try {
    target = parseRootedPath(address);
  } catch (error) {
    throw new FlowRequestError(400, error instanceof Error ? error.message : String(error));
  }
  const shown = formatRootPath(target);
  await requireStillReadable(spaceRoot, doc, target, shown, run);
  const { filePath } = resolveHeldPath(spaceRoot, formatRootedPath(target), "read");
  if (!rasterImageMediaTypeForPath(filePath) && !isLutFile(filePath)) {
    throw new FlowRequestError(400, notARasterImage(shown));
  }
  const data = await contentFiles.readBytes(filePath).catch((error: NodeJS.ErrnoException) => {
    throw error.code === "ENOENT" ? new FlowRequestError(404, noFileAt(shown)) : error;
  });
  if (digestOf(data) !== id) throw new FlowRequestError(400, changedSinceRead(shown));
  return data;
}

const base64Of = ({ data }: Picture): string =>
  Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString("base64");

/** The bytes of an image a run passes by reference, for what takes no
 * reference: a text model, an Applet, a caller outside the app. */
export async function performFlowImage(
  spaceRoot: string,
  doc: FlowDocument,
  image: MediaGraph,
  run?: string,
): Promise<PickedImagePayload> {
  const picture = await pictureOf(spaceRoot, doc, image, run);
  return inlineOf(await picture.sent());
}

const inlineOf = (picture: InlinePicture): PickedImagePayload => ({
  mediaType: picture.mediaType,
  data: base64Of(picture),
});

// What takes a layer's place on a canvas. Drawn steps go in without loss. A
// file goes in as a model gets it, an AVIF as a WebP: the canvas's bytes name
// the paid results made from it, and drawing it another way would change them.
async function replacingPicture(
  spaceRoot: string,
  doc: FlowDocument,
  image: MediaGraph,
  run: string | undefined,
): Promise<PickedImagePayload> {
  const { sent, whole } = await pictureOf(spaceRoot, doc, image, run);
  if (!isMediaStep(image.parts[image.id])) return inlineOf(await sent());
  return { mediaType: "image/png", data: base64Of(await whole()) };
}

/** A canvas's picture with `replacements` drawn in place of their layers,
 * for this run alone: read as performFlowRead reads the canvas, except
 * that a replaced image layer's own image is never read, so it needs no
 * grant. */
export async function performFlowCanvasPicture(
  spaceRoot: string,
  doc: FlowDocument,
  targetPath: string,
  replacements: readonly CanvasReplacement<MediaGraph>[],
  run?: string,
  pictures: CanvasPictureStore = createDiskCanvasPictureStore(),
  preview = false,
  prepare: PrepareSolids = flowSolids,
): Promise<FlowReadResult> {
  const target = await requireReadable(spaceRoot, doc, targetPath, run);
  if (target.root !== "space" || !isCanvasFile(target.path)) {
    throw new FlowRequestError(400, `"${targetPath}" isn't a canvas`);
  }
  const drawn: CanvasReplacement[] = [];
  for (const { image, ...rest } of replacements) {
    drawn.push(image ? { ...rest, image: await replacingPicture(spaceRoot, doc, image, run) } : rest);
  }
  const { read, layers } = await readCanvasPicture(
    spaceRoot,
    doc,
    target,
    pictures,
    drawn,
    preview && run === undefined,
    prepare,
  );
  if (run !== undefined) {
    for (const path of [formatRootedPath(target), ...layers]) {
      await recordRead(spaceIdOf(spaceRoot), { flow: doc.path, run, path });
    }
  }
  return read;
}

/** A canvas as a run reads it: its flattened image, drawn only once each
 * image its layers draw is allowed too, so a grant of the canvas never reads
 * an image nobody allowed. Answers the picture and the images it read. */
async function readCanvasPicture(
  spaceRoot: string,
  doc: FlowDocument,
  target: RootedPath,
  pictures: CanvasPictureStore,
  replacements: readonly CanvasReplacement[] = [],
  preview = false,
  prepare?: PrepareSolids,
): Promise<{ read: FlowReadResult; layers: string[] }> {
  const shown = formatRootedPath(target);
  try {
    const granted = (key: string) => isCapabilityGranted(spaceRoot, doc.subject, key);
    const allow = (layer: CanvasLayerRead) => requireLayer(doc, layer, shown, granted);
    const drawn = await drawCanvasFor(spaceRoot, shown, allow, pictures, replacements, preview, prepare);
    if (!drawn) throw new FlowRequestError(400, `"${shown}" isn't a canvas this version of Pragma can read`);
    const image = await imageValue("image/png", drawn.data, shown);
    const from = [...new Set(drawn.reads.map(({ path }) => path))];
    const canvas = replacements.length ? { canvas: drawn.canvas } : {};
    const layers = from.map((path) => formatRootedPath(parseRootedPath(path)));
    return { read: { kind: "image", ...image, from, metadata: drawn.metadata, ...canvas }, layers };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new FlowRequestError(404, noFileAt(shown));
    if (error instanceof UndrawableCanvas) throw new FlowRequestError(400, `"${shown}": ${error.message}`);
    if (error instanceof RefusedReplacement) throw new FlowRequestError(400, error.message);
    throw error;
  }
}

/** Refuses a layer's image the document may not draw: allowed by a granted
 * key of the scope it sits in, which covers every image there, or by a
 * granted read that covers the image itself. */
export async function requireLayer(
  doc: FlowDocument,
  layer: CanvasLayerRead,
  canvas: string,
  granted: (key: string) => boolean | Promise<boolean>,
): Promise<void> {
  const key = flowCapabilityKey({ type: "readLayers", path: layer.scope });
  if (await granted(key)) return;
  if (await granted(flowCapabilityKey({ type: "readFile", path: layer.path }))) return;
  const declared = findReadCapability(doc, parseRootedPath(layer.path));
  if (declared && (await granted(declared.key))) return;
  throw new FlowRequestError(403, `${doc.label} hasn't been granted "${key}" for layer "${layer.name}" of "${canvas}"`);
}

/** Whether `key` lets the document's canvases draw from a scope one of them
 * draws an image in now, or, with a pin a wire could bring a canvas on, from
 * any scope: a key the consent routes accept beside the declared ones. */
export async function declaresCanvasLayer(spaceRoot: string, doc: FlowDocument, key: string): Promise<boolean> {
  if (!key.startsWith("readLayers:")) return false;
  const scope = key.slice("readLayers:".length);
  if (doc.wired.has("read")) return isDeclaredAddress(scope);
  // Two nodes can read the same canvas with different pins connected.
  const planned = new Map<string, CanvasLayerRead[]>();
  for (const { nodeId, capability } of runCapabilities(doc.graph, doc.path)) {
    if (capability.type !== "readFile" || capability.path === undefined || !isCanvasFile(capability.path)) continue;
    const canvas = parseRootedPath(capability.path);
    if (canvas.root !== "space") continue;
    try {
      let reads = planned.get(canvas.path);
      if (!reads) {
        const { filePath } = resolveHeldPath(spaceRoot, canvas.path, "read");
        const found = await findCanvas(spaceRoot, canvas.path, filePath);
        if (!found) continue;
        reads = canvasLayerReads(spaceRoot, found, canvas.path);
        planned.set(canvas.path, reads);
      }
      const replaced = replacedCanvasLayers(doc.graph, nodeId);
      if (canvasReadsForRun(reads, replaced).some((layer) => layer.scope === scope)) return true;
    } catch {
      // A canvas that can't be read now draws no layer to allow.
    }
  }
  return false;
}

export async function readGrantedClass(spaceRoot: string, classPath: string): Promise<GrantedClass> {
  const { rooted } = resolveHeldPath(spaceRoot, classPath, "read");
  let text: string;
  try {
    text = await readSpaceFile(spaceRoot, rooted.path);
  } catch {
    throw new FlowRequestError(404, noFileAt(classPath));
  }
  const file = parseClassFile(text);
  // Character references can spell the visibility key without its literal text.
  if (isPrivateMetadata(file?.metadata)) throw new FlowRequestError(404, noFileAt(classPath));
  return { path: rooted.path, file };
}

/** The rows of a Class the document declares a read of, or one a wire
 * chose, and has been granted, as `query` keeps them. Only the Class itself
 * is matched, never its folder: a grant reads one Class's notes. Each note
 * handed on is recorded as a read of the run. */
export async function performFlowClassRows(
  spaceRoot: string,
  doc: FlowDocument,
  targetPath: string,
  query: ClassQuery,
  run?: string,
): Promise<ClassQueryResult> {
  const target = resolveDeclared(doc, targetPath);
  const address = formatDeclaredPath(target);
  const asked =
    doc.capabilities.find((capability) => capability.type === "readClass" && capability.path === address) ??
    wiredRequest(doc, "class", target);
  if (!asked) throw new FlowRequestError(400, `${doc.label} doesn't declare a read of the Class "${targetPath}"`);
  await requireGranted(spaceRoot, doc, asked.key);
  if (target.root !== "space" || !isClassFile(target.path)) {
    throw new FlowRequestError(400, `"${targetPath}" isn't a Class of the space`);
  }
  const granted = await readGrantedClass(spaceRoot, target.path);
  const { paths, ...result } = await queryClassRows(spaceRoot, granted, query);
  if (run !== undefined) {
    for (const path of [granted.path, ...paths]) {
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
export async function performFlowMatchDocuments(
  spaceRoot: string,
  doc: FlowDocument,
  targetPath: string,
  text: string,
): Promise<FlowMatchDocumentsResponse> {
  const target = resolveDeclared(doc, targetPath);
  const address = formatDeclaredPath(target);
  const asked =
    doc.capabilities.find((capability) => capability.type === "readDocuments" && capability.path === address) ??
    wiredRequest(doc, "documents", target);
  if (!asked) {
    throw new FlowRequestError(400, `${doc.label} doesn't declare a read of the documents under "${targetPath}"`);
  }
  await requireGranted(spaceRoot, doc, asked.key);
  if (target.root !== "space") throw new FlowRequestError(400, `"${targetPath}" isn't a folder of the space`);
  const shown = formatRootPath(target, true);
  const { filePath: folder } = resolveHeldPath(spaceRoot, formatRootedPath(target), "read");
  const found = await contentFiles.stat(folder).catch(() => undefined);
  if (!found) throw new FlowRequestError(404, noFileAt(shown));
  if (!found.isDirectory()) throw new FlowRequestError(400, `"${formatRootPath(target)}" isn't a folder`);
  const { files } = await walkSpace(folder, "skip");
  const index = createGlossaryIndex(
    files.map((file) => (target.path === "" ? file : `${target.path}/${file}`)),
    target.path,
  );
  const documents: NamedDocument[] = [];
  for (const named of documentsNamedIn(text, (name) => resolveGlossaryName(index, name))) {
    if (await isPrivateFile(contentFiles.path(spaceRoot, named.path))) continue;
    documents.push({ name: named.name, path: formatRootPath({ root: "space", path: named.path }) });
  }
  return { documents };
}

/** The saved node chooses the collection. A grant for a different folder
 * or Class in the same graph cannot be used to substitute it. */
export async function performFlowReferenceNotes(
  spaceRoot: string,
  doc: FlowDocument,
  node: string,
  query: ReferenceQuery,
  run?: string,
): Promise<ReferenceSelection> {
  const source = doc.referenceSources.get(node);
  if (!source) throw new FlowRequestError(400, "No reference source on this node");
  const target = resolveDeclared(doc, source.path);
  const address = formatDeclaredPath(target);
  await requireGranted(spaceRoot, doc, `${source.type}:${address}`);
  const byClass = source.type === "readClass";
  if (target.root !== "space" || (byClass && !isClassFile(target.path))) {
    throw new FlowRequestError(400, "Choose a folder or Class in the space");
  }
  const { filePath } = resolveHeldPath(spaceRoot, target.path, "read");
  const found = await contentFiles.stat(filePath).catch(() => undefined);
  if (!found) throw new FlowRequestError(404, noFileAt(source.path));
  if (byClass ? !found.isFile() : !found.isDirectory()) {
    throw new FlowRequestError(400, `Expected a ${byClass ? "Class" : "folder"} at "${source.path}"`);
  }
  const collection = byClass ? await readGrantedClass(spaceRoot, target.path) : target.path;
  const result = await readReferenceNotes(spaceRoot, collection, query);
  if (run !== undefined) {
    const spaceId = spaceIdOf(spaceRoot);
    if (typeof collection !== "string") await recordRead(spaceId, { flow: doc.path, run, path: collection.path });
    for (const note of result.notes) {
      // A media file is only listed here. Its own read records it.
      for (const { path } of [note, ...note.children]) {
        if (!referenceKind(path)) await recordRead(spaceId, { flow: doc.path, run, path: path.slice(1) });
      }
    }
  }
  return result;
}

/** Writes `content` over a target the document declares and has been
 * granted: a plain utf8 write with no format enforcement, deliberately, since
 * a write to a granted path is the same overwrite as the document's own
 * save. */
export async function performFlowWrite(
  spaceRoot: string,
  doc: FlowDocument,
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
  if (!(await contentFiles.stat(path.dirname(filePath)).catch(() => undefined))?.isDirectory()) {
    throw new FlowRequestError(400, `"${formatRootPath(folderOf(target), true)}" isn't a folder`);
  }
  await writeDocument(spaceRoot, filePath, content, { source: "flow", sourceRef: doc.path });
  await recordGrantedWrite(spaceRoot, filePath, rooted, content);
}

/** Saves an image a run passes on into a folder the document declares a write
 * of, or one a wire chose, and has been granted. */
export async function performFlowSaveImage(
  spaceRoot: string,
  doc: FlowDocument,
  { targetPath, image, run, ...settings }: Omit<FlowSaveImageRequestBody, keyof FlowRequestBody>,
): Promise<FlowSaveImageResponse> {
  const target = resolveDeclared(doc, targetPath);
  await requireWrite(spaceRoot, doc, target, targetPath);
  const picture = async () => (await pictureOf(spaceRoot, doc, image, run)).whole();
  return refusing(() => saveImage(spaceRoot, target, settings, picture));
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
export async function performFlowAddToNote(
  spaceRoot: string,
  doc: FlowDocument,
  targetPath: string,
  text: string,
  mode: AffixMode,
): Promise<void> {
  const resolved = resolveDeclared(doc, targetPath);
  await requireWrite(spaceRoot, doc, resolved, targetPath);
  const target = formatRootedPath(resolved);
  if (!isMarkdownFile(target)) throw new FlowRequestError(400, `"${targetPath}" isn't a markdown note`);
  const { filePath, rooted } = resolveHeldPath(spaceRoot, target, "write");

  await withFileLock(filePath, async () => {
    const before = await contentFiles.readText(filePath).catch(() => undefined);
    if (before === undefined) throw new FlowRequestError(400, noFileAt(target));
    const content = addTextToNote(before, text, mode);
    if (content === before) return;
    await writeDocument(spaceRoot, filePath, content, { source: "flow", sourceRef: doc.path });
    await recordGrantedWrite(spaceRoot, filePath, rooted, content);
  });
}

// Read under the editor's save lock so a row change sees the latest
// snapshot and never overwrites a save made between its read and write.
async function changeGrantedTable(
  spaceRoot: string,
  doc: FlowDocument,
  targetPath: string,
  kind: "row" | "table",
  change: (prepared: PreparedTable, context: TableWriteContext) => TableFile,
): Promise<AddRowResponse> {
  const resolved = resolveDeclared(doc, targetPath);
  await requireWrite(spaceRoot, doc, resolved, targetPath);
  const target = formatRootedPath(resolved);
  if (!isTableFile(target)) throw new FlowRequestError(400, `"${targetPath}" isn't a table`);
  const { filePath, rooted } = resolveHeldPath(spaceRoot, target, "write");
  if (kind === "table" && !(await contentFiles.stat(path.dirname(filePath)).catch(() => undefined))?.isDirectory()) {
    throw new FlowRequestError(400, `"${formatRootPath(folderOf(resolved), true)}" isn't a folder`);
  }
  const written = formatRootedPath(rooted);
  return withFileLock(filePath, async () => {
    // Only a whole write may create a missing file. Treating a failed
    // read as blank could erase the title, metadata and links.
    const original = await contentFiles.readText(filePath).catch((error: unknown) => {
      if (kind === "row") throw new FlowRequestError(400, noFileAt(target));
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
      throw error;
    });
    const table = parseTableFile(original);
    if (!table) {
      const noun = kind === "row" ? "Table" : "file";
      throw new FlowRequestError(400, `"${targetPath}" is a ${noun} this version of Pragma can't fully read`);
    }
    let next: TableFile;
    try {
      next = change(prepareTable(table), {
        original,
        targetPath,
        now: new Date(),
        paths: {
          sourceDir: dirnameOf(doc.path),
          tableDir: dirnameOf(written),
          scopes: rootScopesOnDisk(spaceRoot, written),
        },
      });
    } catch (error) {
      if (error instanceof RefusedTableChange) throw new FlowRequestError(400, error.message);
      throw error;
    }
    if (next === table) return { path: written };
    const content = serializeTableFile(next);
    await writeDocument(spaceRoot, filePath, content, { source: "flow", sourceRef: doc.path });
    await recordGrantedWrite(spaceRoot, filePath, rooted, content);
    return { path: written };
  });
}

export async function performFlowAddRow(
  spaceRoot: string,
  doc: FlowDocument,
  targetPath: string,
  values: Record<string, string>,
): Promise<AddRowResponse> {
  return changeGrantedTable(spaceRoot, doc, targetPath, "row", (table, context) => addRow(table, values, context));
}

export async function performFlowUpdateRow(
  spaceRoot: string,
  doc: FlowDocument,
  targetPath: string,
  request: RowUpdate,
): Promise<UpdateRowResponse> {
  return changeGrantedTable(spaceRoot, doc, targetPath, "row", (table, context) => updateRow(table, request, context));
}

export async function performFlowWriteTable(
  spaceRoot: string,
  doc: FlowDocument,
  targetPath: string,
  shape: TableShape,
  rows: readonly Record<string, string>[],
): Promise<WriteTableResponse> {
  return changeGrantedTable(spaceRoot, doc, targetPath, "table", (table, context) =>
    writeTable(table, shape, rows, context),
  );
}

/** One `generateText` grant covers generate-options too: a different response
 * shape off the same model-call trust boundary, not a separate grantable
 * capability. */
async function requireGenerate(spaceRoot: string, doc: FlowDocument): Promise<void> {
  if (!doc.capabilities.some((candidate) => candidate.type === "generateText")) {
    throw new FlowRequestError(400, `${doc.label} doesn't declare the generateText capability`);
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
  doc: FlowDocument,
  address: unknown,
): Promise<{ plan: PreparedContext; place: ContextPlace; key: string }> {
  if (typeof address !== "string" || !address.trim()) throw new FlowRequestError(400, "context must be a path");
  const target = resolveDeclared(doc, address);
  if (isLibraryRoot(target.root)) {
    throw new FlowRequestError(400, `"${address}" is in a library, which has no context to send`);
  }
  const plan = prepareContext(await listRootPaths(spaceRoot));
  const place = placeContext(plan, target.path);
  if (!place) throw new FlowRequestError(404, noFileAt(formatRootPath(target)));
  const capability = wiredCapability(doc.wired, "context", formatDeclaredPath({ root: "space", path: place.scope }));
  if (!capability) throw new FlowRequestError(400, `${doc.label} has no context pin with a wire`);
  return { plan, place, key: flowCapabilityKey(capability) };
}

/** The files a generation request's `context` starts from, once the scope
 * its path sits in is granted, and the look further in that scope's folder.
 * Undefined for a request without one. A file or picture from another
 * scope goes only while the Flow holds that scope's grant: with no one
 * present to ask, the rest is left out and said. */
async function requestContext(
  spaceRoot: string,
  doc: FlowDocument,
  body: GenerateRequestBody,
): Promise<RequestContext | undefined> {
  if (body.context === undefined) return undefined;
  const { plan, place, key } = await placeRequested(spaceRoot, doc, body.context);
  const granted = new Set(await grantedCapabilities(spaceRoot, doc.subject));
  checkGrant(doc, key, granted.has(key));
  const allows: ContextAllows = (scope) => {
    const capability = wiredCapability(doc.wired, "context", scope);
    return capability !== undefined && granted.has(flowCapabilityKey(capability));
  };
  // A context's pictures are labeled past every image pin the node sent.
  const sentPins = Object.keys(body.images ?? {}).map((key) => Number(/^image_(\d+)$/.exec(key)?.[1] ?? 0));
  const pictures = createPictureBudget(Math.max(0, ...sentPins) + 1);
  const { files, messages } = await readContext(diskContextHost(spaceRoot), plan, place, { pictures, allows });
  const shown = formatRootPath({ root: "space", path: place.path }, place.type === "directory");
  // The look reaches as far as the level the generation will run at.
  const look = await lookFurther(
    spaceRoot,
    plan,
    place,
    files.map((file) => file.path),
    { effort: generationEffort(body.model, body.effort), pictures, allows },
  );
  return { shown, files, messages, look, pictures };
}

/** Every scope a generation's `context` would send from, its path's own
 * first, so a run can ask for those not yet allowed, in one prompt, before
 * its call. Answered only to a Flow that may generate. */
export async function performFlowContextScopes(
  spaceRoot: string,
  doc: FlowDocument,
  context: unknown,
): Promise<ContextScopesResponse> {
  await requireGenerate(spaceRoot, doc);
  const { plan, place } = await placeRequested(spaceRoot, doc, context);
  return { scopes: await contextScopes(diskContextHost(spaceRoot), plan, place) };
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
    throw new FlowRequestError(400, `effort must be one of ${EFFORT_LEVELS.join(", ")}`);
  }
}

function requireImages(images: GenerateRequestBody["images"]): void {
  for (const [key, image] of Object.entries(images ?? {})) {
    if (!isInlineImage(image?.mediaType, image?.data)) {
      throw new FlowRequestError(400, `images.${key} must be a JPEG, PNG, GIF or WebP image as base64`);
    }
  }
}

type TextResponse = GenerateResponse | GenerateOptionsResponse | GenerateObjectsResponse;

// A text call as the generation log keeps it: the instruction as its
// placeholders filled it, the values beside it, and what came back or why
// nothing did.
function logText(
  spaceRoot: string,
  doc: FlowDocument,
  body: GenerateRequestBody & { numOptions?: number; numObjects?: number },
  media: "text" | "options" | "objects",
  timing: { started: number; contextPrepMs?: number },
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
    model: result?.model ?? body.model ?? "",
    usage: "error" in answer ? usageOf(answer.error) : result?.usage,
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
    ms: result?.modelMs ?? Date.now() - timing.started,
    contextPrepMs: timing.contextPrepMs,
  });
}

function requireDefault(expected: string, actual: string | undefined) {
  if (expected !== (actual ?? ""))
    throw new FlowRequestError(409, "The default text model changed. Check the model and run the Flow again.");
}

// What every text generation checks before its call, and the files its
// context pin sends with it, looked further among when it can.
async function performTextGeneration<B extends GenerateRequestBody, T extends TextResponse>(
  spaceRoot: string,
  doc: FlowDocument,
  body: B,
  media: "text" | "options" | "objects",
  run: (request: B, files?: ContextFile[], look?: ContextLook) => Promise<T>,
): Promise<T> {
  await requireGenerate(spaceRoot, doc);
  requireEffort(body.effort);
  requireImages(body.images);
  if (body.model !== undefined && typeof body.model !== "string")
    throw new FlowRequestError(400, "Choose a text model.");
  // Pin the choice before checking its grants. A settings change while
  // preparing context must never redirect the call to another provider.
  const call = textCallOf(body.model || undefined, body.effort);
  if (body.expectedDefault !== undefined) {
    if (body.model) throw new FlowRequestError(400, "Choose a model or use the default.");
    requireDefault(body.expectedDefault, call.model);
  }
  body = { ...body, ...call };
  if (isAgentModelRef(body.model)) {
    const choice = flowAgentOf(body.model);
    if (!choice) throw new FlowRequestError(400, "Choose a supported text model for this Flow.");
    if (media !== "text") throw new FlowRequestError(400, AGENT_FLOW_NODE_ONLY);
    if (body.context !== undefined || body.effort !== undefined)
      throw new FlowRequestError(400, AGENT_FLOW_UNSUPPORTED_SETTINGS);
    if (typeof body.instruction !== "string" || !body.instruction.trim())
      throw new FlowRequestError(400, `Enter a prompt for ${choice.name}.`);
    if (!declaresCapability(doc, choice.grant))
      throw new FlowRequestError(400, `${doc.label} doesn't declare the ${choice.grant} capability`);
    await requireGranted(spaceRoot, doc, choice.grant);
  }
  const preparing = performance.now();
  const context = await requestContext(spaceRoot, doc, body);
  const timing = {
    started: Date.now(),
    contextPrepMs: context ? Math.round(performance.now() - preparing) : undefined,
  };
  let result: T;
  try {
    if (!body.model) throw noTextModelError();
    if (context && body.expectedDefault !== undefined) requireDefault(body.expectedDefault, defaultTextModel());
    result = context
      ? { ...(await generateLooking(context, (look) => run(body, context.files, look))), context: contextSent(context) }
      : await run(body);
  } catch (error) {
    await logText(spaceRoot, doc, body, media, timing, { error });
    throw error;
  }
  if (result.usage) result.modelMs = Date.now() - timing.started;
  await logText(spaceRoot, doc, body, media, timing, { result });
  return result;
}

export type AgentFlowCompletion = (request: {
  model: string;
  prompt: string;
  images?: readonly AgentImage[];
  signal: AbortSignal;
  authorize(): Promise<void>;
}) => Promise<string>;

// Derive labels from the Flow's numbered pins in pin order. A request's
// arbitrary keys must never become text blocks in the agent prompt.
async function agentFlowImages(
  agent: FlowAgent,
  images: GenerateRequestBody["images"],
  signal: AbortSignal,
): Promise<Record<string, AgentImage>> {
  if (images === undefined) return {};
  if (!images || typeof images !== "object" || Array.isArray(images))
    throw new FlowRequestError(400, "Expected images keyed by pin.");
  const slots = IMAGE_REFERENCE_SLOTS;
  const keys = slotNumbers(slots)
    .map(slots.portId)
    .filter((key) => Object.hasOwn(images, key));
  if (keys.length !== Object.keys(images).length)
    throw new FlowRequestError(400, `Use image pins from image_1 to image_${slots.max}.`);
  const prepared: Record<string, AgentImage> = {};
  try {
    checkAgentImageBudget(Object.values(images), agent);
    for (const key of keys) {
      signal.throwIfAborted();
      const { mediaType, data } = images[key];
      prepared[key] = await agentImage(`@${key}`, mediaType as RasterImageMediaType, data);
    }
    if (agent === "antigravity") checkAgentImageBudget(Object.values(prepared), agent);
  } catch (error) {
    if (error instanceof WorkAreaError && error.code === "invalid") throw new FlowRequestError(400, error.message);
    throw error;
  }
  return prepared;
}

export async function performFlowGenerate(
  spaceRoot: string,
  doc: FlowDocument,
  body: GenerateRequestBody,
  signal?: AbortSignal,
  completionFor?: (agent: FlowAgent) => AgentFlowCompletion | undefined,
): Promise<GenerateResponse> {
  return performTextGeneration(spaceRoot, doc, body, "text", async (request, files, look) => {
    const choice = flowAgentOf(request.model);
    if (!choice) return runGenerate(request, signal, files, look);
    const complete = completionFor?.(choice.agent);
    if (!complete || !signal || !request.model)
      throw new FlowRequestError(
        400,
        `Connect ${choice.name} in AI Models and run this Flow in the local editor, or choose a built-in model.`,
      );
    const images = await agentFlowImages(choice.agent, request.images, signal);
    signal.throwIfAborted();
    const envelope = { instruction: request.instruction, values: request.values ?? {}, images };
    return dispatchAgentText(envelope, request.model, (prompt) =>
      complete({
        model: choice.model,
        prompt,
        ...(Object.keys(images).length && { images: Object.values(images) }),
        signal,
        async authorize() {
          // Another generation may have held the agent while the user
          // revoked access or changed the Flow.
          const live = await readFlowDocument(spaceRoot, doc.kind, doc.path);
          if (live.subject.contentHash !== doc.subject.contentHash)
            throw new FlowRequestError(403, "The Flow changed. Run it again.");
          await requireGenerate(spaceRoot, live);
          await requireGranted(spaceRoot, live, choice.grant);
          if (request.expectedDefault !== undefined) requireDefault(request.expectedDefault, defaultTextModel());
        },
      }),
    );
  });
}

export async function performFlowGenerateOptions(
  spaceRoot: string,
  doc: FlowDocument,
  body: GenerateOptionsRequestBody,
  signal?: AbortSignal,
): Promise<GenerateOptionsResponse> {
  return performTextGeneration(spaceRoot, doc, body, "options", (request, files, look) =>
    runGenerateOptions(request, signal, files, look),
  );
}

// A count that isn't a whole number from 1 is refused: the node sends none
// rather than one it couldn't mean.
export async function performFlowGenerateObjects(
  spaceRoot: string,
  doc: FlowDocument,
  body: GenerateObjectsRequestBody,
  signal?: AbortSignal,
): Promise<GenerateObjectsResponse> {
  const count = body.numObjects;
  if (count !== undefined && !(Number.isInteger(count) && count >= 1)) {
    throw new FlowRequestError(400, "numObjects must be a whole number from 1");
  }
  return performTextGeneration(spaceRoot, doc, body, "objects", (request, files, look) =>
    runGenerateObjects(request, signal, files, look),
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

// The permission to generate into the folder `declared` names: the document's
// own for `type`, or one a wire into its path pin brought.
function generationInto(doc: FlowDocument, declared: string, type: GenerationUse) {
  const target = resolveDeclared(doc, declared);
  const address = formatDeclaredPath(target);
  const capability =
    doc.capabilities.find((candidate) => candidate.type === type && candidate.path === address) ??
    wiredRequest(doc, type, target);
  if (!capability) {
    const what = type === "generateImage" ? "image" : "video";
    throw new FlowRequestError(400, `${doc.label} doesn't declare ${what} generation into "${declared}"`);
  }
  return { target, capability };
}

// The folder a generation writes into, once it is granted, as a file path,
// and as the request names it.
async function resultsFolder(
  spaceRoot: string,
  doc: FlowDocument,
  declared: string,
  type: GenerationUse,
): Promise<{ folderPath: string; folder: string; rooted: string }> {
  const { target, capability } = generationInto(doc, declared, type);
  await requireGranted(spaceRoot, doc, capability.key);
  const rooted = formatRootedPath(target);
  const { filePath: folderPath } = resolveHeldPath(spaceRoot, rooted, "write");
  if (!(await isFolder(folderPath))) throw new FlowRequestError(400, `"${declared}" isn't a folder`);
  return { folderPath, folder: declared.replace(/\/+$/, ""), rooted };
}

const isFolder = async (folderPath: string): Promise<boolean> =>
  (await contentFiles.stat(folderPath).catch(() => undefined))?.isDirectory() ?? false;

/** The newest take made of a request's inputs, for a Save, which never makes
 * one: undefined with none. `named` gives the name a result has. A folder the
 * document may not generate into isn't searched, and a Save never asks. */
async function newestResult<T extends { digest: string; start: ResultStart }>(
  spaceRoot: string,
  doc: FlowDocument,
  declared: string,
  type: GenerationUse,
  named: () => Promise<T>,
): Promise<{ request: T; take: number; filePath: string; path: string } | undefined> {
  const { target, capability } = generationInto(doc, declared, type);
  if (!(await isCapabilityGranted(spaceRoot, doc.subject, capability.key))) return undefined;
  const { filePath: folderPath } = inspectHeldWrite(spaceRoot, formatRootedPath(target));
  if (!(await isFolder(folderPath))) return undefined;
  const request = await named();
  const take = await highestTake(folderPath, request.digest);
  const existing = take ? await findResult(folderPath, request.digest, take, request.start) : undefined;
  if (!existing) return undefined;
  const path = `${declared.replace(/\/+$/, "")}/${existing.found}`;
  return { request, take, filePath: contentFiles.path(folderPath, existing.found), path };
}

interface SentReferences {
  prompt: string;
  references: MediaPicture[];
  warnings: string[];
}

// A prompt naming a reference that isn't sent is the request's to fix.
function keptForRequest<T extends { pin: number }>(...args: Parameters<typeof keptReferences<T>>) {
  try {
    return keptReferences(...args);
  } catch (error) {
    if (error instanceof ReferencesRefused) throw new FlowRequestError(400, error.message);
    throw error;
  }
}

// The reference images a model gets, each made by `picture`.
async function sentImages(
  prompt: string,
  given: readonly ReferenceImagePayload[],
  support: ModelSupport,
  limit: number | undefined,
  model: string,
  picture: (image: MediaGraph) => Promise<MediaPicture>,
): Promise<SentReferences> {
  const {
    prompt: spelled,
    kept,
    warnings,
  } = keptForRequest(prompt, "image", given, limit, support.mention.image, model);
  const references: MediaPicture[] = [];
  for (const { image } of kept) references.push(await picture(image));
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
  given: Record<FrameKind, MediaGraph | undefined>,
  taken: readonly FrameKind[] | undefined,
  model: string,
): { frames: Record<FrameKind, MediaGraph | undefined>; warnings: string[] } {
  const warnings: string[] = [];
  const keep = (kind: FrameKind): MediaGraph | undefined => {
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
  doc: FlowDocument,
  videos: readonly VideoReferencePayload[],
  audio: readonly VideoReferencePayload[],
  run: string | undefined,
): Promise<Array<{ mediaType: string; data: Uint8Array }>> {
  const files: Array<{ clip: VideoReferencePayload; filePath: string; mediaType: string }> = [];
  let total = 0;
  for (const [index, clip] of [...videos, ...audio].entries()) {
    const target = resolveDeclared(doc, clip.path);
    await requireStillReadable(spaceRoot, doc, target, clip.path, run);
    const { filePath } = resolveHeldPath(spaceRoot, formatRootedPath(target), "read");
    const video = index < videos.length;
    const mediaType = video ? videoMediaTypeForPath(filePath) : audioMediaTypeForPath(filePath);
    if (!mediaType)
      throw new FlowRequestError(400, video ? notAVideo(clip.path) : `"${clip.path}" is not an audio file`);
    const size = await contentFiles.stat(filePath).then(
      (found) => found.size,
      (error: NodeJS.ErrnoException) => {
        throw error.code === "ENOENT" ? new FlowRequestError(404, noFileAt(clip.path)) : error;
      },
    );
    total += size;
    files.push({ clip, filePath, mediaType });
  }
  if (total > VIDEO_REFERENCE_BYTES_MAX) {
    const mib = (bytes: number) => `${Math.ceil(bytes / (1024 * 1024))} MiB`;
    throw new FlowRequestError(
      400,
      `The reference clips come to ${mib(total)}, over the ${mib(VIDEO_REFERENCE_BYTES_MAX)} one generation can send`,
    );
  }
  const read: Array<{ mediaType: string; data: Uint8Array }> = [];
  for (const { clip, filePath, mediaType } of files) {
    const data = await contentFiles.readBytes(filePath);
    if (digestOf(data) !== clip.digest) throw new FlowRequestError(400, changedSinceRead(clip.path));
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

// An image call with its inputs settled: what the model would be sent, and the
// name its result has. Nothing is sent yet.
async function imageRequest(
  spaceRoot: string,
  doc: FlowDocument,
  body: GenerateImageRequestBody,
  resolve: (ref: string | undefined) => ResolvedImageModel,
) {
  if (body.resolution !== undefined && !isImageResolution(body.resolution)) {
    throw new FlowRequestError(400, `Resolution "${body.resolution}" isn't a size name, such as 2k`);
  }

  let resolved: ResolvedImageModel;
  try {
    resolved = resolve(body.model);
  } catch (error) {
    throw new FlowRequestError(400, error instanceof Error ? error.message : String(error));
  }
  const model = `${resolved.providerId}/${resolved.modelId}`;
  const support = modelSupport(resolved.modelId, resolved.host);
  const {
    prompt,
    references: sent,
    warnings,
  } = await sentImages(body.prompt, body.references, support, support.references.image, model, (image) =>
    pictureOf(spaceRoot, doc, image, body.run),
  );
  const key = createHash("sha256")
    .update(
      JSON.stringify({
        model,
        prompt,
        references: sent.map(({ digest }) => digest),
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
  return { resolved, model, prompt, sent, warnings, key, digest, start };
}

/** An image already in the folder for a request's inputs, one made at
 * once, or the job recorded to make it, with whether an earlier request
 * started that job. */
export type StartedImage =
  { found: GenerateImageResponse } | { job: JobRecord; resumed: boolean; folder: string; model: string; take: number };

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
export async function startFlowGenerateImage(
  spaceRoot: string,
  doc: FlowDocument,
  body: GenerateImageRequestBody,
  signal?: AbortSignal,
  // Tests stand a mock model, and a runner over a mock store, in for the configured ones.
  resolve: (ref: string | undefined) => ResolvedImageModel = resolveImageModel,
  runner: JobRunner = jobRunner(),
): Promise<StartedImage> {
  const { folderPath, folder, rooted } = await resultsFolder(spaceRoot, doc, body.folder, "generateImage");
  const request = await imageRequest(spaceRoot, doc, body, resolve);
  const { resolved, model, prompt, sent, warnings, key, digest, start } = request;
  // Drawn only for a call that is made: one found again needs no picture.
  const references = () => Promise.all(sent.map((each) => each.sent()));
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
      settings: imageLogSettings(body, take, sent.length),
      ...facts,
    });

  // One request for these inputs at a time: two at once would both pay for
  // one take, or both pick the same next take. The next waits, then finds
  // the image. Keyed by the digest, not the name, since a new prefix on the
  // same inputs copies rather than pays.
  return withFileLock(contentFiles.path(folderPath, digest), async (): Promise<StartedImage> => {
    const live = jobs ? await liveHighestTake(runner, spaceRoot, rooted, key) : 0;
    const highest = Math.max(await highestTake(folderPath, digest), live);
    const take = pickTake(body.take, highest);
    const existing = await findResult(folderPath, digest, take, start);
    if (existing) {
      // Copied to this prefix's name when its own doesn't carry the prefix.
      const { found, carried } = existing;
      const data = await contentFiles.readBytes(contentFiles.path(folderPath, found));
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
            const pictures = await references();
            const started = await jobs.start({ prompt, references: pictures, aspectRatio, resolution, seed });
            return { ...started, warnings: [...warnings, ...started.warnings] };
          },
        ),
      );
      return { job, resumed, folder, model, take };
    }

    const pictures = await references();
    let result: Awaited<ReturnType<typeof callImageModel>>;
    const calledAt = Date.now();
    try {
      const asked = { prompt, references: pictures, aspectRatio, resolution, seed, signal };
      result = await callImageModel(resolved.model, asked);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await logged(take, { outcome: "failed", error: message, warnings, ms: Date.now() - calledAt });
      throw new FlowRequestError(502, message);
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
  const data = await contentFiles.readBytes(filePath);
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
export async function performFlowGenerateImage(
  spaceRoot: string,
  doc: FlowDocument,
  body: GenerateImageRequestBody,
  signal?: AbortSignal,
  resolve: (ref: string | undefined) => ResolvedImageModel = resolveImageModel,
  runner: JobRunner = jobRunner(),
): Promise<GenerateImageResponse> {
  const started = await startFlowGenerateImage(spaceRoot, doc, body, signal, resolve, runner);
  if ("found" in started) return started.found;
  return imageResponse(spaceRoot, started, await collectJob(runner, started, signal, "image"));
}

/** The newest image made of a request's inputs, for a Save: null with none, or
 * where the document may not generate into the folder. It copies nothing to
 * another prefix, joins no job and calls no model. */
export async function performFlowFindImage(
  spaceRoot: string,
  doc: FlowDocument,
  body: GenerateImageRequestBody,
  resolve: (ref: string | undefined) => ResolvedImageModel = resolveImageModel,
): Promise<GenerateImageResponse | null> {
  const found = await newestResult(spaceRoot, doc, body.folder, "generateImage", () =>
    imageRequest(spaceRoot, doc, body, resolve),
  );
  if (!found) return null;
  const { request, take, filePath, path } = found;
  const image = await resultImage(filePath, await contentFiles.readBytes(filePath));
  return { image, path, model: request.model, take, reused: true, warnings: [] };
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
      throw new FlowRequestError(502, error instanceof Error ? error.message : String(error));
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
      throw new FlowRequestError(
        502,
        `Stopped waiting for the ${noun}: ${reason}. It is still being made, and Pragma saves it into ${started.folder}/ when it's done.`,
      );
    }
    throw new FlowRequestError(502, error instanceof Error ? error.message : String(error));
  }
  if (outcome.file === undefined) throw new FlowRequestError(502, outcome.error);
  return outcome.file;
}

// A clip's call with its inputs settled, as an image's is: what the model
// would be sent, and the name its result has.
async function videoRequest(spaceRoot: string, doc: FlowDocument, body: GenerateVideoRequestBody, runner: JobRunner) {
  let resolved: ResolvedVideoModel;
  try {
    resolved = runner.model(body.model);
  } catch (error) {
    throw new FlowRequestError(400, error instanceof Error ? error.message : String(error));
  }
  const { startFrame, endFrame } = body;
  const clipsGiven = body.videoReferences ?? [];
  const audioGiven = body.audioReferences ?? [];
  if ((startFrame || endFrame) && (body.references?.length || clipsGiven.length || audioGiven.length)) {
    throw new FlowRequestError(400, "A video generation takes frames or references, not both");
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
  const picture = (image: MediaGraph) => pictureOf(spaceRoot, doc, image, body.run);
  const images = await sentImages(body.prompt, body.references ?? [], support, takes.references.image, model, picture);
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
  const firstFrame = frames.start && (await picture(frames.start));
  const lastFrame = frames.end && (await picture(frames.end));
  const files = await readClipReferences(spaceRoot, doc, clips.kept, audio.kept, body.run);
  const warnings = [...frameWarnings, ...images.warnings, ...clips.warnings, ...audio.warnings];
  // The take stays out: it ends the name after the digest, so every take of
  // these inputs shares one digest and the next take is found beside them.
  // A field is left out while unused, so a clip made without it keeps its
  // digest.
  const key = createHash("sha256")
    .update(
      JSON.stringify({
        model,
        prompt,
        startFrame: firstFrame?.digest ?? "",
        endFrame: lastFrame?.digest ?? "",
        ...(images.references.length ? { references: images.references.map(({ digest }) => digest) } : {}),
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
  return {
    resolved,
    model,
    prompt,
    images,
    clips,
    audio,
    files,
    frames,
    firstFrame,
    lastFrame,
    warnings,
    duration,
    shortSide,
    modelSettings,
    key,
    digest,
    start,
  };
}

/** The newest clip made of a request's inputs, for a Save, as an image is
 * found. */
export async function performFlowFindVideo(
  spaceRoot: string,
  doc: FlowDocument,
  body: GenerateVideoRequestBody,
  runner: JobRunner = jobRunner(),
): Promise<GenerateVideoResponse | null> {
  const found = await newestResult(spaceRoot, doc, body.folder, "generateVideo", () =>
    videoRequest(spaceRoot, doc, body, runner),
  );
  if (!found) return null;
  const { request, take, path } = found;
  return { path, model: request.model, take, reused: true, resumed: false, warnings: [] };
}

/** A clip already in the folder for a request's inputs, or the job recorded
 * to make it, with whether an earlier request started that job. */
export type StartedVideo =
  { found: GenerateVideoResponse } | { job: JobRecord; resumed: boolean; folder: string; model: string; take: number };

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
export async function startFlowGenerateVideo(
  spaceRoot: string,
  doc: FlowDocument,
  body: GenerateVideoRequestBody,
  // Tests stand a runner over a mock model and store in for the configured ones.
  runner: JobRunner = jobRunner(),
): Promise<StartedVideo> {
  const { folderPath, folder, rooted } = await resultsFolder(spaceRoot, doc, body.folder, "generateVideo");
  const request = await videoRequest(spaceRoot, doc, body, runner);
  const { resolved, model, prompt, images, clips, audio, files, frames, firstFrame, lastFrame, warnings } = request;
  const { duration, shortSide, modelSettings, key, digest, start } = request;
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
  return withFileLock(contentFiles.path(folderPath, digest), async (): Promise<StartedVideo> => {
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
              copyOf(contentFiles.stream(contentFiles.path(folderPath, found)), found),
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
          const pictures = await Promise.all(images.references.map((each) => each.sent()));
          const started = await startVideoJob(resolved.model, {
            prompt,
            startFrame: (await firstFrame?.sent())?.data,
            endFrame: (await lastFrame?.sent())?.data,
            references: [...pictures, ...files],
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
export async function performFlowGenerateVideo(
  spaceRoot: string,
  doc: FlowDocument,
  body: GenerateVideoRequestBody,
  signal?: AbortSignal,
  runner: JobRunner = jobRunner(),
): Promise<GenerateVideoResponse> {
  const started = await startFlowGenerateVideo(spaceRoot, doc, body, runner);
  if ("found" in started) return started.found;
  return videoResponse(started, await collectJob(runner, started, signal, "clip"));
}
