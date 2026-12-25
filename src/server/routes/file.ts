import { createHash } from "node:crypto";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { Context, Hono } from "hono";
import { z } from "zod";
import { isSkillAddress } from "../../protocol/agentsAddress.ts";
import type {
  AppletFileResponse,
  AudioFormatResponse,
  BacklinksResponse,
  CanvasFileResponse,
  ClassFileResponse,
  ClipDetails,
  ClipFactsResponse,
  ClipHeaderResponse,
  DocumentLock,
  FileDescriptionResponse,
  FileInfoResponse,
  FileSha256Response,
  FlowFileResponse,
  FlowTileResponse,
  PassageResults,
  PictureDetails,
  PixelFormatResponse,
  PutFileRequestBody,
  PutFileResponse,
  RelatedPassagesRequest,
  SystemPathResponse,
  TableFileResponse,
  TextFileResponse,
  TextToolkitInfo,
  ThumbnailUsageResponse,
} from "../../protocol/api.ts";
import { FILE_VERSION_HEADER } from "../../protocol/api.ts";
import { contentHashFor, parseAppletFile } from "../../protocol/appletFile.ts";
import { canvasPaths, parseCanvasFile } from "../../protocol/canvasFile.ts";
import { parseClassFile } from "../../protocol/classFile.ts";
import { flowActions } from "../../protocol/flowActions.ts";
import { capabilityDigest, emptyFlowFile, parseFlowFile } from "../../protocol/flowFile.ts";
import { computeFlowCapabilities } from "../../protocol/flowNodes.ts";
import { metadataTypes } from "../../protocol/metadata.ts";
import { propertyFields, typedFields } from "../../protocol/propertyTypes.ts";
import { dirnameOf, formatRootedPath, hasPathScheme, isLibraryRoot, isWithin } from "../../protocol/rootedPath.ts";
import { parseTableFile } from "../../protocol/tableFile.ts";
import {
  audioMediaTypeForPath,
  documentTypeFor,
  emptyClass,
  emptyTable,
  isAppletFile,
  isCanvasFile,
  isClassFile,
  isFlowFile,
  isMarkdownFile,
  isNewerFormatVersion,
  isTableFile,
  mediaTypeForPath,
  rasterImageMediaTypeForPath,
  rawFileTypeForPath,
  thumbnailKindForPath,
  vectorImageMediaTypeForPath,
  videoMediaTypeForPath,
} from "../../protocol/types.ts";
import { decodeWaveform, MAX_WAVEFORM_BYTES } from "../../protocol/waveform.ts";
import { readAppletImports } from "../appletImports.ts";
import { readAudioHeader, UnreadableAudioFormat } from "../audioFormat.ts";
import { CanvasReleaseWarning, saveCanvas } from "../canvasAssets.ts";
import { companionDir } from "../canvasCompanion.ts";
import { layerFiles } from "../canvasPicture.ts";
import { contentFiles } from "../contentFiles.ts";
import { entryDescription } from "../descriptions.ts";
import { readDigitalSourceType } from "../digitalSourceType.ts";
import { documentIndex, type IndexRoot } from "../documentIndex.ts";
import { pathOnDisk } from "../entryOnDisk.ts";
import { readFlowTile } from "../flowTile.ts";
import { grantedCapabilities, grantPath, unattendedStanding } from "../grants.ts";
import { withHeaderReader } from "../headerReader.ts";
import { noteKnown, savedBy } from "../history.ts";
import { imageMoves, readPixelFormat, UnreadableImageHeader } from "../imageHeader.ts";
import { imageProcessor } from "../imageProcessor.ts";
import { readFlowAppModes, readTableLayouts } from "../layout.ts";
import { presetPaths } from "../presets.ts";
import { placeTypes } from "../propertyTypes.ts";
import { parseByteRange } from "../rangeRequest.ts";
import { readFlowFile } from "../readFlowFile.ts";
import { resolveToolkits } from "../resolveToolkits.ts";
import { formatWithinRoot, isSpaceTarget, resolveRootedPath, resolveWithinSpace } from "../rootedFiles.ts";
import { saveDocument } from "../saveDocument.ts";
import { selfContainedCanvas } from "../selfContainedCanvas.ts";
import { skillEntryPath } from "../skills.ts";
import { classesHolding, classLinkedFiles } from "../spaceClasses.ts";
import { readRevision, revisionOf, withFileLock } from "../spaceFiles.ts";
import { rankSpacePassages } from "../spaceSearch.ts";
import {
  checkThumbnail,
  fileVersion,
  InvalidThumbnail,
  isFileVersion,
  MAX_THUMBNAIL_BYTES,
  parseDecoded,
  parseFacts,
  type ThumbnailFacts,
  thumbnailMediaType,
} from "../thumbnailStore.ts";
import { type ClipHeader, readClipHeader, UnreadableVideoFormat } from "../videoFormat.ts";
import type { WaveformFacts } from "../waveformStore.ts";
import { withoutContentView } from "../workArea/contentView.ts";
import { editorSelection, writeKeptEntries } from "../workArea/editorSandbox.ts";
import { WorkAreaError } from "../workArea/spaceFS.ts";
import type { RouteContext } from "./shared.ts";

