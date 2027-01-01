import { randomUUID } from "node:crypto";
import { findSpaceId, loadGlobalConfig } from "../../config/loadConfig.ts";
import { isHiddenName } from "../../protocol/entryName.ts";
import { dirnameOf, formatRootedPath, isLibraryId } from "../../protocol/rootedPath.ts";
import { isMarkdownFile } from "../../protocol/types.ts";
import { contentFiles } from "../contentFiles.ts";
import { noteKept, recordKeptChange } from "../history.ts";
import { savedPage } from "../saveDocument.ts";
import {
  addPendingEntry,
  hasPendingEntry,
  type PendingEntry,
  resolveSiteForPath,
  withdrawPendingEntry,
} from "../sites.ts";
import { byteHash, type FileBytes } from "./byteSource.ts";
import { withoutContentView } from "./contentView.ts";
import { applyStep, type KeepStep, type KeptPage, planSteps, preflightSteps, scanKept } from "./keptTree.ts";
import { fileHash, type Intent, type Journal, type JournalEvent, openJournal } from "./sandboxJournal.ts";
import { assertSandboxId, assertSandboxPath, createSandboxStore, validateSandboxFiles } from "./sandboxStore.ts";
import { type PendingSet, type SpaceEntry, type SpaceFS, WorkAreaError } from "./spaceFS.ts";
import { address, check } from "./spaceSnapshot.ts";
import type { Content, Operation, Review, StagingBackend } from "./stagingBackend.ts";
import { createWorkingTree, emptySet, heldFiles, type TreeState } from "./workingTree.ts";

interface SandboxOptions {
  spaceId: string;
  spaceRoot: string;
  hostDir?: string;
  sandboxIds?: readonly string[];
  libraries?: Readonly<Record<string, string>>;
  protectedRoots?(): readonly string[];
  checkAccess?(): Promise<void>;
  /** A thread about to decide again. Its interrupted Keep is undone rather
   * than finished, so a Discard never keeps the edits it discards. */
  redeciding?: string;
  onBoundary?(name: string): void;
}

export interface SandboxBackend extends StagingBackend {
  /** A single-file command can pin the rest of its last view. A listing
   * or search needs a fresh view of the whole space. */
  refresh(paths?: readonly string[]): Promise<void>;
  recoveries(): readonly SpaceEntry[];
  pendingReview(threadId: string): Review | undefined;
  /** Runs `write` on one file of the space itself with the space's lock held,
   * handing it the hash of what the file holds, once nothing waiting for
   * review owns the path and the file is still the one `expected`. */
  writeKept<T>(
    target: { set: PendingSet; path: string; expected?: string },
    authorize: () => undefined,
    write: (before: string | undefined) => Promise<T>,
  ): Promise<T>;
}

type Store = ReturnType<typeof createSandboxStore>;
type Kept = Map<string, FileBytes | null>;

export function rootIdentity(root: string) {
  const info = contentFiles.lstatSync(root, { throwIfNoEntry: false });
  if (!info?.isDirectory()) throw new WorkAreaError("conflict", "Missing or changed space root");
  return `${info.dev}:${info.ino}`;
}

function fileData(tree: TreeState, file: SpaceEntry) {
  const data = tree.bytes.get(file.revision);
  check(data, "storage", "Missing version data");
  return data;
}

function contents(view: SpaceFS, tree: TreeState) {
  const entries: Kept = new Map();
  function walk(folder: string) {
    for (const entry of view.list(folder)) {
      entries.set(entry.path, entry.kind === "file" ? fileData(tree, entry) : null);
      if (entry.kind === "directory") walk(entry.path);
    }
  }
  walk("");
  return entries;
}

function eachFile(operation: Operation, visit: (entry: SpaceEntry) => void) {
  for (const change of operation.changes) {
    for (const file of [change.base, change.before, change.after]) if (file?.kind === "file") visit(file);
  }
}

