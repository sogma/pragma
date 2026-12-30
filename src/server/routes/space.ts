import path from "node:path";
import type { Context, Hono } from "hono";
import {
  convertsOlderFiles,
  findSpaceId,
  loadGlobalConfig,
  MAX_RECENT_SPACES,
  type PragmaGlobalConfig,
  rememberKnownSpace,
  saveGlobalConfig,
  showsAllFileTypes,
  spaceIdsByRecency,
} from "../../config/loadConfig.ts";
import { isFlowAgent } from "../../protocol/agentSetup.ts";
import { isSkillAddress, isUserSkillAddress } from "../../protocol/agentsAddress.ts";
import type {
  AddLibraryRequestBody,
  ClassRowsResponse,
  ContextPicksRequestBody,
  ContextPicksResponse,
  FileTypeSettings,
  FlowAppModeRequestBody,
  FolderEntry,
  FolderListingResponse,
  FrameFolderRequestBody,
  FrameFolderResponse,
  LayoutGroup,
  LayoutRequestBody,
  LayoutResponse,
  LayoutTab,
  LibraryAccessRequestBody,
  LibraryAssistantRequestBody,
  LibraryDescriptionRequestBody,
  LibraryEntry,
  LibraryLabelRequestBody,
  LibraryOffer,
  LocalSortRequestBody,
  OlderFilesSettings,
  RecentFlowsResponse,
  RootPathsResponse,
  SpaceChangesResponse,
  SpaceIdRequestBody,
  SpaceInfoResponse,
  SpaceLabelRequestBody,
  SpaceLibrariesResponse,
  SpaceListResponse,
  SpaceMigrationsResponse,
  SpaceRef,
  SpaceSearchResponse,
  SpaceSiteEntry,
  SpaceTrustRequestBody,
  SwitchSpaceRequestBody,
  TableColumnIdRequestBody,
  TableColumnIdResponse,
  TableLayoutRequestBody,
} from "../../protocol/api.ts";
import {
  CANVAS_MODES,
  CHANGES_HEADER,
  GALLERY_LAYOUTS,
  isCanvasMode,
  isCardMode,
  isEffortLevel,
  isGalleryLayout,
  isRecentEntry,
  readTabPlace,
  readTabViewport,
} from "../../protocol/api.ts";
import { columnIdOf } from "../../protocol/columnId.ts";
import { parseFlowFile } from "../../protocol/flowFile.ts";
import { parseSortChoice } from "../../protocol/folderSort.ts";
import { isHiddenPath } from "../../protocol/relativeReference.ts";
import { formatRootedPath, isLibraryPath } from "../../protocol/rootedPath.ts";
import { parseTableFile } from "../../protocol/tableFile.ts";
import {
  audioMediaTypeForPath,
  isCanvasFile,
  isFlowFile,
  isTableFile,
  isTableLayout,
  thumbnailKindForPath,
} from "../../protocol/types.ts";
import { canvasFacts } from "../canvasListing.ts";
import { classRows, folderRows, scopeFolderOf } from "../classRows.ts";
import { changeColumnIdInFlows } from "../columnIds.ts";
import { contentFiles } from "../contentFiles.ts";
import { contextPicksFor, readContext, rememberContextPicks } from "../contextMemory.ts";
import { entryDescription, entryExcerpt } from "../descriptions.ts";
import { EntryListFileError } from "../entryListFile.ts";
import { frameFolderFor, rememberFrameFolder } from "../frameFolders.ts";
import { clearSpaceGrants } from "../grants.ts";
import { noticeRevision } from "../history.ts";
import {
  type FolderState,
  readFoldedBookmarkGroups,
  readFolderState,
  readLayoutGroups,
  readLocalSorts,
  readZoomedFolder,
  updateZoomedFolder,
  writeFoldedBookmarkGroups,
  writeFolderState,
  writeLayoutGroups,
} from "../layout.ts";
import { isAccess, isAssistantAccess, libraryRows, readLibraries } from "../libraries.ts";
import { folderSortState, saveFlowAppMode, saveLocalSort, saveTableLayout } from "../localSorts.ts";
import { takeMigrationReports } from "../migrations/index.ts";
import { notePicture } from "../notePicture.ts";
import { recentFiles } from "../recentFiles.ts";
import { formatWithinRoot, isSpaceTarget, resolveRootedPath } from "../rootedFiles.ts";
import { listSites } from "../sites.ts";
import { skillFilePath } from "../skills.ts";
import { currentRevision } from "../spaceFiles.ts";
import {
  ASSISTANT_ABOVE_ACCESS,
  addOfferedLibrary,
  describeSpaceLibrary,
  libraryOffers,
  relabelSpaceLibrary,
  removeSpaceLibrary,
  setSpaceLibraryAccess,
  setSpaceLibraryAssistant,
  spaceLibrary,
  UnknownLibraryError,
  UnofferedLibraryError,
} from "../spaceLibraries.ts";
import { registeredSpaces, spaceRef } from "../spaceList.ts";
import { searchSpaceContent } from "../spaceSearch.ts";
import { forgetSpaceStorage } from "../spaceStorage.ts";
import { fileVersion } from "../thumbnailStore.ts";
import { buildTree, listRootPaths, spaceListing } from "../tree.ts";
import { userSkillsFolder } from "../userSkills.ts";
import { chatTurns } from "../workArea/chatProgress.ts";
import { withoutContentView } from "../workArea/contentView.ts";
import { editorSelection } from "../workArea/editorSandbox.ts";
import { WorkAreaError } from "../workArea/spaceFS.ts";
import { agentModels, type Incoming, type RouteContext } from "./shared.ts";
import { skillsShownVersion } from "./skills.ts";

const MAX_UI_SEARCH_MATCHES = 1000;