const spacePath = z.string().refine((value) => !hasPathScheme(value) && !value.includes("\0"));
const relatedRequest: z.ZodType<RelatedPassagesRequest> = z.strictObject({
  path: spacePath.refine(isMarkdownFile),
  folder: spacePath,
  query: z.string(),
});

const NO_CLIP_DETAILS: ClipDetails = {
  codec: null,
  frameRate: null,
  variableFrameRate: false,
  bitDepth: null,
  hdr: null,
  alpha: false,
  audio: null,
  startTimecode: null,
};

function clipDetails(header: ClipHeader): ClipDetails {
  const { codec, frameRate, variableFrameRate, bitDepth, hdr, alpha, audio, startTimecode } = header;
  return { codec, frameRate, variableFrameRate, bitDepth, hdr, alpha, audio, startTimecode };
}

const NO_PICTURE_DETAILS: PictureDetails = { sourceType: null, pixels: null };

// What the host reads of a media file's header for its folder entry. A
// header that doesn't read leaves the details unknown; it never refuses the
// thumbnail they are kept with.
async function headerDetails(filePath: string): Promise<{ clip: ClipDetails } | { picture: PictureDetails }> {
  const videoType = videoMediaTypeForPath(filePath);
  if (videoType) {
    const header = await withHeaderReader(filePath, (read, size) => readClipHeader(videoType, read, size)).catch(
      () => undefined,
    );
    return { clip: header ? clipDetails(header) : NO_CLIP_DETAILS };
  }
  if (!rasterImageMediaTypeForPath(filePath)) return { picture: NO_PICTURE_DETAILS };
  const picture = await withHeaderReader(filePath, async (read, size) => ({
    sourceType: await readDigitalSourceType(read, size).catch(() => null),
    pixels: await readPixelFormat(read).catch(() => null),
  })).catch(() => NO_PICTURE_DETAILS);
  return { picture };
}

// A Table, Class or Flow is re-serialized whole on save, so one this build
// couldn't fully read goes out locked, never as a document to save over.
// `undefined` is a parse that failed on non-blank text.
// Each Flow the files linking it give a document, read for its name and
// buttons: the Classes holding it as a row, after a Table's own links.
async function toolkitsOf(
  spaceRoot: string,
  linking: readonly { classPath: string; links: readonly string[] }[],
): Promise<TextToolkitInfo[]> {
  return Promise.all(
    resolveToolkits(spaceRoot, linking).map(async ({ classPath, path: flowPath }): Promise<TextToolkitInfo> => {
      const { name, graph } = await readFlowFile(contentFiles.path(spaceRoot, flowPath));
      return { classPath, path: flowPath, name: name ?? "", actions: flowActions(graph) };
    }),
  );
}

export function lockFor(parsed: { version: string } | undefined): DocumentLock | undefined {
  if (!parsed) return "unreadable";
  return isNewerFormatVersion(parsed.version) ? "newer-format" : undefined;
}

// A vector image opened as a page also loads nothing from elsewhere: a file
// it names would tell that file's owner it was opened, and from where. It
// keeps what a self-contained one draws with, inline styles and data: URL
// images and fonts. No other kind can request anything by itself.
const VECTOR_IMAGE_PAGE_POLICY =
  "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:";

/** Answers a GET or HEAD for the bytes of the media file at `filePath`, in
 * the range asked for: the raw-file route's answer, and the trash's. */
export async function serveRawFile(c: Context, filePath: string): Promise<Response> {
  const mediaType = rawFileTypeForPath(filePath);
  if (!mediaType) return c.text("Not a recognized image, video, PDF, LUT or font file", 404);

  const { size } = await contentFiles.stat(filePath);
  const range = parseByteRange(c.req.header("range"), size);
  // Only a range that parsed and cannot be satisfied is refused; one
  // this server does not understand already came back as "send it all".
  if (range === null) {
    return c.body(null, 416, { "content-range": `bytes */${size}`, "accept-ranges": "bytes" });
  }

  const start = range?.start ?? 0;
  const end = range?.end ?? size - 1;
  const headers: Record<string, string> = {
    "content-type": mediaType,
    // Set explicitly rather than relying on an automatic Content-Length:
    // on HEAD the body is dropped before sending, which otherwise
    // silently breaks a media pane's Size lookup (a HEAD request
    // against this same route).
    "content-length": String(size === 0 ? 0 : end - start + 1),
    // Advertised on every answer, not only a partial one: it is how a
    // player learns it may seek at all, before it has asked for a byte.
    "accept-ranges": "bytes",
    // A space SVG opened as a page (a link to this URL, "open image in
    // new tab") would otherwise run its scripts on the app's own origin,
    // with the whole API in reach. An <img> or <video> ignores the
    // header, so embeds and the media panes are unaffected.
    "content-security-policy": vectorImageMediaTypeForPath(filePath) ? VECTOR_IMAGE_PAGE_POLICY : "sandbox",
  };
  if (range) headers["content-range"] = `bytes ${start}-${end}/${size}`;

  const status = range ? 206 : 200;
  if (c.req.method === "HEAD" || size === 0) return c.body(null, status, headers);
  // Streamed, never read whole, images included: a library take runs to
  // gigabytes, and buffering one per request lets a handful of seeks
  // take the server down.
  return c.body(Readable.toWeb(contentFiles.stream(filePath, { start, end })) as ReadableStream, status, headers);
}

/** A raster still's color mode, bit depth and source, read from its header:
 * the pixel-format route's answer, and the trash's. */
