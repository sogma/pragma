import { randomUUID } from "node:crypto";
import { mkdir, rmdir, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import type {
  CanvasEmbedResponse,
  CanvasImportResponse,
  PutFileRequestBody,
  PutFileResponse,
} from "../protocol/api.ts";
import { SVG_HEAD } from "../protocol/canvasCompile.ts";
import { everyLayer, isOwnableFile, layerAddress, ownableFiles, parseCanvasFile } from "../protocol/canvasFile.ts";
import { copyName, entryNameKey, newEntryNameProblem, uploadedFileName } from "../protocol/entryName.ts";
import { formatWrittenPath } from "../protocol/relativeReference.ts";
import { basenameOf, dirnameOf, formatRootedPath, sameRoot } from "../protocol/rootedPath.ts";
import { readSvgRoot } from "../protocol/svgSize.ts";
import { imageMediaTypeForPath, isCanvasFile, splitDocumentName } from "../protocol/types.ts";
import {
  CANVAS_MANIFEST,
  type CanvasCompanion,
  canvasCompanion,
  companionDir,
  companionFiles,
  manifestText,
} from "./canvasCompanion.ts";
import { placedCanvas } from "./canvasEntries.ts";
import { contentFiles } from "./contentFiles.ts";
import { linksInto } from "./heldPaths.ts";
import { canvasVersion, type HistoryChange, writeDocument } from "./history.ts";
import type { CanvasSnapshot } from "./historyStore.ts";
import { rasterTypeOf } from "./imageHeader.ts";
import { imageProcessor } from "./imageProcessor.ts";
import {
  formatWithinRoot,
  type ResolvedRootedPath,
  refuseLink,
  resolveHeldPath,
  resolveRootedPath,
} from "./rootedFiles.ts";
import { findNameCollision, readRevision, revisionOf } from "./spaceFiles.ts";
import { WorkAreaError } from "./workArea/spaceFS.ts";

export const MAX_IMPORT_BYTES = 64 * 1024 * 1024;
// The largest painted image, 40 megapixels, when nothing in it compresses.
export const MAX_PAINTED_BYTES = 192 * 1024 * 1024;
const STAGE_MS = 5 * 60 * 1000;
const MAX_KEPT_BYTES = 2 * MAX_IMPORT_BYTES;
const MAX_KEPT_IMAGES = 1024;
interface Image {
  name: string;
  data: Buffer;
}
interface StagedImage extends Image {
  source: "import" | "merge" | "embed";
  filePath: string;
  revision: string;
  src: string;
  expires: number;
}
interface Released extends Image {
  filePath: string;
  ids: string[];
}

const imports = new Map<string, StagedImage>();
// Painted images waiting for the save that names them, and the names of those
// this process wrote.
const pixels = new Map<string, Image>();
const painted = new Set<string>();
// Undo has to work with History switched off. Match the layer id as well
// as its path so a new link to a missing file can't recover other pixels.
const undo = new Map<string, Released>();
// Every stroke releases the version before it. Kept with the rest, a few of
// them would push out the photo the first stroke replaced.
const undoPainted = new Map<string, Released>();
function remember<T extends Image>(store: Map<string, T>, key: string, value: T, limit = MAX_KEPT_BYTES) {
  store.delete(key);
  store.set(key, value);
  let bytes = 0;
  let count = 0;
  for (const [id, item] of [...store].reverse()) {
    bytes += item.data.length;
    if (bytes > limit || ++count > MAX_KEPT_IMAGES) store.delete(id);
  }
}

// A single merge can release several originals at once. Each Undo store
// must be able to hold its whole share of the step, even without History.
function checkMergeUndo(released: Released[]): void {
  if (released.some((file) => !file.ids.length))
    throw new WorkAreaError("invalid", "Can't merge layers whose original images can't be restored.");
  for (const isPainted of [false, true]) {
    const files = released.filter((file) => painted.has(file.name) === isPainted);
    if (files.length > MAX_KEPT_IMAGES || files.reduce((sum, file) => sum + file.data.length, 0) > MAX_KEPT_BYTES)
      throw new WorkAreaError("invalid", "Too many original images to keep for Undo. Merge fewer layers at a time.");
  }
}

const pixelsKey = (filePath: string, name: string) => `${filePath}\0${name}`;

function conflict(message: string): never {
  throw new WorkAreaError("conflict", message);
}
function checkFree(filePath: string) {
  const name = path.basename(companionDir(filePath));
  const parent = path.dirname(filePath);
  if (findNameCollision(parent, name)) {
    conflict(`“${name}” is already in use. Free that name or rename the canvas to give it images of its own.`);
  }
  const owner = entryNameKey(path.basename(filePath));
  const matches = contentFiles.namesSync(parent).filter((other) => entryNameKey(other) === owner);
  if (matches.length > 1 || (matches.length && !contentFiles.exists(filePath))) {
    conflict("Two canvases would share the same folder. Give the canvas a unique name.");
  }
}

function available(name: string, taken: Set<string>) {
  if (!taken.has(entryNameKey(name))) return name;
  const { stem, extension } = splitDocumentName(name);
  return copyName(stem, extension, taken);
}

function imagePath(dir: string, name: string) {
  const src = formatWrittenPath(
    "",
    { root: "space", path: `${path.basename(dir)}/${name}` },
    { form: "markdown", scopes: new Set() },
  );
  if (!src) throw new WorkAreaError("invalid", "Invalid canvas image path");
  return src;
}

export async function stageCanvasImage(
  target: ResolvedRootedPath,
  sent: string,
  revision: string,
  data: Buffer,
  source: StagedImage["source"] = "import",
): Promise<CanvasImportResponse> {
  const { filePath } = target;
  const repaired = uploadedFileName(sent);
  const mediaType = imageMediaTypeForPath(repaired);
  if (
    !isCanvasFile(filePath) ||
    newEntryNameProblem(repaired) ||
    !mediaType ||
    !data.length ||
    data.length > MAX_IMPORT_BYTES ||
    (mediaType === "image/svg+xml"
      ? !readSvgRoot(data.subarray(0, SVG_HEAD).toString("utf8"))
      : rasterTypeOf(data) !== mediaType)
  ) {
    throw new WorkAreaError("invalid", "Choose a supported image file whose extension matches its contents.");
  }
  const content = await contentFiles.readText(filePath);
  if (revisionOf(content) !== revision) conflict("The canvas changed. Reload it before dropping an image.");
  const canvas = parseCanvasFile(content);
  if (!canvas || canvas.readOnly) throw new WorkAreaError("invalid", "Open an editable canvas to import an image.");
  const pair = await canvasCompanion(filePath, content);
  if (!pair) checkFree(filePath);
  const taken = new Set(companionFiles(filePath, canvas).map(({ name }) => entryNameKey(name)));
  const name = available(repaired, taken);
  if (Buffer.byteLength(name) > 255) throw new WorkAreaError("invalid", "Choose an image with a shorter filename.");
  const src = imagePath(pair?.dir ?? companionDir(filePath), name);
  const size = await imageProcessor()
    .inspectImage?.({ data, mediaType })
    .catch(() => undefined);
  if (!size) throw new WorkAreaError("invalid", "This image could not be decoded.");
  const token = randomUUID();
  remember(imports, token, { filePath, revision, name, data, src, source, expires: Date.now() + STAGE_MS });
  setTimeout(() => imports.delete(token), STAGE_MS).unref();
  return { name, src, token, size };
}

/** Stages a copy of the file a layer of the canvas links at `written`, for the
 * save that points the layer at it. The copy keeps the file's name, and is the
 * canvas's own copy where it already has the same bytes under it. */
export async function stageCanvasEmbed(
  spaceRoot: string,
  target: ResolvedRootedPath,
  written: string,
  revision: string,
): Promise<CanvasEmbedResponse> {
  const { filePath } = target;
  if (!isCanvasFile(filePath)) throw new WorkAreaError("invalid", "Not a canvas");
  const content = await contentFiles.readText(filePath);
  if (revisionOf(content) !== revision) conflict("The canvas changed. Embed the file again.");
  const canvas = parseCanvasFile(content);
  if (!canvas || canvas.readOnly) throw new WorkAreaError("invalid", "Open an editable canvas to embed a file.");
  // Only what the canvas already draws from may be copied into its folder.
  const linked = everyLayer(canvas.layers).some((layer) => ownableFiles(layer).includes(written));
  const address = linked ? layerAddress(written, formatWithinRoot(target, filePath)) : undefined;
  if (!address || address.folder || !isOwnableFile(basenameOf(address.target.path)))
    throw new WorkAreaError("invalid", "No layer of this canvas links that file.");
  const source = resolveHeldPath(spaceRoot, formatRootedPath(address.target), "read").filePath;
  const stats = contentFiles.lstatSync(source, { throwIfNoEntry: false });
  const file = basenameOf(address.target.path);
  if (!stats?.isFile()) throw new WorkAreaError("invalid", `${file} isn't in the space.`);
  if (stats.size > MAX_IMPORT_BYTES) throw new WorkAreaError("invalid", `${file} is over 64 MiB, too large to embed.`);
  const pair = await canvasCompanion(filePath, content);
  if (!pair) checkFree(filePath);
  const dir = pair?.dir ?? companionDir(filePath);
  if (path.dirname(source) === dir) throw new WorkAreaError("invalid", `${file} is already the canvas's own.`);
  const data = await contentFiles.readBytes(source);
  const wanted = uploadedFileName(file);
  const same = pair?.files.find((name) => entryNameKey(name) === entryNameKey(wanted));
  const held = pair && same && (await contentFiles.readBytes(contentFiles.path(pair.dir, same))).equals(data);
  const taken = new Set(companionFiles(filePath, canvas).map(({ name }) => entryNameKey(name)));
  const name = held ? same : available(wanted, taken);
  if (newEntryNameProblem(name) || Buffer.byteLength(name) > 255)
    throw new WorkAreaError("invalid", `${file} has a name a canvas can't keep. Rename it first.`);
  const src = imagePath(dir, name);
  const token = randomUUID();
  const expires = Date.now() + STAGE_MS;
  remember(imports, token, { filePath, revision, name, data, src, source: "embed", expires });
  setTimeout(() => imports.delete(token), STAGE_MS).unref();
  return { name, src, token };
}

/** Holds a painted image for the save that names it. What would refuse that
 * save is checked here: a refused save reads as someone else's edit. */
export async function stagePaintedImage(target: ResolvedRootedPath, name: string, data: Buffer): Promise<void> {
  const { filePath } = target;
  if (!isCanvasFile(filePath) || !/^[0-9a-f]{32}\.png$/.test(name) || rasterTypeOf(data) !== "image/png")
    throw new WorkAreaError("invalid", "Expected a PNG painted on a canvas.");
  const content = await contentFiles.readText(filePath);
  if (!(await canvasCompanion(filePath, content))) checkFree(filePath);
  const key = pixelsKey(filePath, name);
  const image = { name, data };
  remember(pixels, key, image, 2 * MAX_PAINTED_BYTES);
  setTimeout(() => {
    if (pixels.get(key) === image) pixels.delete(key);
  }, STAGE_MS).unref();
}

export class CanvasReleaseWarning extends Error {
  readonly files: string[];
  readonly canvasRelease: string;
  constructor(files: string[], canvasRelease: string) {
    super("Removing these canvas files breaks links from other documents.");
    this.files = files;
    this.canvasRelease = canvasRelease;
  }
}

async function restorePaths(
  target: ResolvedRootedPath,
  content: string,
  snapshot: CanvasSnapshot,
  pair: CanvasCompanion | undefined,
  add: Image[],
) {
  const current = formatWithinRoot(target, target.filePath);
  const names = new Map<string, string>();
  const taken = new Set(pair?.files.map(entryNameKey));
  for (const file of snapshot.files) {
    if (newEntryNameProblem(file.name) || !isOwnableFile(file.name)) conflict("Invalid file in History.");
    const key = entryNameKey(file.name);
    const present = pair?.files.find((name) => entryNameKey(name) === key);
    const same =
      pair && present && (await readRevision(contentFiles.path(pair.dir, present))) === revisionOf(file.data);
    const name = same ? present : available(file.name, taken);
    if (!same) add.push({ ...file, name });
    taken.add(entryNameKey(name));
    names.set(file.name, name);
  }
  return placedCanvas(target.rootDir, content, snapshot.path, current, names).content;
}

async function releaseWarning(
  spaceRoot: string,
  target: ResolvedRootedPath,
  body: PutFileRequestBody,
  dir: string,
  released: Image[],
  revision: string,
) {
  if (!released.length) return;
  const paths = released.map(({ name }) => formatWithinRoot(target, contentFiles.path(dir, name)));
  const { files } = await linksInto(spaceRoot, paths, formatWithinRoot(target, target.filePath));
  if (!files.length) return;
  const proof = revisionOf(
    JSON.stringify([revision, paths, released.map(({ data }) => revisionOf(data)), files.sort(), body.content]),
  );
  if (body.canvasRelease !== proof) throw new CanvasReleaseWarning(files, proof);
}

async function removeUnchanged(target: ResolvedRootedPath, dir: string, files: Image[], marker?: Image) {
  async function remove(file: Image) {
    const place = contentFiles.path(dir, file.name);
    refuseLink(target.rootDir, place);
    if ((await contentFiles.lstat(place)).isFile() && (await contentFiles.readBytes(place)).equals(file.data))
      await unlink(place);
  }
  for (const file of files) await remove(file).catch(() => {});
  if (!marker) return;
  refuseLink(target.rootDir, dir);
  const rest = await contentFiles.names(dir);
  if (rest.length === 1 && rest[0] === marker.name) await remove(marker);
  await rmdir(dir).catch(() => {});
}

async function publish(
  spaceRoot: string,
  target: ResolvedRootedPath,
  change: HistoryChange,
  revision: string,
  content: string,
  pair: CanvasCompanion | undefined,
  dir: string,
  add: Image[],
  released: Released[],
  last: boolean,
  imageChange: boolean,
) {
  const { filePath } = target;
  const written: Image[] = [];
  let created = false;
  const marker = pair
    ? { name: path.basename(pair.manifest), data: Buffer.from(pair.declaration) }
    : { name: CANVAS_MANIFEST, data: Buffer.from(manifestText(filePath)) };
  function checked(file: string) {
    const checked = resolveRootedPath(spaceRoot, formatWithinRoot(target, file), "write");
    if (checked.filePath !== file) conflict("The canvas folder changed. Reload the canvas and try again.");
    return file;
  }
  try {
    await writeDocument(
      spaceRoot,
      filePath,
      content,
      change,
      async () => {
        if (!pair) {
          checkFree(filePath);
          await mkdir(checked(dir));
          created = true;
          await writeFile(checked(contentFiles.path(dir, marker.name)), marker.data, { flag: "wx" });
        }
        for (const file of add) {
          if (findNameCollision(dir, file.name))
            conflict("The canvas folder already has a file of this name. Try again.");
          await writeFile(checked(contentFiles.path(dir, file.name)), file.data, { flag: "wx" });
          written.push(file);
        }
        const expected = new Set(
          [...(pair?.files ?? []), marker.name, ...add.map((file) => file.name)].map(entryNameKey),
        );
        const entries = await contentFiles.list(checked(dir));
        if (
          entries.length !== expected.size ||
          entries.some((e) => !e.isFile() || !expected.delete(entryNameKey(e.name))) ||
          !(await contentFiles.readBytes(checked(contentFiles.path(dir, marker.name)))).equals(marker.data)
        )
          conflict("The canvas folder changed. Check its contents and try again.");
        for (const file of [...released, ...written]) {
          if (!(await contentFiles.readBytes(checked(contentFiles.path(dir, file.name)))).equals(file.data))
            conflict("A file in the canvas folder changed. Reload the canvas and try again.");
        }
        if ((await readRevision(checked(filePath))) !== revision)
          conflict("The canvas changed. Reload it and try again.");
      },
      imageChange,
    );
  } catch (error) {
    await removeUnchanged(target, dir, written, created ? marker : undefined).catch(() => {});
    throw error;
  }
  for (const file of released) remember(painted.has(file.name) ? undoPainted : undo, randomUUID(), file);
  // Once the HTML is live, a failed cleanup must leave recoverable files
  // visible and must never turn the completed save into a retry.
  await removeUnchanged(target, dir, released, last ? marker : undefined).catch(() => {});
}

export async function saveCanvas(
  spaceRoot: string,
  target: ResolvedRootedPath,
  body: PutFileRequestBody,
  change: HistoryChange,
): Promise<PutFileResponse> {
  const { filePath } = target;
  let content = body.content;
  const before = contentFiles.exists(filePath) ? await contentFiles.readText(filePath) : "";
  const revision = revisionOf(before);
  if (body.baseRevision !== undefined && body.baseRevision !== revision)
    conflict("The canvas changed. Reload it and try again.");
  const old = parseCanvasFile(before);
  const previous = old ? companionFiles(filePath, old) : [];
  const plain = body.canvasImport === undefined && body.canvasVersion === undefined;
  let parsed = parseCanvasFile(content);
  if (plain && previous.length && parsed) {
    const names = new Set(companionFiles(filePath, parsed).map(({ name }) => entryNameKey(name)));
    const prior = new Set(previous.map(({ name }) => entryNameKey(name)));
    // Moving or scaling layers doesn't require ownership. A folder that
    // needs attention mustn't block edits that leave its files alone.
    if (names.size === prior.size && [...prior].every((name) => names.has(name))) {
      await writeDocument(spaceRoot, filePath, content, change);
      return { revision: revisionOf(content) };
    }
  }
  const pair = previous.length ? await canvasCompanion(filePath, before) : undefined;
  const dir = pair?.dir ?? companionDir(filePath);
  const add: Image[] = [];
  if (body.canvasVersion !== undefined) {
    const version =
      change.source === "restored" &&
      (await canvasVersion(spaceRoot, target.rooted.path, body.canvasVersion, body.content));
    if (!version) conflict("This canvas version is unavailable. Reopen History and try again.");
    if (version.images) {
      content = await restorePaths(target, content, version.images, pair, add);
      parsed = parseCanvasFile(content);
    }
  }
  const next = parsed ? companionFiles(filePath, parsed) : [];
  const wanted = new Set(next.map(({ name }) => entryNameKey(name)));
  const staged = body.canvasImport === undefined ? undefined : imports.get(body.canvasImport);
  if (body.canvasImport !== undefined) {
    if (
      !staged ||
      staged.filePath !== filePath ||
      staged.revision !== revision ||
      body.baseRevision !== revision ||
      staged.expires <= Date.now() ||
      !contentFiles.exists(filePath) ||
      !old ||
      old.readOnly ||
      !parsed ||
      parsed.readOnly ||
      !everyLayer(parsed.layers).some((layer) => layer.id && ownableFiles(layer).includes(staged.src))
    )
      conflict("The canvas changed before the file was added. Try again.");
    // A file embedded twice is there from the first time.
    if (!previous.some(({ name }) => entryNameKey(name) === entryNameKey(staged.name))) add.push(staged);
  }
  if (change.source !== "restored") {
    // An imported layer can come with a mask made here.
    const sent = new Set(body.canvasPixels);
    for (const name of sent) {
      if (!wanted.has(entryNameKey(name)) || previous.some((item) => item.name === name)) continue;
      const image = pixels.get(pixelsKey(filePath, name));
      if (!image) throw new WorkAreaError("invalid", "A painted image didn't arrive. Save the canvas again.");
      add.push(image);
    }
    for (const { name, id } of next) {
      if (!id) continue;
      const key = entryNameKey(name);
      if (
        previous.some((item) => entryNameKey(item.name) === key) ||
        add.some((item) => entryNameKey(item.name) === key)
      )
        continue;
      const found = [...undo.values(), ...undoPainted.values()]
        .reverse()
        .find((file) => file.filePath === filePath && entryNameKey(file.name) === key && file.ids.includes(id));
      if (found) add.push(found);
    }
  }
  if (add.length && !pair) checkFree(filePath);
  const released: Released[] = [];
  if (pair && parsed && !parsed.readOnly) {
    // An absolute link can't establish ownership. It can still be the
    // last layer using a file after its relative link is removed.
    const address = formatWithinRoot(target, filePath);
    for (const src of everyLayer(parsed.layers).flatMap(ownableFiles)) {
      const held = layerAddress(src, address);
      if (
        held &&
        !held.folder &&
        sameRoot(held.target.root, target.rooted.root) &&
        entryNameKey(dirnameOf(held.target.path)) === entryNameKey(companionDir(target.rooted.path))
      ) {
        wanted.add(entryNameKey(basenameOf(held.target.path)));
      }
    }
    for (const name of pair.files) {
      const key = entryNameKey(name);
      if (wanted.has(key)) continue;
      const ids = previous.flatMap((item) => (entryNameKey(item.name) === key && item.id ? [item.id] : []));
      const file = contentFiles.path(dir, name);
      refuseLink(target.rootDir, file);
      released.push({ name, filePath, ids, data: await contentFiles.readBytes(file) });
    }
  }
  if (add.length || released.length || (pair && parsed && !parsed.readOnly && !wanted.size)) {
    if (staged?.source === "merge") checkMergeUndo(released);
    await releaseWarning(spaceRoot, target, body, dir, released, revision);
    for (const name of body.canvasPixels ?? []) painted.add(name);
    // A stroke's save keeps a version every few minutes, as typing does. One
    // that takes away an image nothing painted here, or a whole painted
    // layer, keeps one always: its pixels are nowhere else.
    const strokes =
      [...add, ...released].every(({ name }) => painted.has(name)) && add.length > 0 && released.length <= add.length;
    await publish(spaceRoot, target, change, revision, content, pair, dir, add, released, !wanted.size, !strokes);
  } else {
    await writeDocument(spaceRoot, filePath, content, change);
  }
  if (body.canvasImport) imports.delete(body.canvasImport);
  for (const name of body.canvasPixels ?? []) pixels.delete(pixelsKey(filePath, name));
  return { revision: revisionOf(content) };
}