// Null tells the client the file is gone, and it empties the file's tabs. A
// file whose root is missing (a library's drive unmounted), or that can't be
// read, is left out instead: nothing is known about it.
async function fileRevisions(
  spaceRoot: string,
  paths: readonly string[],
  view: ReturnType<typeof editorSelection>,
): Promise<Record<string, string | null>> {
  const revisions: Record<string, string | null> = {};
  await Promise.all(
    paths.map(async (input) => {
      try {
        // A skill file open in a tab is followed as any file is. A user
        // skill's is gone once the setting is off, and keeps no versions.
        const user = isUserSkillAddress(input);
        if (user && userSkillsFolder() === undefined) {
          revisions[input] = null;
          return;
        }
        const resolved = isSkillAddress(input)
          ? { filePath: skillFilePath(spaceRoot, input), rootDir: user ? (userSkillsFolder() ?? "") : spaceRoot }
          : isLibraryPath(input)
            ? withoutContentView(() => resolveRootedPath(spaceRoot, input, "read"))
            : resolveRootedPath(spaceRoot, input, "read");
        const { filePath, rootDir } = resolved;
        const skill = isSkillAddress(input) && !user ? input : undefined;
        const held = "rooted" in resolved && resolved.rooted.root === "space" ? resolved.rooted.path : skill;
        const pending = held === undefined ? undefined : view?.revision(held);
        if (pending !== undefined) {
          revisions[input] = pending;
          return;
        }
        const revision = await withoutContentView(() => currentRevision(filePath));
        if (revision !== undefined) revisions[input] = revision;
        else if (contentFiles.exists(rootDir)) revisions[input] = null;
        // A followed file past every text this server last knew of it was
        // changed outside Pragma, and the text it replaced is kept.
        if (input in revisions && !user) noticeRevision(spaceRoot, filePath, revisions[input]);
      } catch {
        // see above
      }
    }),
  );
  return revisions;
}