export async function answerPixelFormat(c: Context, filePath: string): Promise<Response> {
  if (!rasterImageMediaTypeForPath(filePath)) return c.text("Not a raster image", 400);
  try {
    const format = await withHeaderReader(filePath, async (read, size) => ({
      ...(await readPixelFormat(read)),
      sourceType: await readDigitalSourceType(read, size),
    }));
    return c.json<PixelFormatResponse>(format);
  } catch (error) {
    if (error instanceof UnreadableImageHeader) return c.text(error.message, 422);
    throw error;
  }
}

/** A clip's header: the video-format route's answer, and the trash's. */
export async function answerVideoFormat(c: Context, filePath: string): Promise<Response> {
  const mediaType = videoMediaTypeForPath(filePath);
  if (!mediaType) return c.text("Not a video", 400);
  try {
    return c.json<ClipHeaderResponse>(
      await withHeaderReader(filePath, (read, size) => readClipHeader(mediaType, read, size)),
    );
  } catch (error) {
    if (error instanceof UnreadableVideoFormat) return c.text(error.message, 422);
    throw error;
  }
}

// What a header gives none of, for a file whose header won't read: its
// waveform is still kept, and it plays if the browser decodes it.
const NO_AUDIO_FORMAT: AudioFormatResponse = {
  codec: null,
  duration: null,
  sampleRate: null,
  bitDepth: null,
  channels: null,
  bitrate: null,
};

/** An audio file's header facts, or none of them where it won't read. */
export async function audioFormatOf(filePath: string): Promise<AudioFormatResponse> {
  const mediaType = audioMediaTypeForPath(filePath);
  if (!mediaType) return NO_AUDIO_FORMAT;
  return withHeaderReader(filePath, (read, size) => readAudioHeader(mediaType, read, size)).catch(
    () => NO_AUDIO_FORMAT,
  );
}