const isHash = (state: string | null): state is string => state !== null && state !== "directory";

function queueEntry({ path }: KeepStep, { id }: KeptPage): PendingEntry {
  return id === undefined ? { op: "publish", path } : { op: "publish", id };
}

// Each page of a site gets its dates now, as text the store holds, so a Keep
// finished after a crash writes the same ones. Which site it is in is asked
// here too, since one can appear during review.
//
// A page that goes would have to be taken off the site as well.
function withPages(spaceRoot: string, steps: readonly KeepStep[], store: Store, sandboxId: string): KeepStep[] {
  const now = new Date();
  return steps.map((step) => {
    const { path, before, after } = step;
    if (after === null && isHash(before) && isMarkdownFile(path))
      check(!resolveSiteForPath(spaceRoot, path), "denied", "A site's page can't be moved or deleted from a review");
    if (!isHash(after) || !isMarkdownFile(path)) return step;
    const text = Buffer.from(store.read(sandboxId, after)).toString("utf8");
    const saved = savedPage(spaceRoot, path, text, now);
    if (!saved) return step;
    const { content, site, entry } = saved;
    const page: KeptPage = {
      reviewed: after,
      site,
      ...(entry.id !== undefined && { id: entry.id }),
      ...(hasPendingEntry(spaceRoot, site, entry) && { queued: true }),
    };
    return { path, before, after: store.install(sandboxId, Buffer.from(content)), page };
  });
}

function loadVersions(store: Store, journal: Journal) {
  const { tree } = journal;
  const loaded = new Set<string>();
  function load(id: string, file: SpaceEntry) {
    const key = `${id}/${file.revision}`;
    if (loaded.has(key)) return;
    const data = store.source(id, fileHash(file));
    check(file.size === data.size, "storage", "Unexpected version length");
    tree.bytes.set(file.revision, data);
    loaded.add(key);
  }
  for (const state of tree.pending.values()) {
    for (const entry of heldFiles(state)) load(state.set.sandboxId, entry);
  }
  for (const { set, file } of journal.recovery()) load(set.sandboxId, file);
}

export function pendingFiles(tree: TreeState, sandboxId: string) {
  const files = new Map<string, string | null>();
  for (const state of tree.pending.values()) {
    if (state.set.sandboxId !== sandboxId) continue;
    for (const { path, after } of state.changes.values()) {
      if (after) files.set(path, after.kind === "file" ? fileHash(after) : null);
    }
  }
  return files;
}

// A replacement of one kind by another can revisit a path. An interrupted
// step might already have published its result before progress was logged.
function verifyProgress(kept: Kept, intent: Intent) {
  const done = new Map<string, string | null>();
  for (const step of intent.steps.slice(0, intent.completed)) done.set(step.path, step.after);
  const next = intent.steps[intent.completed];
  for (const [path, expected] of done) {
    const data = kept.get(path);
    const actual = data === undefined ? null : data === null ? "directory" : byteHash(data);
    check(
      actual === expected || (next?.path === path && actual === next.after),
      "conflict",
      "A completed Keep step changed",
    );
  }
}

// Empty sets have no durable work. Retain the local handle across refreshes
// until another host records work or closes that exact set.
function carryBindings(from: TreeState, journal: Journal) {
  const { tree, closed } = journal;
  for (const [threadId, thread] of from.threads) {
    if (!tree.threads.has(threadId)) tree.threads.set(threadId, thread);
    const state = from.pending.get(threadId);
    if (
      state?.version === 0 &&
      !tree.pending.has(threadId) &&
      !closed.has(state.set.setId) &&
      tree.threads.get(threadId)?.sandboxId === state.set.sandboxId
    ) {
      tree.pending.set(threadId, emptySet(state.set));
    }
  }
}

interface Loaded {
  journal: Journal;
  kept: Kept;
  initial: Kept;
  backend: StagingBackend;
}