export function mountSpaceRoutes(
  app: Hono,
  {
    spaceRoot,
    agentSetup,
    configuredModels,
    spaceSwitcher,
    ownMachine,
    thumbnails,
    canvasCopies,
    waveforms,
    changes,
    editorSandbox,
    claudeCode,
    codex,
    antigravity,
  }: RouteContext,
): void {
  // A target serving other devices serves one space (docs/architecture.md's
  // Runtime and hosting section), so the rest of the registry is unknown to
  // it: no route here lists, switches to or changes another space, the
  // desktop app's among them when the service shares that account. A lookup
  // rather than a filtered config: these routes save the config they read.
  const knownSpace = (config: PragmaGlobalConfig, id: string | undefined) =>
    id !== undefined && (ownMachine || id === findSpaceId(config, spaceRoot)) ? config.spaces?.[id] : undefined;

  app.all("/api/space/info", (c) => {
    const config = loadGlobalConfig();
    const id = findSpaceId(config, spaceRoot);
    return c.json<SpaceInfoResponse>({
      name: path.basename(spaceRoot),
      label: id ? config.spaces?.[id]?.label : undefined,
      path: spaceRoot,
    });
  });

  app.all("/api/space/migrations", (c) => {
    if (c.req.method !== "POST") return c.body(null, 405);
    return c.json<SpaceMigrationsResponse>({ reports: takeMigrationReports(spaceRoot) });
  });

  // Every registered space (Manage Spaces) and the switcher's short list in
  // one read, so the two agree about which space is open. The short list
  // fills past the recents with spaces never opened, so "More…" appears only
  // when the registry outgrows it. `current` comes from the live spaceRoot,
  // not config, which may be stale.
  app.all("/api/space/list", (c) => {
    const config = loadGlobalConfig();
    const spaces = config.spaces ?? {};
    const isRef = (ref: SpaceRef | undefined): ref is SpaceRef => ref !== undefined;
    const currentId = findSpaceId(config, spaceRoot);
    return c.json<SpaceListResponse>({
      current: {
        id: currentId,
        path: spaceRoot,
        name: path.basename(spaceRoot),
        label: currentId ? spaces[currentId]?.label : undefined,
        trusted: currentId ? spaces[currentId]?.trusted : undefined,
      },
      spaces: registeredSpaces(config).filter((ref) => knownSpace(config, ref.id)),
      recent: spaceIdsByRecency(config)
        .filter((id) => knownSpace(config, id))
        .slice(0, MAX_RECENT_SPACES)
        .map((id) => spaceRef(config, id))
        .filter(isRef),
    });
  });

  // Switches the live space, only ever to a registered path, never an
  // arbitrary one a request names. A target serving other devices refuses
  // outright, since it serves one space.
  app.all("/api/space/switch", async (c) => {
    if (c.req.method !== "POST") return c.body(null, 405);
    if (!spaceSwitcher || !ownMachine) return c.text("Space switching is not available in this mode", 501);

    const body = (await c.req.json()) as SwitchSpaceRequestBody;

    // Validated against the permanent registry, not the capped recents: a
    // space that aged off recents is still known, and narrowing this would
    // break switching to it — with "loosen the guard" as the tempting fix.
    // See docs/architecture.md's Space identity and state ownership section.
    //
    // The registry call *is* the guard: it refuses to register a path it
    // doesn't already know, so this route cannot mint an id for whatever a
    // request names.
    const registered = rememberKnownSpace(loadGlobalConfig(), body.path);
    if (!registered) return c.text("Not a known space", 400);

    saveGlobalConfig(registered);
    const response = c.body(null, 204);
    spaceSwitcher.switchTo(body.path);
    return response;
  });

  // Renames a space's display label. Never touches its id — approvals are
  // keyed by that, so a rename must not orphan them. Safe on every target:
  // this takes an id already in the registry and a string, never a path.
  app.all("/api/space/label", async (c) => {
    if (c.req.method !== "POST") return c.body(null, 405);

    const body = (await c.req.json()) as SpaceLabelRequestBody;
    const config = loadGlobalConfig();
    const record = knownSpace(config, body.id);
    if (!record) return c.text("Not a known space", 400);

    const label = body.label.trim();
    saveGlobalConfig({
      ...config,
      // An empty label clears it, falling back to the folder name, rather
      // than storing "" as a name nothing would render.
      spaces: { ...config.spaces, [body.id]: { ...record, label: label || undefined } },
    });
    return c.body(null, 204);
  });

  // Records whether git may run in a space. Takes an id and a boolean, never
  // a path, so it is safe on every target as /api/space/label is. Declining
  // is recorded too, so the user is asked once rather than on every open.
  app.all("/api/space/trust", async (c) => {
    if (c.req.method !== "POST") return c.body(null, 405);

    const body = (await c.req.json()) as Incoming<SpaceTrustRequestBody>;
    if (typeof body.id !== "string" || typeof body.trusted !== "boolean") {
      return c.text("Expected a space id and a boolean", 400);
    }
    const config = loadGlobalConfig();
    const record = knownSpace(config, body.id);
    if (!record) return c.text("Not a known space", 400);

    saveGlobalConfig({ ...config, spaces: { ...config.spaces, [body.id]: { ...record, trusted: body.trusted } } });
    return c.body(null, 204);
  });

  // Clears every approval recorded for a space. The only way to revoke a
  // whole space's grants at once, and possible at all because grants are
  // keyed by space id — see docs/architecture.md's Space identity and state ownership section.
  app.all("/api/space/grants/reset", async (c) => {
    if (c.req.method !== "POST") return c.body(null, 405);

    const body = (await c.req.json()) as SpaceIdRequestBody;
    if (!knownSpace(loadGlobalConfig(), body.id)) return c.text("Not a known space", 400);
    await clearSpaceGrants(body.id);
    return c.body(null, 204);
  });

  // Drops a space from the registry. Never touches the folder — only what
  // pragma remembers about it. All of that goes, API tokens included:
  // re-adding the same folder later mints a *new* id, so anything left
  // behind would be unreachable forever rather than waiting to be reused.
  //
  // Refuses the space being served, which would leave this process serving
  // something the registry no longer knows, and its grants unwritable.
  app.all("/api/space/forget", async (c) => {
    if (c.req.method !== "POST") return c.body(null, 405);

    const body = (await c.req.json()) as SpaceIdRequestBody;
    const config = loadGlobalConfig();
    if (!knownSpace(config, body.id)) return c.text("Not a known space", 400);
    if (body.id === findSpaceId(config, spaceRoot)) return c.text("Cannot forget the current space", 400);

    await forgetSpaceStorage(body.id, () => {
      const latest = loadGlobalConfig();
      const space = knownSpace(latest, body.id);
      if (!space || space.path !== config.spaces?.[body.id]?.path || body.id === findSpaceId(latest, spaceRoot)) {
        throw new WorkAreaError("conflict", "The space registration changed");
      }
      const spaces = { ...latest.spaces };
      delete spaces[body.id];
      saveGlobalConfig({
        ...latest,
        spaces,
        recentSpaceIds: (latest.recentSpaceIds ?? []).filter((entry) => entry !== body.id),
        ...(latest.apiTokens && { apiTokens: latest.apiTokens.filter((token) => token.spaceId !== body.id) }),
      });
    });
    return c.body(null, 204);
  });

  // Install-global, not per space, like the trash setting: every browser on
  // the host lists the same files, and so does the assistant.
  app.all("/api/file-type-settings", async (c) => {
    if (c.req.method === "GET") {
      return c.json<FileTypeSettings>({ showAllFileTypes: showsAllFileTypes(loadGlobalConfig()) });
    }
    if (c.req.method !== "POST") return c.body(null, 405);
    const { showAllFileTypes } = (await c.req.json()) as Partial<FileTypeSettings>;
    if (typeof showAllFileTypes !== "boolean") return c.text("showAllFileTypes must be true or false", 400);
    saveGlobalConfig({ ...loadGlobalConfig(), showAllFileTypes: showAllFileTypes ? true : undefined });
    return c.body(null, 204);
  });

  // Install-global too, since it is read before any window opens.
  app.all("/api/older-files-settings", async (c) => {
    if (c.req.method === "GET") {
      return c.json<OlderFilesSettings>({ convertOlderFiles: convertsOlderFiles(loadGlobalConfig()) });
    }
    if (c.req.method !== "POST") return c.body(null, 405);
    const { convertOlderFiles } = (await c.req.json()) as Partial<OlderFilesSettings>;
    if (typeof convertOlderFiles !== "boolean") return c.text("convertOlderFiles must be true or false", 400);
    saveGlobalConfig({ ...loadGlobalConfig(), convertOlderFiles: convertOlderFiles ? undefined : false });
    return c.body(null, 204);
  });

  // Each folder in its own order. A sort picked on this install is its
  // gallery's alone: the tree follows it once Set as default makes it the
  // folder's own.
  app.all("/api/space/tree", async (c) => {
    const version = changes.version(spaceRoot);
    c.header(CHANGES_HEADER, editorSelection(c)?.stamp(version) ?? version);
    return c.json(await buildTree(spaceRoot, spaceRoot, "space", spaceListing()));
  });

  app.all("/api/space/paths", async (c) => {
    if (c.req.method !== "GET") return c.body(null, 405);
    const version = changes.version(spaceRoot);
    c.header(CHANGES_HEADER, editorSelection(c)?.stamp(version) ?? version);
    return c.json<RootPathsResponse>(await listRootPaths(spaceRoot));
  });

  app.all("/api/space/search", async (c) => {
    const response = await searchSpaceContent(spaceRoot, c.req.query("q") ?? "", {
      dir: c.req.query("dir") || undefined,
      maxMatches: MAX_UI_SEARCH_MATCHES,
      signal: c.req.raw.signal,
    });
    return c.json<SpaceSearchResponse>(response);
  });

  app.all("/api/space/sites", async (c) => {
    if (c.req.method !== "GET") return c.body(null, 405);
    const sites = await listSites(spaceRoot, spaceRoot);
    return c.json<SpaceSiteEntry[]>(sites);
  });

  // A refusal from the space's libraries, as the status that says why.
  const libraryRefusal = (c: Context, error: unknown) => {
    const message = error instanceof Error ? error.message : "Internal error";
    if (error instanceof UnknownLibraryError || error instanceof UnofferedLibraryError) return c.text(message, 404);
    if (error instanceof EntryListFileError) return c.text(message, 409);
    return c.text(message, 500);
  };

  // Other spaces' folders stay on this computer: the remote-access target
  // offers only those its user listed for every space.
  const offering = { otherSpaces: ownMachine };

  // The Libraries panel's list, and adding a library from an offer. No route
  // takes a folder: picking or locating one names a filesystem path, which
  // the remote-access target must never accept (docs/architecture.md's
  // Document writes and reference integrity).
  app.all("/api/space/libraries", async (c) => {
    if (c.req.method === "POST") {
      const body = (await c.req.json().catch(() => ({}))) as Incoming<AddLibraryRequestBody>;
      if (typeof body.id !== "string" || (body.space !== undefined && typeof body.space !== "string")) {
        return c.text("Expected an offer's id, and its space's when it has one", 400);
      }
      try {
        return c.json<LibraryEntry>(await addOfferedLibrary(spaceRoot, body, offering), 201);
      } catch (error) {
        return libraryRefusal(c, error);
      }
    }
    // A write arriving at the listing has to be refused outright rather than
    // silently answered with it.
    if (c.req.method !== "GET") return c.body(null, 405);

    // An unreachable root is a state, not an error: the row still lists,
    // so its ⋮ menu and Locate stay reachable.
    return c.json<SpaceLibrariesResponse>(libraryRows(spaceRoot));
  });

  app.all("/api/space/library-offers", (c) => {
    if (c.req.method !== "GET") return c.body(null, 405);
    return c.json<LibraryOffer[]>(libraryOffers(spaceRoot, offering));
  });

  // One library's tree. `:id` is looked up among the space's libraries
  // rather than taking a path, so this only walks a root a user located.
  // Read-only: a write into a library goes through the rooted resolver like
  // every other write, and is refused there unless the entry is read-write.
  //
  // `dir` walks from one of its folders instead, its paths still relative
  // to the library's root: with `depth=1`, one folder's own entries, which
  // is how the Libraries panel lists a library a folder at a time.
  app.all("/api/space/libraries/:id/tree", async (c) => {
    if (c.req.method !== "GET") return c.body(null, 405);

    try {
      const id = c.req.param("id");
      const library = readLibraries(spaceRoot).find((entry) => entry.id === id);
      if (!library) return c.text("Unknown library", 404);
      const rawDepth = c.req.query("depth");
      const depth = rawDepth === undefined ? Number.POSITIVE_INFINITY : Number(rawDepth);
      if (!Number.isInteger(depth) && depth !== Number.POSITIVE_INFINITY) return c.text("Invalid depth", 400);
      if (depth < 1) return c.text("Invalid depth", 400);
      const dir = c.req.query("dir") ?? "";
      // The tree never lists a dot entry, so it never walks into one.
      if (isHiddenPath(dir)) return c.text("Not a listed folder", 404);
      const folder =
        dir === ""
          ? library.path
          : resolveRootedPath(spaceRoot, formatRootedPath({ root: { library: id }, path: dir }), "read").filePath;
      c.header(CHANGES_HEADER, changes.version(library.path));
      const keepEmpty = library.access === "read-write";
      // By name: a library keeps no order, and a sort picked here is its
      // gallery's alone.
      return c.json(await buildTree(folder, library.path, "library", { keepEmpty, depth }));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOTDIR") return c.text("Not a folder", 400);
      throw error;
    }
  });

  app.all("/api/space/libraries/:id/paths", async (c) => {
    if (c.req.method !== "GET") return c.body(null, 405);
    const library = readLibraries(spaceRoot).find((entry) => entry.id === c.req.param("id"));
    if (!library) return c.text("Unknown library", 404);
    c.header(CHANGES_HEADER, changes.version(library.path));
    return c.json<RootPathsResponse>(await listRootPaths(library.path));
  });

  // Each tree's version (changeFeeds.ts): the space's always, a library's
  // when one is named, and the skills' when asked for, which is read from
  // their files at each ask. Asking is what keeps a tree followed, so a
  // client asks on a short interval while it is in view.
  app.all("/api/space/changes", async (c) => {
    if (c.req.method !== "GET") return c.body(null, 405);

    const view = editorSelection(c);
    const version = changes.version(spaceRoot);
    const config = loadGlobalConfig();
    const response: SpaceChangesResponse = {
      space: view?.stamp(version) ?? version,
      textDefault: config.defaultTextModel ?? null,
      textDefaultEffort: isEffortLevel(config.defaultTextEffort) ? config.defaultTextEffort : null,
      ...(agentSetup && { agentSetup: true }),
      sandbox: view?.sandbox,
      reviews: view?.reviews(),
    };
    const id = c.req.query("library");
    if (id !== undefined) {
      const library = readLibraries(spaceRoot).find((entry) => entry.id === id);
      if (!library) return c.text("Unknown library", 404);
      response.library = changes.version(library.path);
    }
    const files = c.req.queries("file");
    if (files) response.files = await fileRevisions(spaceRoot, files, view);
    if (c.req.query("skills") !== undefined) response.skills = await skillsShownVersion(spaceRoot);
    const expired: NonNullable<SpaceChangesResponse["expiredAgents"]> = [];
    if (editorSandbox && claudeCode?.available(spaceRoot, editorSandbox)) {
      if (claudeCode.subscription) {
        response.claudeSubscription = true;
        if (claudeCode.completeText) response.flowAgents = ["claude-subscription"];
      } else response.claudeCode = true;
      const models = agentModels(claudeCode);
      if (models) response.agentModels = { [claudeCode.subscription ? "claude-subscription" : "claude-code"]: models };
    } else if (claudeCode?.expired?.()) expired.push("claude-subscription");
    for (const [agent, host] of [
      ["codex", codex],
      ["antigravity", antigravity],
    ] as const) {
      if (editorSandbox && host?.available(spaceRoot, editorSandbox)) {
        response[agent] = true;
        if (isFlowAgent(agent) && host.completeText) response.flowAgents = [...(response.flowAgents ?? []), agent];
        const models = agentModels(host);
        if (models) response.agentModels = { ...response.agentModels, [agent]: models };
      } else if (host?.expired?.()) expired.push(agent);
    }
    if (expired.length) response.expiredAgents = expired;
    const includeAcp = !!(response.claudeCode || response.claudeSubscription || response.codex || response.antigravity);
    if (includeAcp) response.agentSpace = editorSandbox?.spaceId;
    if (configuredModels) {
      for (const agent of ["claude-subscription", "codex", "antigravity"] as const) {
        if (response[agent === "claude-subscription" ? "claudeSubscription" : agent] || expired.includes(agent))
          continue;
        const models = configuredModels(agent);
        if (!models) continue;
        response.agentSpace ??= findSpaceId(config, spaceRoot);
        response.pendingAgents ??= [];
        response.pendingAgents.push(agent);
        response.agentModels ??= {};
        response.agentModels[agent] = models;
      }
    }
    const turns = chatTurns(spaceRoot, editorSandbox, includeAcp);
    if (includeAcp || turns.length) response.turns = turns;
    return c.json(response);
  });

  // A Class's rows, for its view: a read, in any root. With `dir` instead,
  // that folder's own rows, for a Class made there to take its fields from.
  app.all("/api/space/class", async (c) => {
    if (c.req.method !== "GET") return c.body(null, 405);

    const dir = c.req.query("dir");
    if (dir !== undefined) {
      const folder = resolveRootedPath(spaceRoot, dir, "read");
      if (!(await contentFiles.stat(folder.filePath)).isDirectory()) return c.text("Not a folder", 400);
      const own = formatRootedPath(folder.rooted);
      const rows = await folderRows(spaceRoot, [{ folder: own, subfolders: false }], scopeFolderOf(spaceRoot, own));
      return c.json<ClassRowsResponse>({ rows });
    }
    const target = c.req.query("path");
    if (target === undefined) return c.text("Missing path query parameter", 400);
    return c.json<ClassRowsResponse>({ rows: await classRows(spaceRoot, target) });
  });

  // One folder's own entries, in the space or a library, for the gallery.
  // A read: a read-only library lists here the same as a writable one.
  app.all("/api/space/folder", async (c) => {
    if (c.req.method !== "GET") return c.body(null, 405);

    try {
      const target = c.req.query("path");
      if (target === undefined) return c.text("Missing path query parameter", 400);
      const resolved = resolveRootedPath(spaceRoot, target, "read");
      const treeRoot = isSpaceTarget(resolved) ? "space" : "library";
      const listing = treeRoot === "space" ? spaceListing() : {};
      const sorts = await readLocalSorts(spaceRoot);
      const stored = sorts[formatWithinRoot(resolved, resolved.filePath)];
      const state = await folderSortState(resolved.filePath, treeRoot, stored, listing);
      const entries = await Promise.all(
        state.shown.map(async ({ name, type, stats }): Promise<FolderEntry> => {
          const file = contentFiles.path(resolved.filePath, name);
          const version = fileVersion(stats);
          const thumbnailed = type === "file" && thumbnailKindForPath(name) !== undefined;
          const facts = thumbnailed ? await thumbnails.facts({ root: resolved.rootDir, file, version }) : undefined;
          const sound =
            type === "file" && audioMediaTypeForPath(name)
              ? await waveforms.facts({ root: resolved.rootDir, file, version })
              : undefined;
          const description = entryDescription(resolved.filePath, name, type);
          const excerpt = entryExcerpt(resolved.filePath, name, type);
          const picture =
            type === "file"
              ? await notePicture(spaceRoot, formatWithinRoot(resolved, file), file, thumbnails)
              : undefined;
          const canvas =
            type === "file" && isCanvasFile(name)
              ? await canvasFacts(
                  spaceRoot,
                  formatWithinRoot(resolved, file),
                  { rootDir: resolved.rootDir, file },
                  canvasCopies,
                )
              : undefined;
          const listed = facts && {
            width: facts.width,
            height: facts.height,
            ...(facts.duration === undefined ? {} : { duration: facts.duration }),
            ...(facts.clip ? { clip: facts.clip } : {}),
            ...(facts.picture ? { picture: facts.picture } : {}),
          };
          return {
            name,
            path: formatWithinRoot(resolved, file),
            type,
            size: type === "file" ? stats.size : 0,
            modified: stats.mtime.toISOString(),
            version,
            thumbnail: facts !== undefined && facts.thumbnail !== false,
            ...listed,
            ...(sound ? { waveform: sound.waveform === false ? "none" : "held", audio: sound.audio } : {}),
            ...(description ? { description } : {}),
            ...(excerpt ? { excerpt } : {}),
            ...(picture ? { notePicture: picture } : {}),
            ...canvas,
          };
        }),
      );
      const order = { default: state.fallback, ...(state.local ? { local: state.local } : {}) };
      return c.json<FolderListingResponse>({ entries, order });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOTDIR") return c.text("Not a folder", 400);
      throw error;
    }
  });

  // The space's Flows edited last, for the Flows app's list.
  app.get("/api/space/recent-flows", async (c) => {
    const flows = (await recentFiles(spaceRoot, isFlowFile)).map(({ path, stats }) => ({
      path,
      modified: stats.mtime.toISOString(),
      version: fileVersion(stats),
    }));
    return c.json<RecentFlowsResponse>({ flows });
  });

  // Sets one library's access. Takes an id the space declares and one of
  // two words, never a path, so it is safe on every target — the footing
  // /api/space/label stands on. Widening is a user's choice per library:
  // locating one records read-only, and nothing derives read-write from the
  // folder.
  app.all("/api/space/libraries/:id/access", async (c) => {
    if (c.req.method !== "POST") return c.body(null, 405);

    try {
      const id = c.req.param("id");
      const row = spaceLibrary(spaceRoot, id);
      const body = (await c.req.json()) as Incoming<LibraryAccessRequestBody>;
      if (!isAccess(body.access)) return c.text("Not a library access", 400);
      if (row.path === undefined) return c.text("Locate this library on this computer first", 409);
      setSpaceLibraryAccess(spaceRoot, id, body.access);
      return c.body(null, 204);
    } catch (error) {
      return libraryRefusal(c, error);
    }
  });

  // Sets what the assistant may do in one library, as the access route sets
  // what Pragma may: an id and one of three words, never a path. A library
  // starts at none, and the assistant never gets more than the library allows.
  app.all("/api/space/libraries/:id/assistant", async (c) => {
    if (c.req.method !== "POST") return c.body(null, 405);

    try {
      const id = c.req.param("id");
      const row = spaceLibrary(spaceRoot, id);
      const body = (await c.req.json()) as Incoming<LibraryAssistantRequestBody>;
      if (!isAssistantAccess(body.assistant)) return c.text("Not an assistant access", 400);
      if (row.path === undefined) return c.text("Locate this library on this computer first", 409);
      if (body.assistant === "read-write" && row.access !== "read-write") return c.text(ASSISTANT_ABOVE_ACCESS, 409);
      setSpaceLibraryAssistant(spaceRoot, id, body.assistant);
      return c.body(null, 204);
    } catch (error) {
      return libraryRefusal(c, error);
    }
  });

  // Renames a library for display, in the space's `_libraries.json`. An id
  // and a string, never a path, so it is safe on every target as
  // /api/space/label is; the id every reference was written against stays,
  // and so does the folder.
  app.all("/api/space/libraries/:id/label", async (c) => {
    if (c.req.method !== "POST") return c.body(null, 405);

    try {
      const id = c.req.param("id");
      spaceLibrary(spaceRoot, id);
      const body = (await c.req.json()) as Incoming<LibraryLabelRequestBody>;
      if (typeof body.label !== "string") return c.text("Expected a label", 400);
      await relabelSpaceLibrary(spaceRoot, id, body.label);
      return c.body(null, 204);
    } catch (error) {
      return libraryRefusal(c, error);
    }
  });

  // Gives a library a description in the space's `_libraries.json`, or takes
  // it away when blank. An id and a string, never a path, as the label is.
  app.all("/api/space/libraries/:id/description", async (c) => {
    if (c.req.method !== "POST") return c.body(null, 405);

    try {
      const id = c.req.param("id");
      spaceLibrary(spaceRoot, id);
      const body = (await c.req.json()) as Incoming<LibraryDescriptionRequestBody>;
      if (typeof body.description !== "string") return c.text("Expected a description", 400);
      await describeSpaceLibrary(spaceRoot, id, body.description);
      return c.body(null, 204);
    } catch (error) {
      return libraryRefusal(c, error);
    }
  });

  // Takes a library out of the space. Never touches the folder — it is
  // someone's photo archive or a sibling repo, and pragma only ever read
  // from it. Every `lib:<id>/…` reference already written stops resolving,
  // which is what the panel's confirmation warns about.
  app.all("/api/space/libraries/:id", async (c) => {
    if (c.req.method !== "DELETE") return c.body(null, 405);

    try {
      await removeSpaceLibrary(spaceRoot, c.req.param("id"));
      return c.body(null, 204);
    } catch (error) {
      return libraryRefusal(c, error);
    }
  });

  const LAYOUT_TAB_KINDS = new Set([
    "document",
    "gallery",
    "image",
    "video",
    "audio",
    "pdf",
    "lut",
    "table",
    "class",
    "flow",
    "canvas",
    "applet",
    "applet-source",
    "skill",
    "empty",
  ]);

  function isValidLayoutTab(entry: unknown): entry is LayoutTab {
    if (!entry || typeof entry !== "object") return false;
    const {
      kind,
      path: tabPath,
      place,
      viewport,
    } = entry as { kind?: unknown; path?: unknown; place?: unknown; viewport?: unknown };
    if (typeof kind !== "string" || !LAYOUT_TAB_KINDS.has(kind)) return false;
    if (place !== undefined && readTabPlace(place) === undefined) return false;
    if (viewport !== undefined && readTabViewport(viewport) === undefined) return false;
    if (kind === "empty") return tabPath === undefined;
    return typeof tabPath === "string";
  }

  function isValidLayoutGroup(entry: unknown): entry is LayoutGroup {
    if (!entry || typeof entry !== "object") return false;
    const { tabs, activeTabIndex, readingView, sourceMode } = entry as {
      tabs?: unknown;
      activeTabIndex?: unknown;
      readingView?: unknown;
      sourceMode?: unknown;
    };
    return (
      Array.isArray(tabs) &&
      tabs.every(isValidLayoutTab) &&
      typeof activeTabIndex === "number" &&
      (readingView === undefined || typeof readingView === "boolean") &&
      (sourceMode === undefined || typeof sourceMode === "boolean")
    );
  }

  // Only the Space tree zooms, so a library's folder is refused.
  async function isSpaceFolder(folder: string): Promise<boolean> {
    try {
      const resolved = resolveRootedPath(spaceRoot, folder, "read");
      return isSpaceTarget(resolved) && (await contentFiles.stat(resolved.filePath)).isDirectory();
    } catch {
      return false;
    }
  }

  app.all("/api/space/layout", async (c) => {
    if (c.req.method === "GET") {
      const zoomedFolder = await readZoomedFolder(spaceRoot);
      return c.json<LayoutResponse>({
        ...(await readFolderState(spaceRoot)),
        foldedBookmarkGroups: await readFoldedBookmarkGroups(spaceRoot),
        ...(zoomedFolder ? { zoomedFolder } : {}),
        ...(await readLayoutGroups(spaceRoot)),
      });
    }

    if (c.req.method !== "POST") return c.body(null, 405);

    const body = (await c.req.json()) as Incoming<LayoutRequestBody>;

    const zoomed = body.zoomedFolder;
    if (zoomed !== undefined && (typeof zoomed !== "string" || (zoomed !== "" && !(await isSpaceFolder(zoomed))))) {
      return c.text('zoomedFolder must be a folder in the space, or "" for the whole space', 400);
    }
    if (typeof zoomed === "string") await updateZoomedFolder(spaceRoot, () => zoomed);

    const folders: Partial<FolderState> = {};
    for (const key of ["collapsedFolders", "expandedFolders"] as const) {
      const value = body[key];
      if (value === undefined) continue;
      if (!Array.isArray(value) || !value.every((entry) => typeof entry === "string")) {
        return c.text(`${key} must be an array of strings`, 400);
      }
      folders[key] = value;
    }
    if (Object.keys(folders).length > 0) await writeFolderState(spaceRoot, folders);

    const folded = body.foldedBookmarkGroups;
    if (folded !== undefined) {
      const isNames = (names: unknown) =>
        Array.isArray(names) && names.length > 0 && names.every((name) => typeof name === "string");
      if (!Array.isArray(folded) || !folded.every(isNames)) {
        return c.text("foldedBookmarkGroups must be an array of groups, each an array of its names", 400);
      }
      await writeFoldedBookmarkGroups(spaceRoot, folded as string[][]);
    }

    if (body.groups !== undefined) {
      if (
        !Array.isArray(body.groups) ||
        !body.groups.every(isValidLayoutGroup) ||
        (body.focusedGroup !== undefined && typeof body.focusedGroup !== "number")
      ) {
        return c.text(
          "groups must be an array of {tabs, activeTabIndex, readingView?, sourceMode?}, each tab a {kind, path, place?}, readingView and sourceMode booleans, and focusedGroup a number",
          400,
        );
      }
      const { recent } = body;
      if (recent !== undefined && !(Array.isArray(recent) && recent.every(isRecentEntry))) {
        return c.text('recent must be an array of {path, type, openedAt}, type "file" or "directory"', 400);
      }
      await writeLayoutGroups(spaceRoot, {
        groups: body.groups,
        focusedGroup: typeof body.focusedGroup === "number" ? body.focusedGroup : 0,
        ...(recent && { recent }),
      });
    }

    return c.body(null, 204);
  });

  // One folder's sort on this install, in the space or any library: host
  // state, so a read-only library takes one too, and nothing in the folder
  // changes.
  app.all("/api/space/local-sort", async (c) => {
    if (c.req.method !== "POST") return c.body(null, 405);

    const body = (await c.req.json()) as Incoming<LocalSortRequestBody>;
    const sort = body.sort === null ? undefined : parseSortChoice(body.sort);
    const arrangement =
      body.arrangement === undefined || body.arrangement === null
        ? body.arrangement
        : Array.isArray(body.arrangement) && body.arrangement.every((name) => typeof name === "string")
          ? (body.arrangement as string[])
          : false;
    if (typeof body.dir !== "string") return c.text("dir must be a folder path", 400);
    if (body.sort !== null && !sort) return c.text("sort must be null or a sort", 400);
    if (arrangement === false) return c.text("arrangement must be an array of names", 400);
    const resolved = resolveRootedPath(spaceRoot, body.dir, "read");
    if (!(await contentFiles.stat(resolved.filePath)).isDirectory()) return c.text("Not a folder", 400);
    const key = formatWithinRoot(resolved, resolved.filePath);
    const treeRoot = isSpaceTarget(resolved) ? "space" : "library";
    const listing = treeRoot === "space" ? spaceListing() : {};
    await saveLocalSort(spaceRoot, key, resolved.filePath, treeRoot, { sort, arrangement }, listing);
    return c.body(null, 204);
  });

  // How a Table draws its rows on this install, the same host state, so a
  // read-only library's Table takes one too. The file is read only for the
  // layout it names itself, which keeps nothing.
  app.all("/api/space/table-layout", async (c) => {
    if (c.req.method !== "POST") return c.body(null, 405);

    const body = (await c.req.json()) as Incoming<TableLayoutRequestBody>;
    if (typeof body.path !== "string" || !isTableFile(body.path)) return c.text("path must be a Table", 400);
    if (!isTableLayout(body.layout)) return c.text('layout must be "list" or "cards"', 400);
    const resolved = resolveRootedPath(spaceRoot, body.path, "read");
    if (!(await contentFiles.stat(resolved.filePath)).isFile()) return c.text("Not a Table", 400);
    const own = parseTableFile(await contentFiles.readText(resolved.filePath))?.layout ?? "list";
    await saveTableLayout(spaceRoot, formatWithinRoot(resolved, resolved.filePath), body.layout, own);
    return c.body(null, 204);
  });

  // A Table column's new id, in the Flows naming the column, before the
  // Table's own save changes it there. Only a space's Table: a library is
  // read-only, and its Flows are no part of the space's bookkeeping.
  app.all("/api/space/table-column-id", async (c) => {
    if (c.req.method !== "POST") return c.body(null, 405);

    const body = (await c.req.json()) as Incoming<TableColumnIdRequestBody>;
    if (typeof body.path !== "string" || !isTableFile(body.path)) return c.text("path must be a Table", 400);
    if (typeof body.from !== "string" || body.from === "") return c.text("from must be a column id", 400);
    if (typeof body.to !== "string" || body.to === "" || columnIdOf(body.to) !== body.to) {
      return c.text("to must be a column id: lowercase letters, digits and underscores", 400);
    }
    const resolved = resolveRootedPath(spaceRoot, body.path, "write");
    if (!isSpaceTarget(resolved)) return c.text("path must be a Table in the space", 400);
    const tablePath = formatWithinRoot(resolved, resolved.filePath);
    const { from, to } = body;
    const flows = await changeColumnIdInFlows(spaceRoot, tablePath, from, to, body.apply === true, editorSandbox);
    return c.json<TableColumnIdResponse>({ flows });
  });

  // Whether a Flow shows App mode on this install, the same host state, so a
  // read-only library's Flow takes one too. The file is read only for the
  // view it opens in itself, which keeps nothing.
  app.all("/api/space/flow-app-mode", async (c) => {
    if (c.req.method !== "POST") return c.body(null, 405);

    const body = (await c.req.json()) as Incoming<FlowAppModeRequestBody>;
    if (typeof body.path !== "string" || !isFlowFile(body.path)) return c.text("path must be a Flow", 400);
    if (typeof body.appMode !== "boolean") return c.text("appMode must be true or false", 400);
    const resolved = resolveRootedPath(spaceRoot, body.path, "read");
    if (!(await contentFiles.stat(resolved.filePath)).isFile()) return c.text("Not a Flow", 400);
    const own = parseFlowFile(await contentFiles.readText(resolved.filePath))?.graph.appModeActive === true;
    await saveFlowAppMode(spaceRoot, formatWithinRoot(resolved, resolved.filePath), body.appMode, own);
    return c.body(null, 204);
  });

  // Where a frame of a clip saves by default, and the folder one was saved
  // to, remembered for the context it was seen in: host state, so a frame of
  // a read-only library's clip takes one too. A context naming no folder,
  // one deleted since, has nothing remembered.
  app.all("/api/space/frame-folder", async (c) => {
    if (c.req.method === "GET") {
      const clip = c.req.query("clip");
      if (!clip) return c.text("clip must be a file path", 400);
      const resolved = resolveRootedPath(spaceRoot, clip, "read");
      const context = await readContext(spaceRoot, c.req.query("context"));
      const folder = await frameFolderFor(spaceRoot, formatWithinRoot(resolved, resolved.filePath), context);
      return c.json<FrameFolderResponse>({ folder });
    }

    if (c.req.method !== "POST") return c.body(null, 405);

    const body = (await c.req.json()) as Incoming<FrameFolderRequestBody>;
    const context = await readContext(spaceRoot, body.context);
    if (context === undefined) return c.text(CONTEXT_REFUSAL, 400);
    if (typeof body.folder !== "string") return c.text("folder must be a folder path", 400);
    const folder = resolveRootedPath(spaceRoot, body.folder, "write");
    if (!(await contentFiles.stat(folder.filePath)).isDirectory()) return c.text("Not a folder", 400);
    await rememberFrameFolder(spaceRoot, context, formatWithinRoot(folder, folder.filePath));
    return c.body(null, 204);
  });

  // The guides and look a context's media show on this install, its row
  // cards' mode, its galleries' layout, its new canvases' mode, the model and
  // effort its threads run on, and a change to any of them. The guides and
  // look are kept as the client sent them, which reads what it doesn't know as
  // none; the cap keeps a stray body out of the layout.
  app.all("/api/space/context-picks", async (c) => {
    if (c.req.method === "GET") {
      const asked = c.req.query("context");
      if (asked === undefined) return c.text(CONTEXT_REFUSAL, 400);
      const context = await readContext(spaceRoot, asked);
      const view: ContextPicksResponse =
        context === undefined
          ? {
              guides: null,
              look: null,
              cardMode: null,
              galleryLayout: null,
              canvasMode: null,
              chatModel: null,
              chatEffort: null,
            }
          : await contextPicksFor(spaceRoot, context);
      return c.json<ContextPicksResponse>(view);
    }

    if (c.req.method !== "POST") return c.body(null, 405);

    const body = (await c.req.json()) as Incoming<ContextPicksRequestBody>;
    const context = await readContext(spaceRoot, body.context);
    if (context === undefined) return c.text(CONTEXT_REFUSAL, 400);
    const { guides, look, cardMode, galleryLayout, canvasMode, chatModel, chatEffort } = body;
    if (!isViewValue(guides) || !isViewValue(look)) return c.text("guides and look must be small objects", 400);
    if (cardMode !== undefined && !isCardMode(cardMode)) return c.text('cardMode must be "read" or "edit"', 400);
    if (galleryLayout !== undefined && !isGalleryLayout(galleryLayout))
      return c.text(`galleryLayout must be one of ${GALLERY_LAYOUTS.join(", ")}`, 400);
    if (canvasMode !== undefined && !isCanvasMode(canvasMode))
      return c.text(`canvasMode must be one of ${CANVAS_MODES.join(", ")}`, 400);
    if (chatModel !== undefined && !(typeof chatModel === "string" && chatModel.length <= MODEL_REF_LIMIT))
      return c.text("chatModel must be a model ref or blank", 400);
    if (chatEffort !== undefined && chatEffort !== "" && !isEffortLevel(chatEffort))
      return c.text("chatEffort must be an effort level or blank", 400);
    await rememberContextPicks(spaceRoot, context, {
      ...(guides === undefined ? {} : { guides }),
      ...(look === undefined ? {} : { look }),
      ...(cardMode === undefined ? {} : { cardMode }),
      ...(galleryLayout === undefined ? {} : { galleryLayout }),
      ...(canvasMode === undefined ? {} : { canvasMode }),
      ...(chatModel === undefined ? {} : { chatModel }),
      ...(chatEffort === undefined ? {} : { chatEffort }),
    });
    return c.body(null, 204);
  });
}

const CONTEXT_REFUSAL = 'context must be "" or a folder of the space';

const VIEW_VALUE_LIMIT = 4096;
const MODEL_REF_LIMIT = 300;

function isViewValue(value: unknown): boolean {
  if (value === undefined) return true;
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  return JSON.stringify(value).length <= VIEW_VALUE_LIMIT;
}
