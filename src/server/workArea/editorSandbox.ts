import { createHash } from "node:crypto";
import path from "node:path";
import type { Context, MiddlewareHandler } from "hono";
import { findSpaceId, loadGlobalConfig } from "../../config/loadConfig.ts";
import type { SetupAgent } from "../../protocol/agentSetup.ts";
import type { PutFileRequestBody, PutFileResponse, ThreadReviewOriginalResponse } from "../../protocol/api.ts";
import { isAssistantRulesFile } from "../../protocol/assistantRules.ts";
import { isPrivateContent } from "../../protocol/privacy.ts";
import { dirnameOf, formatRootedPath, isLibraryPath, type RootedPath } from "../../protocol/rootedPath.ts";
import { fileKindForPath, isCanvasFile } from "../../protocol/types.ts";
import { companionDir } from "../canvasCompanion.ts";
import { contentFiles } from "../contentFiles.ts";
import { readLibraries } from "../libraries.ts";
import { resolveRootedPath } from "../rootedFiles.ts";
import { readAtRevision, withFileLock } from "../spaceFiles.ts";
import { isPrivateFile } from "../tree.ts";
import { byteHash } from "./byteSource.ts";
import { type ContentView, createContentView, withContentView, withoutContentView } from "./contentView.ts";
import { createPaneWrites } from "./paneWrites.ts";
import { openSandboxBackend, pendingFiles, rootIdentity } from "./sandboxBackend.ts";
import { fileHash, type Journal, openJournal } from "./sandboxJournal.ts";
import { createSandboxStore } from "./sandboxStore.ts";
import { DEFAULT_SANDBOX, WorkAreaError } from "./spaceFS.ts";
import { address, check } from "./spaceSnapshot.ts";
import { retained, threadOriginal, threadReview, threadReviews } from "./threadReview.ts";
import { overlaps, type Pending, savePending, type TreeState } from "./workingTree.ts";

const selected = DEFAULT_SANDBOX;
const reads = new Set([
  "file",
  "file/raw",
  "file/still",
  "file/download",
  "file/sha256",
  "file/flow-tile",
  "file/thumbnail",
  "file/thumbnail-facts",
  "file/pixel-format",
  "file/video-format",
  "file/audio-format",
  "file/waveform",
  "file/info",
  "file/description",
  "file/backlinks",
  "file/related",
  "space/tree",
  "space/paths",
  "space/search",
  "space/changes",
  "space/tags",
  "space/graph",
  "space/linked-from",
  "space/sort-keys",
  "space/property-values",
  "space/skills",
  "space/skills/file",
  "space/folder",
  "space/recent-flows",
  "space/class",
  "canvas/layers",
  "canvas/picture",
  "chat/picture",
  "canvas/images",
  "canvas/digests",
]);