export async function openSandboxBackend(options: SandboxOptions): Promise<SandboxBackend> {
  const { spaceId, spaceRoot, hostDir, sandboxIds = [], onBoundary } = options;
  for (const id of sandboxIds) assertSandboxId(id);
  const rootId = rootIdentity(spaceRoot);
  const libraries = Object.entries(options.libraries ?? {});
  for (const [id] of libraries) check(isLibraryId(id), "invalid", "Invalid library ID");
  const store = createSandboxStore(
    spaceId,
    spaceRoot,
    hostDir,
    () => [...libraries.map(([, root]) => root), ...(options.protectedRoots?.() ?? [])],
    verifyRoot,
  );
  const log = openJournal(store, spaceId, sandboxIds);
  let current: Loaded;

  function verifyRoot() {
    if (!hostDir)
      check(findSpaceId(loadGlobalConfig(), spaceRoot) === spaceId, "closed", "The space registration changed");
    check(rootIdentity(spaceRoot) === rootId, "conflict", "Space root changed");
  }

  function append(journal: Journal, set: PendingSet, previous: number, event: JournalEvent) {
    verifyRoot();
    store.append(journal.record(set, previous, event));
  }

  async function finish(journal: Journal, intent: Intent) {
    const { set, previous, decisionId, steps } = intent;
    verifyRoot();
    if (intent.completed) verifyProgress(scanKept(spaceRoot, true), intent);
    for (let index = intent.completed; index < steps.length; index++) {
      verifyRoot();
      const step = steps[index];
      if (step.page) {
        await addPendingEntry(spaceRoot, step.page.site, queueEntry(step, step.page));
        onBoundary?.("queued");
      }
      applyStep(spaceRoot, step, (hash) => store.source(set.sandboxId, hash));
      onBoundary?.("applied");
      append(journal, set, previous, { kind: "progress", decisionId, index });
      intent.completed++;
      onBoundary?.("progress");
    }
    verifyProgress(scanKept(spaceRoot, true), intent);
    if (!hostDir) await recordHistory(journal, intent);
    append(journal, set, previous, { kind: "kept", decisionId });
    onBoundary?.("decided");
  }

  // Written only once every file has landed, so a Keep that is undone
  // leaves no entry for a change that never stayed.
  async function recordHistory(journal: Journal, { set, decisionId, steps }: Intent) {
    const data = (file?: SpaceEntry) => (file?.kind === "file" ? fileData(journal.tree, file) : undefined);
    const files = steps
      .filter(({ before, after }) => before !== "directory" && after !== "directory")
      .map(({ path, after, page }) => {
        const change = journal.tree.pending.get(set.threadId)?.changes.get(path);
        check(change, "storage", "Missing Keep entry");
        return {
          file: contentFiles.path(spaceRoot, path),
          before: data(change.base),
          after: page && after ? store.source(set.sandboxId, after) : data(change.after),
        };
      });
    for (const { file, after } of files) noteKept(spaceRoot, file, after);
    for (const { file, before, after } of files) {
      await recordKeptChange(spaceRoot, file, decisionId, before, after);
      onBoundary?.("history");
    }
  }

  // A failed append can still have reached the log, so read it again to see
  // where the Keep stopped. Returns false for one that had finished.
  //
  // Each step takes back only what the Keep itself wrote. A file changed
  // since by anything else keeps that change, and a page its place in the queue.
  async function undoKeep(): Promise<boolean> {
    const journal = replay();
    const { intent } = journal;
    if (!intent) return false;
    const { set, previous, decisionId, steps, completed } = intent;
    for (const step of steps.slice(0, completed + 1).reverse()) {
      const { path, before, after, page } = step;
      verifyRoot();
      try {
        applyStep(spaceRoot, { path, before: after, after: before }, (hash) => store.source(set.sandboxId, hash));
        // A page left in the queue is only sent again as it is.
        if (page && !page.queued)
          await withdrawPendingEntry(spaceRoot, page.site, queueEntry(step, page)).catch(() => undefined);
      } catch (error) {
        if (!(error instanceof WorkAreaError)) throw error;
        check(error.code !== "storage", "conflict", `An interrupted Keep can't be undone: can't write "${path}"`);
      }
    }
    append(journal, set, previous, { kind: "undone", decisionId });
    return true;
  }

  async function keep(journal: Journal, intent: Intent) {
    try {
      await finish(journal, intent);
    } catch {
      const path = intent.steps[intent.completed]?.path;
      if (!(await undoKeep())) return;
      throw new WorkAreaError("conflict", `Couldn't write ${path ? `"${path}"` : "every file"}, so nothing was kept`);
    }
  }

  // Finish a Keep whose process died, since its decision was made. One that
  // no longer can be is undone, or it would stop every thread in the space.
  async function recover(journal: Journal, intent: Intent) {
    if (intent.set.threadId !== options.redeciding) {
      try {
        return await finish(journal, intent);
      } catch {
        // Undone below.
      }
    }
    await undoKeep();
  }

  function replay() {
    let journal: Journal;
    try {
      journal = log.read();
    } catch (error) {
      if (error instanceof WorkAreaError && error.code === "conflict") throw error;
      throw new WorkAreaError("storage", "Cannot replay sandbox history");
    }
    loadVersions(store, journal);
    return journal;
  }

  function readKept(tree: TreeState, paths?: readonly string[]) {
    if (!paths?.length || libraries.length || tree.sequence !== current.journal.tree.sequence) {
      return scanKept(spaceRoot, true);
    }
    // A pending rename inherits the original file's privacy. Check every
    // spelling, including those a different thread moved through.
    const inputs = new Set<string>();
    for (const input of paths) {
      const path = address(input);
      inputs.add(path);
      for (const state of tree.pending.values()) {
        const prior = state.changes.get(path);
        for (const source of prior?.after?.sources ?? []) inputs.add(source);
        for (const dependency of prior?.needs ?? []) inputs.add(dependency);
      }
    }
    // Keep one complete snapshot. A different entry needs fresh parents
    // and folder revisions too. Identical bytes can have a new disk source.
    const checked = scanKept(spaceRoot, true, [...inputs]);
    const kept = new Map(current.kept);
    for (const path of inputs) {
      const before = kept.get(path);
      const after = checked.get(path);
      // A draft can be absent on disk both before and after its parent goes.
      if (after === undefined) {
        for (let dir = dirnameOf(path); dir; dir = dirnameOf(dir)) {
          if (kept.get(dir) !== checked.get(dir)) return scanKept(spaceRoot, true);
        }
      }
      if (before === after) continue;
      if (!before || !after || byteHash(before) !== byteHash(after)) return scanKept(spaceRoot, true);
      kept.set(path, after);
    }
    return kept;
  }

  async function load(rebuild: boolean, paths?: readonly string[]): Promise<Loaded> {
    let journal = replay();
    if (journal.intent) {
      await recover(journal, journal.intent);
      journal = replay();
      rebuild = true;
      paths = undefined;
    }
    const { tree } = journal;
    if (current) carryBindings(current.journal.tree, journal);
    const kept = readKept(tree, paths);
    const initial = libraries.length ? new Map(kept) : kept;
    for (const [library, root] of libraries) {
      const prefix = address(formatRootedPath({ root: { library }, path: "" }));
      initial.set(prefix, null);
      // A library's skills reach no thread, so no address names them.
      for (const [path, data] of scanKept(root, true)) if (!isHiddenName(path)) initial.set(`${prefix}/${path}`, data);
    }
    const backend = createWorkingTree(initial, tree);
    if (current) {
      const prior = current.backend.kept();
      const next = backend.kept();
      const changed = ["", ...libraries.map(([id]) => `lib:${id}`)].some(
        (root) => prior.stat(root)?.revision !== next.stat(root)?.revision,
      );
      tree.externalChanges =
        current.journal.tree.externalChanges +
        (changed && tree.keptVersion === current.journal.tree.keptVersion ? 1 : 0);
    }
    if (rebuild) {
      for (const id of tree.versions.keys()) {
        store.materialize(id, pendingFiles(tree, id));
        store.prune(id, journal.versions(id));
      }
      log.shorten();
    }
    return { journal, kept, initial, backend };
  }

  // A surrounding editor request may have a working view. Authorization,
  // kept scans and recovery always start from the actual registered roots.
  function locked<T>(run: () => Promise<T>) {
    return withoutContentView(() =>
      store.locked(async () => {
        await options.checkAccess?.();
        return run();
      }),
    );
  }

  async function refresh(paths?: readonly string[]) {
    await locked(async () => {
      current = await load(true, paths);
    });
  }

  // Mutate a private candidate. Readers and the permission recheck see only
  // the last committed tree, even while the writer is waiting for its lock.
  function write<T>(
    run: (draft: StagingBackend, tree: TreeState, journal: Journal, kept: Kept) => Promise<T>,
    paths?: readonly string[],
  ) {
    return locked(async () => {
      current = await load(false, paths);
      const { journal, kept } = current;
      const { bytes, ...state } = journal.tree;
      const tree: TreeState = { ...structuredClone(state), bytes: new Map(bytes) };
      const draft = createWorkingTree(current.initial, tree);
      const result = await run(draft, tree, journal, kept);
      // The lock excludes other Pragma writers. An outside editor can
      // still change an unrelated file while the journal is being written.
      current = await load(true);
      return result;
    });
  }

  async function withInputs<T>(
    sandboxId: string,
    authorize: () => undefined,
    run: (prepare: (content: Content) => Content) => Promise<T>,
  ) {
    const pending: ReturnType<Store["prepare"]>[] = [];
    try {
      return await run((content) => {
        if (typeof content === "string" || content instanceof Uint8Array) return content;
        authorize();
        check(current.journal.tree.versions.has(sandboxId), "unavailable", "Unknown sandbox");
        const input = store.prepare(sandboxId, content);
        pending.push(input);
        return input.file;
      });
    } finally {
      for (const input of pending) input.release();
    }
  }

  function mutate<T>(
    run: (draft: StagingBackend) => Promise<T>,
    authorize: () => undefined,
    paths?: readonly string[],
  ) {
    return write(async (draft, tree, journal, kept) => {
      const result = await run(draft);
      if (tree.sequence === journal.tree.sequence) return result;
      const state = [...tree.pending.values()].find((item) => item.version === tree.sequence);
      if (!state) {
        const after = contents(draft.kept(), tree);
        for (const step of planSteps(kept, after)) {
          verifyRoot();
          applyStep(spaceRoot, step, () => {
            const bytes = after.get(step.path);
            check(bytes, "storage", "Missing save input");
            return bytes;
          });
        }
        return result;
      }
      const { set } = state;
      const prior = journal.tree.pending.get(set.threadId);
      check(prior, "closed", "Unknown pending set");
      const op = state.operations[prior.operations.length];
      let event: JournalEvent;
      if (op) {
        for (const { path } of op.changes) assertSandboxPath(path);
        validateSandboxFiles(pendingFiles(tree, set.sandboxId));
        eachFile(op, (file) => {
          const installed = store.install(set.sandboxId, fileData(tree, file));
          check(installed === fileHash(file), "storage", "Unexpected version hash");
        });
        event = { kind: "change", operation: op };
      } else {
        const job = [...state.jobs.values()].find((item) => !prior.jobs.has(item.jobId));
        const settled = [...prior.jobs.keys()].find((id) => !state.jobs.has(id));
        if (job) assertSandboxPath(address(job.path, true));
        check(job || settled, "storage", "Unknown pending change");
        event = job ? { kind: "reserved", job } : { kind: "settled", jobId: settled as string };
      }
      onBoundary?.("prepared");
      authorize();
      append(journal, set, prior.version, event);
      onBoundary?.("committed");
      return result;
    }, paths).then((result) => {
      onBoundary?.("materialized");
      return result;
    });
  }

  await refresh();
  return {
    refresh,
    recoveries: () => structuredClone(current.journal.recovery().map(({ file }) => file)),
    pendingReview(threadId) {
      const state = current.journal.tree.pending.get(threadId);
      return state?.version ? current.backend.review(state.set) : undefined;
    },
    writeKept: ({ set, path, expected }, authorize, write) =>
      locked(async () => {
        current = await load(false);
        authorize();
        const holder = current.backend.owner(set.sandboxId, path);
        check(!holder || holder === set.threadId, "owned", "Another thread owns this path");
        check(!holder, "conflict", "This file has changes waiting for review");
        assertSandboxPath(path);
        const entry = current.backend.kept().stat(path, expected === undefined ? "as-spelled" : "literal");
        check(entry?.revision === expected, "conflict", "The file changed");
        try {
          return await write(entry?.kind === "file" ? fileHash(entry) : undefined);
        } finally {
          current = await load(false);
        }
      }),
    owner: (...args) => current.backend.owner(...args),
    thread: (...args) => current.backend.thread(...args),
    begin: (thread) => current.backend.begin(thread),
    kept: () => current.backend.kept(),
    working: (id) => current.backend.working(id),
    readVersion: (file) => current.backend.readVersion(file),
    review: (set) => current.backend.review(set),
    reviewView: (set) => current.backend.reviewView(set),
    stage: (call, changes, authorize, authorizationFiles) =>
      withInputs(call.set.sandboxId, authorize, (prepare) => {
        const inputs = changes.map((change) =>
          "content" in change ? { ...change, content: prepare(change.content) } : change,
        );
        const [change] = inputs;
        const paths =
          authorizationFiles && inputs.length === 1 && change.kind === "replace"
            ? [address(change.path, true), ...authorizationFiles, ...(change.needs ?? [])]
            : undefined;
        return mutate((draft) => draft.stage(call, inputs, authorize), authorize, paths);
      }),
    save: (id, path, expected, content) =>
      withInputs(
        id,
        () => undefined,
        (prepare) => {
          const input = prepare(content);
          return mutate(
            (draft) => draft.save(id, path, expected, input),
            () => undefined,
          );
        },
      ),
    savePicture: (picture, content, authorize) =>
      withInputs(
        picture.set.sandboxId,
        () => undefined,
        (prepare) => {
          const input = prepare(content);
          return mutate(
            (draft) => draft.savePicture(picture, input, authorize),
            () => authorize(picture.path),
          );
        },
      ),
    reserveJob: (job, authorize) => mutate((draft) => draft.reserveJob(job, authorize), authorize),
    settleJob: (job, content, authorize) =>
      withInputs(job.set.sandboxId, authorize, (prepare) => {
        const input = content === undefined ? undefined : prepare(content);
        return mutate((draft) => draft.settleJob(job, input, authorize), authorize);
      }),
    decide: (review, action, validate) =>
      write(async (draft, tree, journal, kept) => {
        const result = await draft.decide(review, action, validate);
        const { set, version } = review;
        const decisionId = randomUUID();
        if (action === "keep") {
          const planned = planSteps(kept, contents(draft.kept(), tree));
          preflightSteps(spaceRoot, planned);
          const steps = withPages(spaceRoot, planned, store, set.sandboxId);
          append(journal, set, version, { kind: "intent", decisionId, steps });
          onBoundary?.("intent");
          await keep(journal, { set, previous: version, decisionId, steps, completed: 0 });
        } else {
          append(journal, set, version, { kind: "discarded", decisionId, recovery: result.recovery });
          onBoundary?.("decided");
        }
        return result;
      }),
  };
}