export function mountFileRoutes(
  app: Hono,
  { spaceRoot, thumbnails, waveforms, canvasPictures, canvasCopies, editorSandbox }: RouteContext,
): void {
  // Binary counterpart to /api/file, read-only, and never decoded as utf8 —
  // a text decode corrupts an image's, a video's or a PDF's bytes. The media
  // panes and reading view's inline embeds point their src here, and a LUT's
  // readers fetch it here.
  //
  // `path` may name the space (bare) or a library (`lib:<id>/…`); the
  // resolver, not this route, decides read access.
  app.all("/api/file/raw", async (c) => {
    const relativePath = c.req.query("path");
    if (!relativePath) return c.text("Missing path query parameter", 400);

    const { filePath } = resolveRootedPath(spaceRoot, relativePath, "read");
    return serveRawFile(c, filePath);
  });

  // An image as a still, as a canvas draws its layer: the file's bytes as
  // they are, an SVG's under the raw route's policy, or for a raster image
  // that moves its first frame, as a PNG. One the image processor can't
  // convert goes as it is.
  app.get("/api/file/still", async (c) => {
    const relativePath = c.req.query("path");
    if (!relativePath) return c.text("Missing path query parameter", 400);

    const { filePath } = resolveRootedPath(spaceRoot, relativePath, "read");
    if (vectorImageMediaTypeForPath(filePath)) return serveRawFile(c, filePath);
    const mediaType = rasterImageMediaTypeForPath(filePath);
    if (!mediaType) return c.text("Not an image", 400);
    const moves = await withHeaderReader(filePath, imageMoves).catch(() => false);
    if (!moves) return serveRawFile(c, filePath);
    const etag = `"${fileVersion(await contentFiles.stat(filePath))}"`;
    const headers = { etag, "cache-control": "no-cache", "content-security-policy": "sandbox" };
    if (c.req.header("if-none-match") === etag) return c.body(null, 304, headers);
    try {
      const still = await imageProcessor().convert(
        { mediaType, data: await contentFiles.readBytes(filePath) },
        "image/png",
      );
      return c.body(Buffer.from(still.data), 200, { ...headers, "content-type": still.mediaType });
    } catch {
      return serveRawFile(c, filePath);
    }
  });

  // Any file's bytes, for a drag that drops the file outside the window, a
  // canvas's with its images inlined. Sent as opaque bytes, never under the
  // file's own type: a document served as text/html from this origin would
  // run as a page with the API in reach.
  app.get("/api/file/download", async (c) => {
    const relativePath = c.req.query("path");
    if (!relativePath) return c.text("Missing path query parameter", 400);

    const resolved = resolveRootedPath(spaceRoot, relativePath, "read");
    const { filePath } = resolved;
    const stats = await contentFiles.stat(filePath);
    if (!stats.isFile()) return c.text("A folder has no bytes to download", 400);
    const headers = {
      "content-type": "application/octet-stream",
      "x-content-type-options": "nosniff",
      "content-security-policy": "sandbox",
    };
    // A file named as a canvas that doesn't read as one leaves as stored.
    const whole = isCanvasFile(filePath)
      ? await selfContainedCanvas(spaceRoot, formatWithinRoot(resolved, filePath), filePath)
      : undefined;
    if (whole !== undefined) {
      const body = Buffer.from(whole, "utf8");
      return c.body(body, 200, { ...headers, "content-length": String(body.byteLength) });
    }
    return c.body(Readable.toWeb(contentFiles.stream(filePath)) as ReadableStream, 200, {
      ...headers,
      "content-length": String(stats.size),
    });
  });

  // Only visible tiles need geometry. Never give the gallery a Flow's
  // settings, prompts or results, or let a concurrent save change the
  // preview the client caches for this listing.
  app.all("/api/file/flow-tile", async (c) => {
    if (c.req.method !== "GET") return c.body(null, 405);
    const target = c.req.query("path");
    if (!target) return c.text("Missing path query parameter", 400);
    const version = c.req.query("version");
    if (!version || !isFileVersion(version)) return c.text("Missing or malformed version query parameter", 400);
    const { filePath } = resolveRootedPath(spaceRoot, target, "read");
    if (!isFlowFile(filePath)) return c.text("Not a Flow", 400);
    const stats = await contentFiles.stat(filePath);
    if (!stats.isFile()) return c.text("Not a file", 400);
    const changed = () => c.text("The file has changed since it was listed", 409);
    if (version !== fileVersion(stats)) return changed();
    const graph = await readFlowTile(filePath, stats.size);
    if (version !== fileVersion(await contentFiles.stat(filePath))) return changed();
    return c.json<FlowTileResponse>({ graph }, 200, { "cache-control": "no-store" });
  });

  // A media file's thumbnail, from the host's cache. GET answers the one made
  // from the file as it is now, or a 404 naming the file's version; PUT
  // stores one a client rendered from the version it names, with what it
  // decoded (width, height, a video's duration) and what the host reads of
  // the file's header. A stale one is refused, never filed under a newer one.
  //
  // The file is resolved for reading even on PUT: the thumbnail lands in
  // host state, never in the root, so a read-only library gets one too.
  app.all("/api/file/thumbnail", async (c) => {
    const method = c.req.method;
    if (method !== "GET" && method !== "PUT") return c.body(null, 405);

    try {
      const target = c.req.query("path");
      if (!target) return c.text("Missing path query parameter", 400);
      const resolved = resolveRootedPath(spaceRoot, target, "read");
      if (!thumbnailKindForPath(resolved.filePath))
        return c.text("Only a raster image or a video has a thumbnail", 400);
      const stats = await contentFiles.stat(resolved.filePath);
      if (!stats.isFile()) return c.text("Not a file", 400);
      const key = { root: resolved.rootDir, file: resolved.filePath, version: fileVersion(stats) };

      if (method === "GET") {
        const bytes = await thumbnails.read(key);
        const mediaType = bytes && thumbnailMediaType(bytes);
        // Never cached: the same URL answers once the client has made one.
        if (!bytes || !mediaType)
          return c.body(null, 404, { "cache-control": "no-store", [FILE_VERSION_HEADER]: key.version });
        const etag = `"${key.version}"`;
        const headers = { etag, "cache-control": "no-cache", "content-security-policy": "sandbox" };
        if (c.req.header("if-none-match") === etag) return c.body(null, 304, headers);
        return c.body(Buffer.from(bytes), 200, { ...headers, "content-type": mediaType });
      }

      const version = c.req.query("version");
      if (!version || !isFileVersion(version)) return c.text("Missing or malformed version query parameter", 400);
      if (version !== key.version) return c.text("The file has changed since this thumbnail was made", 409);
      const duration = c.req.query("duration");
      const decoded = parseDecoded({
        width: Number(c.req.query("width")),
        height: Number(c.req.query("height")),
        duration: duration === undefined ? undefined : Number(duration),
      });
      if (!decoded) return c.text("Missing or malformed width, height or duration query parameter", 400);
      const declared = Number(c.req.header("content-length"));
      if (declared > MAX_THUMBNAIL_BYTES) return c.text("Thumbnail too large", 413);
      const bytes = new Uint8Array(await c.req.arrayBuffer());
      await checkThumbnail(bytes, decoded);
      await thumbnails.write(key, bytes, { ...decoded, ...(await headerDetails(resolved.filePath)) });
      return c.body(null, 204);
    } catch (error) {
      if (error instanceof InvalidThumbnail) return c.text(error.message, 422);
      throw error;
    }
  });

  // The Info tab's SHA-256 row, for any file. Hashed here rather than in the
  // browser, where it would mean downloading a whole take to learn 32 bytes.
  // Streamed, so a gigabyte file costs time, never memory — and a route of
  // its own, so /api/file/info stays stat-only and never waits on a hash.
  app.get("/api/file/sha256", async (c) => {
    try {
      const relativePath = c.req.query("path");
      if (!relativePath) return c.text("Missing path query parameter", 400);

      const { filePath } = resolveRootedPath(spaceRoot, relativePath, "read");
      const hash = createHash("sha256");
      await pipeline(contentFiles.stream(filePath), hash, { signal: c.req.raw.signal });
      return c.json<FileSha256Response>({ sha256: hash.digest("hex") });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EISDIR") return c.text("A folder has no bytes to hash", 400);
      throw error;
    }
  });

  // The image pane's color mode and bit depth, read from the header through
  // an open handle, never the whole file — see imageHeader.ts. A route of its
  // own, like the hash, so /api/file/info stays stat-only.
  app.get("/api/file/pixel-format", async (c) => {
    const relativePath = c.req.query("path");
    if (!relativePath) return c.text("Missing path query parameter", 400);
    return answerPixelFormat(c, resolveRootedPath(spaceRoot, relativePath, "read").filePath);
  });

  // Facts in place of a thumbnail, for a clip the browser couldn't decode:
  // its size, length and details read from its header, kept for its version
  // and listed with its folder entry as a thumbnail's facts are.
  app.all("/api/file/thumbnail-facts", async (c) => {
    if (c.req.method !== "POST") return c.body(null, 405);
    try {
      const target = c.req.query("path");
      if (!target) return c.text("Missing path query parameter", 400);
      const resolved = resolveRootedPath(spaceRoot, target, "read");
      const mediaType = videoMediaTypeForPath(resolved.filePath);
      if (!mediaType) return c.text("Only a video has facts without a thumbnail", 400);
      const version = c.req.query("version");
      if (!version || !isFileVersion(version)) return c.text("Missing or malformed version query parameter", 400);
      const stats = await contentFiles.stat(resolved.filePath);
      if (!stats.isFile()) return c.text("Not a file", 400);
      const key = { root: resolved.rootDir, file: resolved.filePath, version: fileVersion(stats) };
      if (version !== key.version) return c.text("The file has changed since it was listed", 409);

      const header = await withHeaderReader(resolved.filePath, (read, size) => readClipHeader(mediaType, read, size));
      const facts: ThumbnailFacts = {
        width: header.width ?? 0,
        height: header.height ?? 0,
        ...(header.duration === null ? {} : { duration: header.duration }),
        thumbnail: false,
        clip: clipDetails(header),
      };
      if (!parseFacts(facts)) return c.text("The clip's header gives no picture size", 422);
      await thumbnails.write(key, null, facts);
      const { width, height, duration, clip } = facts;
      return c.json<ClipFactsResponse>({
        width,
        height,
        ...(duration === undefined ? {} : { duration }),
        clip: clip ?? NO_CLIP_DETAILS,
      });
    } catch (error) {
      if (error instanceof UnreadableVideoFormat) return c.text(error.message, 422);
      throw error;
    }
  });

  // An audio file's waveform, from the host's cache, as a thumbnail is: GET
  // answers the one made from the file as it is now, PUT stores one a client
  // made from the version it names, or word that none can be made, with what
  // the host reads of the file's header. A stale one is refused.
  app.all("/api/file/waveform", async (c) => {
    const method = c.req.method;
    if (method !== "GET" && method !== "PUT") return c.body(null, 405);
    const target = c.req.query("path");
    if (!target) return c.text("Missing path query parameter", 400);
    const resolved = resolveRootedPath(spaceRoot, target, "read");
    if (!audioMediaTypeForPath(resolved.filePath)) return c.text("Only an audio file has a waveform", 400);
    const stats = await contentFiles.stat(resolved.filePath);
    if (!stats.isFile()) return c.text("Not a file", 400);
    const key = { root: resolved.rootDir, file: resolved.filePath, version: fileVersion(stats) };

    if (method === "GET") {
      const facts = await waveforms.facts(key);
      const versioned = { "cache-control": "no-store", [FILE_VERSION_HEADER]: key.version };
      if (facts?.waveform === false) return c.body(null, 204, versioned);
      const bytes = facts && (await waveforms.read(key));
      if (!bytes) return c.body(null, 404, versioned);
      const etag = `"${key.version}"`;
      const headers = { etag, "cache-control": "no-cache", "content-security-policy": "sandbox" };
      if (c.req.header("if-none-match") === etag) return c.body(null, 304, headers);
      return c.body(Buffer.from(bytes), 200, { ...headers, "content-type": "application/octet-stream" });
    }

    const version = c.req.query("version");
    if (!version || !isFileVersion(version)) return c.text("Missing or malformed version query parameter", 400);
    if (version !== key.version) return c.text("The file has changed since this waveform was made", 409);
    const none = c.req.query("none") === "1";
    if (Number(c.req.header("content-length")) > MAX_WAVEFORM_BYTES) return c.text("Waveform too large", 413);
    const bytes = none ? null : new Uint8Array(await c.req.arrayBuffer());
    if (bytes && !decodeWaveform(bytes)) return c.text("Not a usable waveform", 422);
    const facts: WaveformFacts = {
      audio: await audioFormatOf(resolved.filePath),
      ...(none ? { waveform: false } : {}),
    };
    await waveforms.write(key, bytes, facts);
    return c.body(null, 204);
  });

  // An audio file's header facts, for its tab's Info and the decode its
  // waveform needs: the rate to decode at, and the length the cap reads.
  app.get("/api/file/audio-format", async (c) => {
    const relativePath = c.req.query("path");
    if (!relativePath) return c.text("Missing path query parameter", 400);
    const { filePath } = resolveRootedPath(spaceRoot, relativePath, "read");
    const mediaType = audioMediaTypeForPath(filePath);
    if (!mediaType) return c.text("Not an audio file", 400);
    try {
      return c.json<AudioFormatResponse>(
        await withHeaderReader(filePath, (read, size) => readAudioHeader(mediaType, read, size)),
      );
    } catch (error) {
      if (error instanceof UnreadableAudioFormat) return c.text(error.message, 422);
      throw error;
    }
  });

  // What the install's thumbnails, waveforms and canvas pictures take, for
  // Settings, and clearing them all: one cache to the user, several stores to
  // the host.
  const cached = [thumbnails, waveforms, canvasPictures, ...Object.values(canvasCopies)];
  app.get("/api/thumbnails", async (c) => {
    const usages = await Promise.all(cached.map((store) => store.usage()));
    return c.json<ThumbnailUsageResponse>({
      bytes: usages.reduce((sum, usage) => sum + usage.bytes, 0),
      count: usages.reduce((sum, usage) => sum + usage.count, 0),
    });
  });
  app.all("/api/thumbnails/clear", async (c) => {
    if (c.req.method !== "POST") return c.body(null, 405);
    await Promise.all(cached.map((store) => store.clear()));
    return c.body(null, 204);
  });

  // A clip's details for the video pane's Info, the same way — see videoFormat.ts.
  app.get("/api/file/video-format", async (c) => {
    const relativePath = c.req.query("path");
    if (!relativePath) return c.text("Missing path query parameter", 400);
    return answerVideoFormat(c, resolveRootedPath(spaceRoot, relativePath, "read").filePath);
  });

  // A Links row's description, by the rule a gallery card's is read by. A
  // route of its own, like the hash, so /api/file/info stays stat-only, and so
  // a row never downloads a whole document, or an Applet's imports, for a line.
  app.get("/api/file/description", async (c) => {
    const relativePath = c.req.query("path");
    if (!relativePath) return c.text("Missing path query parameter", 400);

    const { filePath } = resolveRootedPath(spaceRoot, relativePath, "read");
    const type = (await contentFiles.stat(filePath)).isDirectory() ? "directory" : "file";
    const description = entryDescription(path.dirname(filePath), path.basename(filePath), type);
    return c.json<FileDescriptionResponse>(description ? { description } : {});
  });

  // The Links tab's Backlinks. A library document can be named from the space
  // as `lib:<id>/…` as well as from inside its library, so both are read.
  app.get("/api/file/backlinks", async (c) => {
    const relativePath = c.req.query("path");
    if (!relativePath) return c.text("Missing path query parameter", 400);

    const resolved = resolveRootedPath(spaceRoot, relativePath, "read");
    const space: IndexRoot = { dir: spaceRoot, root: "space" };
    const roots = isSpaceTarget(resolved) ? [space] : [{ dir: resolved.rootDir, root: resolved.rooted.root }, space];
    const backlinks = await documentIndex().backlinks(formatRootedPath(resolved.rooted), roots, presetPaths(spaceRoot));
    return c.json<BacklinksResponse>({ backlinks });
  });

  app.all("/api/file/related", async (c) => {
    if (c.req.method !== "POST") return c.body(null, 405);
    const request = relatedRequest.safeParse(await c.req.json().catch(() => undefined));
    if (!request.success) return c.text("Expected a note path, folder and text to compare", 400);
    const { path: source, folder, query } = request.data;
    const note = resolveRootedPath(spaceRoot, source, "read");
    const dir = resolveRootedPath(spaceRoot, folder, "read");
    // Match the walk's spelling, including on a case-insensitive volume,
    // or the open note can turn up as its own strongest match.
    const root = pathOnDisk(spaceRoot);
    const relative = (file: string) => path.relative(root, pathOnDisk(file)).split(path.sep).join("/");
    const within = relative(dir.filePath);
    const withheld = relative(note.filePath);
    if (!isWithin(within, dirnameOf(withheld)) || !(await contentFiles.stat(dir.filePath)).isDirectory()) {
      return c.text("Expected a folder containing the note", 400);
    }
    const results = await rankSpacePassages(spaceRoot, query, {
      folder: within,
      withheld,
      signal: c.req.raw.signal,
      line: 200,
      async read(root, address) {
        const text = await contentFiles.readText(resolveWithinSpace(root, address));
        return text.includes("\0") ? undefined : text;
      },
    });
    return c.json<PassageResults>(results);
  });

  // The right sidebar's Info tab: facts every entry has, for any kind. Stat
  // only — never a read — so it costs the same for a gigabyte take as for a
  // note. An empty path is the space's own folder, whose gallery asks too.
  app.get("/api/file/info", async (c) => {
    const relativePath = c.req.query("path");
    if (relativePath === undefined) return c.text("Missing path query parameter", 400);

    const { filePath } = resolveRootedPath(spaceRoot, relativePath, "read");
    const info = await contentFiles.stat(filePath);
    return c.json<FileInfoResponse>({
      kind: info.isDirectory() ? "directory" : "file",
      name: path.basename(filePath),
      size: info.size,
      modified: info.mtime.toISOString(),
      systemFolder: path.dirname(filePath),
    });
  });

  // Resolved, never read: a chip can name a file that is missing, and its
  // path still has a place on disk.
  app.get("/api/file/system-path", (c) => {
    const relativePath = c.req.query("path");
    if (!relativePath) return c.text("Missing path query parameter", 400);
    const filePath = isSkillAddress(relativePath)
      ? skillEntryPath(spaceRoot, relativePath)
      : resolveRootedPath(spaceRoot, relativePath, "read").filePath;
    return c.json<SystemPathResponse>({ systemPath: filePath });
  });

  app.all("/api/file", async (c) => {
    const relativePath = c.req.query("path");
    if (!relativePath) return c.text("Missing path query parameter", 400);

    // Reads may name a library (`lib:<id>/…`); writes are resolved for
    // write access, so a read-only root refuses here with a 403 rather
    // than anywhere downstream having to know libraries exist.
    const write = c.req.method === "PUT";
    const resolved = resolveRootedPath(spaceRoot, relativePath, write ? "write" : "read");
    const { filePath, rooted } = resolved;
    const inSpace = !isLibraryRoot(rooted.root);

    if (c.req.method === "GET") {
      const pending = inSpace ? editorSelection(c)?.revision(rooted.path) : undefined;
      if (pending === null) return c.text("Not found", 404);
      if (pending && isFlowFile(filePath)) return c.text("Review this file before opening it for execution", 409);
      // Media never comes back through this route. An image or a PDF
      // decoded as utf8 is mangled, and a video decoded as utf8 is a
      // gigabyte-scale string built to be thrown away — each has a pane
      // that reads /api/file/raw instead. Checked before anything below
      // reads the file.
      if (mediaTypeForPath(filePath)) {
        return c.text("This is an image, video or PDF file. Its contents can't be read as text.", 400);
      }

      // Derive the revision and the editor's text from the same bytes. A
      // second read can pair stale text with a newer revision and let an
      // editor overwrite the intervening change. Missing files hash as empty.
      const bytes = await contentFiles.readBytes(filePath).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return undefined;
        throw error;
      });
      if (bytes === undefined && c.req.query("kept") !== undefined) {
        return c.text("it isn't in the space, or it's waiting for your review", 404);
      }
      const revision = pending ?? revisionOf(bytes ?? "");
      const text = bytes?.toString("utf8") ?? "";
      // The text this window now holds, kept if something outside Pragma
      // writes over it before the window next saves.
      if (inSpace && pending === undefined && bytes !== undefined) noteKnown(spaceRoot, filePath, text);

      // Tables: docs/protocol.md's Tables section. No dedicated write
      // route — the client re-serializes the whole table to HTML and saves
      // it through the PUT branch below like any other file.
      // The types the file's context gives its properties, and that context.
      const rootedHere = formatRootedPath(rooted);
      const place = () => placeTypes(spaceRoot, rootedHere);
      const placed = () => {
        const { types, typedIn, context } = place();
        return { propertyTypes: metadataTypes(types), typedIn, context };
      };

      // A document the space doesn't hold yet, new or waiting for review, is
      // no Class's row.
      const classesOf = () =>
        withoutContentView(async () =>
          inSpace && contentFiles.exists(filePath) ? classesHolding(spaceRoot, { path: rooted.path, filePath }) : [],
        );

      if (isTableFile(filePath)) {
        const parsed = parseTableFile(text);
        const table = parsed ?? emptyTable();
        const localLayout = (await readTableLayouts(spaceRoot))[formatWithinRoot(resolved, filePath)];
        const links = table.links ?? [];
        const classes = await classesOf();
        const toolkits =
          inSpace && !pending
            ? await withoutContentView(() => toolkitsOf(spaceRoot, [{ classPath: rooted.path, links }, ...classes]))
            : [];
        return c.json<TableFileResponse>({
          kind: "table",
          path: relativePath,
          revision,
          version: table.version,
          name: table.name,
          metadata: table.metadata,
          ...placed(),
          columns: table.columns,
          rows: table.rows,
          layout: table.layout,
          ...(localLayout ? { localLayout } : {}),
          ...(table.rowHeight === undefined ? {} : { rowHeight: table.rowHeight }),
          ...(table.card ? { card: table.card } : {}),
          ...(table.smallCard ? { smallCard: table.smallCard } : {}),
          ...(links.length > 0 ? { links } : {}),
          toolkits,
          locked: lockFor(parsed),
          ...(bytes === undefined ? { missing: true as const } : {}),
        });
      }

      // Classes: the definition only. Its rows are its notes', read by
      // /api/space/class as they change.
      if (isClassFile(filePath)) {
        const parsed = parseClassFile(text) ?? undefined;
        const file = parsed ?? emptyClass();
        return c.json<ClassFileResponse>({
          kind: "class",
          path: relativePath,
          revision,
          ...file,
          fields: typedFields(file.fields, place().types),
          ...placed(),
          locked: lockFor(parsed),
        });
      }

      // Applets: self-contained HTML carrying real logic, sandboxed
      // client-side (docs/protocol.md's Applets section). `html` is the full
      // raw file, script tags included, for a sandboxed iframe's srcdoc.
      if (isAppletFile(filePath)) {
        const { manifest, html } = parseAppletFile(text);
        // From the resolved path, not the request's spelling: an Applet
        // opened as `space:a/x.applet.html` imports from `a`.
        // A kept applet must never execute a staged import under a kept grant.
        const { imports, error: refusal } = pending
          ? { imports: [], error: "Keep or discard the assistant’s changes before running this Applet." }
          : await withoutContentView(() =>
              readAppletImports(spaceRoot, dirnameOf(inSpace ? rooted.path : relativePath), manifest),
            );
        return c.json<AppletFileResponse>({
          kind: "applet",
          path: relativePath,
          revision,
          manifest,
          html,
          contentHash: contentHashFor(
            html,
            imports.map((entry) => entry.source),
          ),
          imports,
          ...(refusal ? { refusal } : {}),
        });
      }

      // Flows: docs/protocol.md's Flows section. Unlike an applet's
      // manifest, `capabilities` is never stored: a Flow graph is
      // statically walkable, so it's derived from the graph on every read
      // and can't drift from what the graph actually does.
      if (isFlowFile(filePath)) {
        const parsed = parseFlowFile(text);
        const { version, name, metadata, graph } = parsed ?? emptyFlowFile(text);
        const capabilities = computeFlowCapabilities(graph, relativePath);
        const flowSubject = { path: grantPath(spaceRoot, filePath), contentHash: capabilityDigest(graph) };
        const unattended = await unattendedStanding(spaceRoot, flowSubject);
        const localAppMode = (await readFlowAppModes(spaceRoot))[formatWithinRoot(resolved, filePath)];
        return c.json<FlowFileResponse>({
          kind: "flow",
          path: relativePath,
          revision,
          version,
          name,
          metadata,
          ...placed(),
          graph,
          ...(localAppMode === undefined ? {} : { localAppMode }),
          capabilities,
          grantedCapabilities: await grantedCapabilities(spaceRoot, flowSubject),
          runsUnattended: unattended.allowed,
          unattendedUntil: unattended.until,
          locked: lockFor(parsed),
        });
      }

      if (bytes === undefined) return c.text("Not found", 404);

      // Canvases: the text, which the editor reads and patches itself, its
      // metadata's types, and where its layers' images, fonts and LUT files
      // are now.
      if (isCanvasFile(filePath)) {
        const canvas = parseCanvasFile(text);
        const { images, fonts, luts } = await layerFiles(spaceRoot, resolved, canvas ? canvasPaths(canvas) : [], text);
        return c.json<CanvasFileResponse>({
          kind: "canvas",
          path: relativePath,
          revision,
          ...(canvas?.name ? { name: canvas.name } : {}),
          content: text,
          ...placed(),
          images,
          fonts,
          luts,
        });
      }

      const documentType = documentTypeFor(filePath);

      // Toolkits come from the Classes holding the document as a row
      // (docs/protocol.md's Toolkit resolution). Every candidate is sent
      // down, in order, so the client can offer all of them. The other
      // files those Classes link go to the Links tab.
      //
      // Toolkits are space machinery: resolution reads the space's own
      // Classes, and a library document has none, nor any use for buttons
      // that would write to a root it can't write to.
      const classes = await classesOf();
      const toolkits = pending ? [] : await withoutContentView(() => toolkitsOf(spaceRoot, classes));
      const here = place();

      return c.json<TextFileResponse>({
        kind: "text",
        path: relativePath,
        revision,
        content: text,
        documentType,
        toolkits,
        classLinks: classLinkedFiles(spaceRoot, classes, rooted.path),
        fields: propertyFields(here.types),
        context: here.context,
        typedIn: here.typedIn,
      });
    }

    if (c.req.method === "PUT") {
      const body = (await c.req.json()) as PutFileRequestBody;
      const { operation } = body;
      if (operation !== undefined) {
        if (!inSpace || !editorSandbox || typeof operation !== "string" || typeof body.content !== "string")
          return c.text("Expected a change the assistant made to a file of this space", 400);
        const { panes } = editorSandbox;
        return c.json<PutFileResponse>(
          await withFileLock(filePath, () => panes.save(operation, rooted.path, body.content)),
        );
      }
      const canvas = isCanvasFile(filePath);
      if (
        body.canvasImport !== undefined &&
        (!canvas || body.source !== undefined || typeof body.canvasImport !== "string")
      )
        return c.text("Expected a manual canvas import", 400);
      if (
        body.canvasPixels !== undefined &&
        (!canvas ||
          body.source === "restored" ||
          !Array.isArray(body.canvasPixels) ||
          !body.canvasPixels.every((name) => typeof name === "string"))
      )
        return c.text("Expected images painted on a canvas", 400);
      if (
        body.canvasVersion !== undefined &&
        (!canvas || !inSpace || body.source !== "restored" || typeof body.canvasVersion !== "string")
      )
        return c.text("Expected a canvas version from this space", 400);
      return await withFileLock(filePath, async () => {
        const kept = async () => {
          if (body.baseRevision !== undefined && (await readRevision(filePath)) !== body.baseRevision) {
            throw new WorkAreaError("conflict", "The file changed since this copy of it was read");
          }
          const change = savedBy(body);
          // A restore may bring back a deleted file, and the folder it was in.
          if (change.source === "restored") await mkdir(path.dirname(filePath), { recursive: true });
          // The assistant's change can be saved with a stroke from just before.
          const images = body.canvasPixels !== undefined;
          if (canvas && (images || change.source === "edit" || change.source === "restored"))
            return saveCanvas(spaceRoot, resolved, body, change);
          return saveDocument(spaceRoot, { filePath, relativePath }, body.content, change);
        };
        const saved =
          inSpace && editorSandbox
            ? await editorSandbox.save(rooted.path, body, kept)
            : await writeKeptEntries(
                editorSandbox,
                canvas ? [relativePath, formatWithinRoot(resolved, companionDir(filePath))] : [relativePath],
                kept,
              );
        return c.json<PutFileResponse>(saved);
      }).catch((error) => {
        if (error instanceof CanvasReleaseWarning)
          return c.json({ message: error.message, files: error.files, canvasRelease: error.canvasRelease }, 409);
        throw error;
      });
    }

    return c.body(null, 405);
  });
}