function digest(parts: unknown[]) {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

function token(state: Pending, path: string) {
  const op = state.operations.findLast((op) => op.changes.some((item) => item.path === path));
  check(op, "storage", "Missing pending change");
  return digest([state.set.setId, path, op.operationId]);
}

function selection(tree: TreeState) {
  const entries = new Map<string, Pending>();
  for (const state of tree.pending.values()) {
    if (state.set.sandboxId !== selected) continue;
    for (const path of state.changes.keys()) entries.set(path, state);
  }
  return entries;
}

function checkKept(tree: TreeState, path: string) {
  for (const owner of tree.pending.values()) {
    if (owner.set.sandboxId !== selected) continue;
    for (const name of owner.changes.keys())
      check(!overlaps(name, path), "conflict", "A pending change owns this path");
    for (const job of owner.jobs.values())
      check(!overlaps(address(job.path), path), "conflict", "A pending job owns this path");
  }
}

function readSelection(log: Journal, entries: Map<string, Pending>) {
  const { tree } = log;
  return {
    sandbox: selected,
    reviews: () => threadReviews(log),
    stamp: (physical: string) =>
      digest([tree.spaceId, selected, tree.versions.get(selected), tree.keptVersion, physical]),
    revision(path: string): string | null | undefined {
      const state = entries.get(path);
      if (state) return state.changes.get(path)?.after?.kind === "file" ? token(state, path) : null;
      for (let parent = dirnameOf(path); parent; parent = dirnameOf(parent)) {
        const folder = entries.get(parent);
        if (folder && folder.changes.get(parent)?.after?.kind !== "directory") return null;
      }
      return undefined;
    },
  };
}

const requests = new WeakMap<Context, ReturnType<typeof readSelection>>();
export function editorSelection(c: Context) {
  return requests.get(c);
}

export function createEditorSandbox(spaceRoot: string) {
  const spaceId = findSpaceId(loadGlobalConfig(), spaceRoot);
  if (!spaceId) return;
  const verifyRoot = () => {
    rootIdentity(spaceRoot);
    check(findSpaceId(loadGlobalConfig(), spaceRoot) === spaceId, "closed", "The space registration changed");
  };
  const store = createSandboxStore(
    spaceId,
    spaceRoot,
    undefined,
    () => readLibraries(spaceRoot).map(({ path }) => path),
    verifyRoot,
  );
  type Paths = Map<string, string | null>;
  let cached: { stamp: string; view: ContentView; paths: Paths } | undefined;
  let withheld: { stamp: string; view: ContentView | undefined } | undefined;
  const changes = openJournal(store, spaceId);
  const journal = changes.read;
  // The pending files as they stand, with no view when none are.
  function project(log: Journal) {
    const entries = selection(log.tree);
    const current = readSelection(log, entries);
    if (!entries.size) {
      cached = undefined;
      return { current };
    }
    const paths: Paths = new Map();
    for (const [path, state] of entries) {
      const entry = state.changes.get(path)?.after;
      paths.set(
        path,
        !entry ? null : entry.kind === "directory" ? "directory" : store.versionPath(selected, fileHash(entry)),
      );
    }
    const stamp = current.stamp("");
    if (cached?.stamp !== stamp) cached = { stamp, view: createContentView(spaceRoot, paths), paths };
    return { current, pending: { ...cached, entries } };
  }
  // Every editor request asks, so only one that finds the log changed waits
  // for the lock.
  async function projection() {
    const log = changes.unchanged();
    return log ? project(log) : store.locked(async () => project(journal()));
  }
  const read: MiddlewareHandler = async (c, next) => {
    const route = c.req.path.slice("/api/".length);
    const cacheWrite =
      c.req.method === "PUT" &&
      (route === "file/thumbnail" || route === "file/thumbnail-facts" || route === "file/waveform");
    const query =
      c.req.method === "POST" && (route === "space/linked-from" || route === "space/tags" || route === "file/related");
    if ((!query && !cacheWrite && c.req.method !== "GET" && c.req.method !== "HEAD") || !reads.has(route))
      return next();
    if (!query && (route === "file" || route.startsWith("file/")) && isLibraryPath(c.req.query("path") ?? ""))
      return next();
    // What a kept Flow runs, which is never what waits for review.
    if (route === "file" && c.req.query("kept") !== undefined) return next();
    const { current, pending } = await projection();
    requests.set(c, current);
    return pending ? withContentView(pending.view, next) : next();
  };

  /** Runs reads that see each pending file in place of its kept one, as the
   * editor's own requests do. */
  async function viewing<T>(run: () => Promise<T>): Promise<T> {
    const { pending } = await projection();
    return pending ? withContentView(pending.view, run) : run();
  }

  // A pending file the assistant can't be shown: it holds rules nobody has
  // accepted, or it is private as kept. A moved one answers for each name it
  // had, since a name says how a file's privacy is read.
  async function barred(path: string, state: Pending, source: string | null | undefined): Promise<boolean> {
    const after = state.changes.get(path)?.after;
    const names = [path, ...(after?.sources ?? [])];
    if (names.some(isAssistantRulesFile)) return true;
    if (after?.kind !== "file") return false;
    for (const name of names) if (await isPrivateFile(contentFiles.path(spaceRoot, name))) return true;
    if (names.length === 1 || !source) return false;
    const text = await contentFiles.readText(source);
    return names.some((name) => isPrivateContent(name, text));
  }

  /** Runs an assistant's reads, which see what `viewing` shows but for a file
   * it may not be shown: that one reads as the space keeps it, so what guards
   * a kept file guards it. The kept files can change with nothing pending
   * moving, so they are looked at each time. */
  async function assistantViewing<T>(run: () => Promise<T>): Promise<T> {
    const { pending } = await projection();
    if (!pending) return run();
    const { stamp, view, paths, entries } = pending;
    const shown: Paths = new Map(paths);
    await withoutContentView(async () => {
      for (const [path, state] of entries) if (await barred(path, state, paths.get(path))) shown.delete(path);
    });
    if (shown.size === paths.size) return withContentView(view, run);
    const key = digest([stamp, [...shown.keys()]]);
    if (withheld?.stamp !== key) {
      withheld = { stamp: key, view: shown.size ? createContentView(spaceRoot, shown) : undefined };
    }
    return withheld.view ? withContentView(withheld.view, run) : withoutContentView(run);
  }

  function checkDestination(tree: TreeState, name: string) {
    if (!tree.pending.size) return;
    const library = isLibraryPath(name);
    if (!library) {
      checkKept(tree, name);
      if (process.platform !== "win32") return;
    }
    // A library can point inside the space. Windows short names can also
    // bypass a spelling comparison. Check the nearest real parent as well.
    const target = library ? resolveRootedPath(spaceRoot, name, "write").filePath : contentFiles.path(spaceRoot, name);
    let parent = target;
    while (!contentFiles.exists(parent)) {
      const next = path.dirname(parent);
      if (next === parent) return;
      parent = next;
    }
    const actual = contentFiles.path(contentFiles.spelling(parent), path.relative(parent, target));
    const relative = path.relative(contentFiles.spelling(spaceRoot), actual);
    if (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
      checkKept(tree, relative.split(path.sep).join("/"));
  }

  function writeKept<T>(paths: readonly string[], write: () => Promise<T>) {
    return store.locked(async () => {
      const { tree } = journal();
      for (const path of paths) checkDestination(tree, path);
      return write();
    });
  }

  // Resolve ownership again after acquiring the same lock as staging. A
  // first edit may have landed since the editor read its kept revision.
  async function save(path: string, body: PutFileRequestBody, kept: () => Promise<PutFileResponse>) {
    return store.locked(async () => {
      const log = journal();
      const { tree } = log;
      const entries = selection(tree);
      const state = entries.get(path);
      if (!state) {
        checkDestination(tree, path);
        if (isCanvasFile(path)) checkDestination(tree, companionDir(path));
        return kept();
      }
      // The log can't take an edit until the Keep it was working on is
      // finished or undone, which the next decision or agent turn does.
      check(!log.intent, "busy", "A Keep was interrupted. Keep or discard its review before editing these files");
      check(body.canvasImport === undefined, "conflict", "Review the pending canvas before importing an image");
      check(body.canvasPixels === undefined, "conflict", "Review the pending canvas before painting on it");
      const before = state.changes.get(path)?.after;
      check(
        before?.kind === "file" && body.baseRevision === token(state, path),
        "conflict",
        "Refresh the pending file before saving",
      );
      check(
        ["note", "screenplay", "table", "class", "canvas", "applet"].includes(fileKindForPath(path) ?? "") &&
          !body.source,
        "conflict",
        "Only manual document edits can join this review",
      );
      check(typeof body.content === "string", "invalid", "Expected document text");
      store.versionPath(selected, fileHash(before));
      const prior = state.version;
      const { operation, after } = savePending(tree, state, path, before.revision, body.content);
      const hash = store.install(selected, Buffer.from(body.content));
      check(hash === fileHash(after), "storage", "The saved version changed");
      store.append(log.record(state.set, prior, { kind: "change", operation }));
      store.materialize(selected, pendingFiles(tree, selected));
      store.prune(selected, log.versions(selected));
      changes.shorten();
      const { setId } = state.set;
      return { revision: token(state, path), review: { setId, previous: prior, version: state.version } };
    });
  }
  const backend = (checkAccess: () => Promise<void>, redeciding?: string) =>
    openSandboxBackend({
      spaceRoot,
      spaceId,
      redeciding,
      checkAccess: async () => {
        verifyRoot();
        await checkAccess();
      },
      protectedRoots: () => readLibraries(spaceRoot).map(({ path }) => path),
    });

  /** Finishes a Keep whose process died, or undoes one that can't finish,
   * and answers how many Keeps there have been. A Keep holds the space lock
   * throughout, so an intent read under that lock is never a live one. */
  async function settleKeep(): Promise<number> {
    const read = () => store.locked(async () => journal());
    let log = await read();
    if (log.intent) {
      await backend(async () => {});
      log = await read();
    }
    check(!log.intent, "busy", "A Keep was interrupted. Try again.");
    return log.keeps;
  }

  /** Runs `copy` over the space's files, again if a Keep wrote meanwhile, so
   * what it ends with holds each Keep whole or not at all. It never holds the
   * space lock: the whole editor waits on that, and a large file takes long
   * to read. */
  async function wholeKeeps(copy: () => Promise<void>): Promise<void> {
    for (let tries = 0; tries < 5; tries++) {
      const before = await settleKeep();
      await copy();
      if ((await settleKeep()) === before) return;
    }
    throw new WorkAreaError("busy", "Changes are still being kept. Try again in a moment.");
  }

  return {
    panes: createPaneWrites(),
    read,
    viewing,
    assistantViewing,
    save,
    writeKept,
    settleKeep,
    wholeKeeps,
    /** Whether a change waiting for review holds `path`. */
    waits(path: string): Promise<boolean> {
      return store.locked(async () => [...selection(journal().tree).keys()].some((held) => overlaps(held, path)));
    },
    /** Runs a write of the host's own with the space's lock held. */
    alone<T>(write: () => Promise<T>): Promise<T> {
      return store.locked(write);
    },
    backend,
    spaceId,
    sandboxId: selected,
    inspectAgentTurn: store.inspectAgentTurn,
    withAgentTurn: store.withAgentTurn,
    agentHome: (thread: string, cli: SetupAgent) => store.locked(async () => store.agentHome(thread, cli)),
    review(id: string) {
      return store.locked(async () => threadReview(journal(), id, (entry) => store.read(selected, fileHash(entry))));
    },
    original(id: string, path: string) {
      return store.locked(async (): Promise<ThreadReviewOriginalResponse> => {
        const { setId, base, written } = threadOriginal(journal(), id, path);
        const file = contentFiles.path(spaceRoot, path);
        const kept = contentFiles.exists(file) && contentFiles.lstatSync(file).isFile();
        const hash = kept ? byteHash(await contentFiles.readBytes(file)) : undefined;
        return {
          setId,
          text: base ? new TextDecoder().decode(store.read(selected, fileHash(base))) : null,
          outdated: hash !== (base && fileHash(base)) && !(written && hash === written),
        };
      });
    },
    recovery(id: string, revision: string) {
      return store.locked(async () => {
        const entry = retained(journal(), id).find(({ file }) => file.revision === revision);
        check(entry, "unavailable", "No such recovery");
        return contentFiles.stream(store.versionPath(selected, fileHash(entry.file)));
      });
    },
    /** Deletes the recovered edits a thread's review named. One the thread no
     * longer has refuses them all. */
    forget(id: string, revisions: readonly string[]) {
      return store.locked(async () => {
        const log = journal();
        check(!log.intent, "busy", "A Keep was interrupted. Keep or discard its review before deleting these edits");
        const edits = retained(log, id).filter(({ file }) => revisions.includes(file.revision));
        check(edits.length === new Set(revisions).size, "conflict", "These edits changed. Review them again.");
        const sets = new Map(edits.map(({ set }) => [set.setId, set]));
        for (const [setId, set] of sets) {
          const gone = edits.filter((edit) => edit.set.setId === setId).map(({ file }) => file.revision);
          store.append(log.record(set, log.closed.get(setId) ?? 0, { kind: "deleted", revisions: gone }));
        }
        store.materialize(selected, pendingFiles(log.tree, selected));
        store.prune(selected, log.versions(selected));
      });
    },
  };
}

export type EditorSandbox = NonNullable<ReturnType<typeof createEditorSandbox>>;

/** A pending edit has a review token in place of a disk revision. Check
 * the disk only if the file is still kept after taking both locks. */
export function saveEditorFile(
  sandbox: EditorSandbox | undefined,
  filePath: string,
  rooted: RootedPath,
  body: PutFileRequestBody,
  write: () => Promise<PutFileResponse>,
) {
  const kept = async () => {
    if (body.baseRevision !== undefined && !(await readAtRevision(filePath, body.baseRevision))) {
      throw new WorkAreaError("conflict", "The file changed since this copy of it was read");
    }
    return write();
  };
  return withFileLock(filePath, () => {
    if (!sandbox) return kept();
    if (rooted.root === "space") return sandbox.save(rooted.path, body, kept);
    const address = formatRootedPath(rooted);
    return sandbox.writeKept(isCanvasFile(filePath) ? [address, companionDir(address)] : [address], kept);
  });
}

// A structural edit can replace an entire subtree. Hold the staging lock
// from the overlap check through the filesystem mutation.
export function writeKeptEntries<T>(
  sandbox: EditorSandbox | undefined,
  paths: readonly string[],
  write: () => Promise<T>,
) {
  if (!sandbox) return write();
  return sandbox.writeKept(paths, write);
}
