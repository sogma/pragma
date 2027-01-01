// Every HTTP call the web client makes. Each wrapper builds its body with
// `satisfies` and casts its reply against the wire contract in
// src/protocol/api.ts, the same types the server's route handlers use.
//
// A pure leaf on purpose — types and `fetch` only, no DOM, no other web/
// module — so nothing in web/ can end up depending on it circularly.

import type { EditorState } from "@codemirror/state";
import type { AgentAction, AgentSettings, AgentSetupResult } from "../../src/protocol/agentSetup.ts";
import { isSkillAddress } from "../../src/protocol/agentsAddress.ts";
import type {
  Access,
  AccessKind,
  ActivityResponse,
  AddLibraryRequestBody,
  AddRowResponse,
  AdoptSkillRequest,
  ApiSettingsRequestBody,
  ApiSettingsResponse,
  AppletInfoResponse,
  AssistantAccess,
  AudioFormatResponse,
  Backlink,
  BacklinksResponse,
  CanvasDigestsResponse,
  CanvasEmbedRequestBody,
  CanvasEmbedResponse,
  CanvasFillRequestBody,
  CanvasFillResponse,
  CanvasFontsResponse,
  CanvasImagesResponse,
  CanvasImportResponse,
  CanvasLayerRead,
  CanvasLayersResponse,
  CanvasMergeLayersRequestBody,
  CanvasTextOutlinesRequestBody,
  CanvasTextOutlinesResponse,
  CanvasTileSources,
  ChatFileResponse,
  ChatImageRequestBody,
  ChatImageResponse,
  ChatImageSaveRequestBody,
  ChatImageSaveResponse,
  ChatRequestBody,
  ChatResponse,
  ChatSettings,
  ChatStopRequestBody,
  ChatSuggestionRequestBody,
  ChatSuggestionResponse,
  ClassRowsResponse,
  ClipFactsResponse,
  ClipHeaderResponse,
  ContextPicksRequestBody,
  ContextPicksResponse,
  ContextScopesResponse,
  CopyLutRequestBody,
  CopyLutResponse,
  CreateApiTokenRequestBody,
  CreateApiTokenResponse,
  CreateEntryRequestBody,
  CreateEntryResponse,
  CreateFromTemplateRequestBody,
  CreateSiteErrorBody,
  CreateSiteRequestBody,
  CreateSiteResponse,
  CurvePresetsResponse,
  DefaultEffortRequestBody,
  DefaultModelRequestBody,
  DeleteEntryRequestBody,
  DeleteEntryResponse,
  DeleteFromTrashRequestBody,
  DeleteSkillRequest,
  DiscoverModelsResponse,
  DuplicateEntryRequestBody,
  ExistingSogmaSite,
  FileDescriptionResponse,
  FileInfoResponse,
  FileMigrationSettings,
  FileResponse,
  FileSha256Response,
  FileTypeSettings,
  FlowAddRowRequestBody,
  FlowAddToNoteRequestBody,
  FlowAppModeRequestBody,
  FlowCanvasPictureRequestBody,
  FlowCanvasPictureResponse,
  FlowClassRowsRequestBody,
  FlowClassRowsResponse,
  FlowContextScopesRequestBody,
  FlowDependenciesRequestBody,
  FlowDependenciesResponse,
  FlowFindImageResponse,
  FlowFindVideoResponse,
  FlowGenerateImageRequestBody,
  FlowGenerateObjectsRequestBody,
  FlowGenerateOptionsRequestBody,
  FlowGenerateRequestBody,
  FlowGenerateVideoRequestBody,
  FlowGrantRequestBody,
  FlowImageRequestBody,
  FlowImageResponse,
  FlowMatchDocumentsRequestBody,
  FlowMatchDocumentsResponse,
  FlowReadRequestBody,
  FlowReadResult,
  FlowReferenceNotesRequestBody,
  FlowReferenceNotesResponse,
  FlowRequestBody,
  FlowSaveImageRequestBody,
  FlowSaveImageResponse,
  FlowTileResponse,
  FlowUnattendedRequestBody,
  FlowUpdateRowRequestBody,
  FlowWriteRequestBody,
  FlowWriteTableRequestBody,
  FolderListingResponse,
  FrameFolderRequestBody,
  FrameFolderResponse,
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
  GenerationLogSettings,
  GitActionResponse,
  GitCommitRequestBody,
  GitStatus,
  HandedAnswer,
  HandedAnswerRequestBody,
  HandedWrite,
  HistoryFile,
  HistoryFilesResponse,
  HistorySettings,
  HistoryVersion,
  HistoryVersionResponse,
  HistoryVersionsResponse,
  ImageModelsResponse,
  ImportSkillRequest,
  JobCancelRequestBody,
  JobsResponse,
  JobsShownRequestBody,
  LayoutGroup,
  LayoutRequestBody,
  LayoutResponse,
  LibraryAccessRequestBody,
  LibraryAssistantRequestBody,
  LibraryDescriptionRequestBody,
  LibraryEntry,
  LibraryLabelRequestBody,
  LibraryOffer,
  LinkedFromRequestBody,
  LinkedFromResponse,
  LinkRequest,
  ListedSpace,
  LocalSortRequestBody,
  McpServerConnectResponse,
  McpServerIdRequestBody,
  McpServersResponse,
  McpSignInStartResponse,
  McpSignInStatus,
  MenuBarMenu,
  Misspelling,
  ModelsResponse,
  MoveEntryRequestBody,
  MoveEntryResponse,
  MoveFromTrashRequestBody,
  MoveFromTrashResponse,
  MoveNameTakenBody,
  NewSkillFileRequest,
  NewSkillRequest,
  NewSkillResponse,
  PassageResults,
  PixelFormatResponse,
  PragmaLutsResponse,
  PragmaSizesResponse,
  PragmaTemplatesResponse,
  PropertyTypeRequestBody,
  PropertyTypesResponse,
  PropertyValuesResponse,
  ProviderIdRequestBody,
  ProviderSignInRequestBody,
  ProviderSignInStartResponse,
  ProviderSignInStatus,
  ProviderSignOutResponse,
  ProvidersResponse,
  PublishDocumentRequestBody,
  PublishDocumentResponse,
  PublisherIdRequestBody,
  PublisherSaveResult,
  PublishersResponse,
  PublishOrderRequestBody,
  PublishOrderResponse,
  PutFileRequestBody,
  PutFileResponse,
  RecentCanvasesResponse,
  RecentEntry,
  RecentFlowsResponse,
  RelatedPassagesRequest,
  RenameSkillRequest,
  RestoreSkillRequest,
  RootPathsResponse,
  RunLogRequestBody,
  SaveCurvePresetRequestBody,
  SaveMcpServerRequestBody,
  SaveProviderRequestBody,
  SavePublisherRequestBody,
  SaveSharingRequestBody,
  SaveSiteSettingsRequestBody,
  SaveSiteSettingsResponse,
  SelectedRange,
  SetOrderRequestBody,
  SetSortRequestBody,
  SharingResponse,
  SiteImageUploadRequestBody,
  SiteImageUploadResponse,
  SiteSettingsChanges,
  SiteSettingsErrorBody,
  SiteSettingsResponse,
  SkillFileResponse,
  SkillSettings,
  SkillsResponse,
  SortKeysResponse,
  SpaceBookmarkChangeRequestBody,
  SpaceBookmarksResponse,
  SpaceChangesResponse,
  SpaceGraphResponse,
  SpaceIdRequestBody,
  SpaceInfoResponse,
  SpaceLabelRequestBody,
  SpaceLibrariesResponse,
  SpaceListResponse,
  SpaceMigrationsResponse,
  SpacePresetChangeRequestBody,
  SpacePresetsResponse,
  SpaceSearchResponse,
  SpaceSiteEntry,
  SpaceTagChangeRequestBody,
  SpaceTagsResponse,
  SpaceTreeNode,
  SpaceTrustRequestBody,
  SpellcheckLanguages,
  SwitchSpaceRequestBody,
  SystemPathResponse,
  TableColumnIdRequestBody,
  TableColumnIdResponse,
  TableLayoutRequestBody,
  TabPlace,
  TabViewport,
  TemplateNameResponse,
  ThreadAllowance,
  ThreadAllowRequestBody,
  ThreadAllowResponse,
  ThreadCloseRequestBody,
  ThreadDeleteRequestBody,
  ThreadListResponse,
  ThreadLogResponse,
  ThreadNamedResponse,
  ThreadPinRequestBody,
  ThreadRecordRequestBody,
  ThreadRecoveryDeleteRequestBody,
  ThreadRenameRequestBody,
  ThreadReviewOriginalResponse,
  ThreadReviewRequestBody,
  ThreadReviewResponse,
  ThreadSummary,
  ThreadUndoRequestBody,
  ThumbnailUsageResponse,
  TrashEntry,
  TrashFileResponse,
  TrashResponse,
  TrashSettings,
  UpdateRowResponse,
  UpdateStatus,
  UploadEntryResponse,
  VideoModelsResponse,
  WriteTableResponse,
  WrittenChange,
} from "../../src/protocol/api.ts";
import {
  besideParam,
  CHANGES_HEADER,
  FILE_VERSION_HEADER,
  readWrittenPaths,
  SPACE_HEADER,
  WRITTEN_HEADER,
} from "../../src/protocol/api.ts";
import type { CanvasCopy } from "../../src/protocol/canvasCopies.ts";
import type { ClassRow } from "../../src/protocol/class.ts";
import { formatClock, readClock } from "../../src/protocol/datePlaceholders.ts";
import type { AffixMode } from "../../src/protocol/flowNodes.ts";
import type { ClassQuery } from "../../src/protocol/loadClassNode.ts";
import type { MediaGraph } from "../../src/protocol/mediaValue.ts";
import { isPragmaLut, type LutEntry } from "../../src/protocol/presets.ts";
import type { ReferenceQuery } from "../../src/protocol/resolveReferencesNode.ts";
import { formatSelectedRange } from "../../src/protocol/selectedRange.ts";
import { withSetupNeed } from "../../src/protocol/setupNeed.ts";
import type { SizeEntry } from "../../src/protocol/sizePresets.ts";
import type { TemplateEntry } from "../../src/protocol/templates.ts";
import { withUsage } from "../../src/protocol/tokenUsage.ts";
import { type DocumentType, splitDocumentName, type TableShape } from "../../src/protocol/types.ts";
import { randomId } from "../lib/randomId.ts";
import type { ChangeView } from "./changeView.ts";
import { agentName } from "./chatAgents.ts";
import { noteDocumentLock } from "./documentLocks.ts";
import { setLinkSpaces } from "./pragmaLinks.ts";
import { notifyWritten } from "./written.ts";

// The wire contract's shapes, re-exported so a caller imports a request or
// response type from the same module as the call that uses it.
export type * from "../../src/protocol/api.ts";

// Every call here goes through the shared request helpers, which turn a
// non-2xx into an error carrying the route's own message — a JSON
// ErrorBody's `message` or a `c.text` body ("Cannot forget the current space") —
// rather than just `response.status`, which would throw that message away.
// The caller's `fallback` covers a reply that carries neither.
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    // The parsed JSON body when the route sent one, undefined for a plain-
    // text reply.
    readonly body?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/** What stopped a request, in words for the user: the server's own, or that
 * none came. A request nothing answers fails with the browser's words for it,
 * such as "Failed to fetch". */
export function requestFailure(error: unknown): string {
  return error instanceof ApiError ? error.message : "Pragma isn't answering.";
}

export const FILE_GONE = "This file isn't there any more. It may have been moved or deleted.";

/** What stopped a file's read, in words for the user. The server's bare "Not
 * found" is its word for nothing at the path. Any other refusal, such as a
 * library's folder out of reach, says more in its own words. */
export function fileFailure(error: unknown): string {
  const gone = error instanceof ApiError && error.status === 404 && error.message === "Not found";
  return gone ? FILE_GONE : requestFailure(error);
}

interface ApiRequestOptions {
  method?: string;
  // Serialized as the JSON body. A call that sends raw bytes builds its own
  // request instead.
  body?: unknown;
  // Names the call when the reply carries no message of its own; the status
  // is appended, so a bodyless 500 still reports what failed.
  fallback: string;
  // Builds the thrown error for a call whose failure carries more than a
  // message — a refused generate's prompt, a rejected setting's field.
  error?: (message: string, body: Record<string, unknown> | undefined, status: number) => Error;
  // Closes the request when the caller stops waiting. The server stops on
  // that close, so a model call a run gave up on isn't billed to the end.
  signal?: AbortSignal;
}

function readJsonBody(text: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed !== null && typeof parsed === "object" ? (parsed as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

async function readError(response: Response, options: ApiRequestOptions): Promise<Error> {
  const text = await response.text();
  // Parsed on shape, never on content-type: the `need`/`field` keys
  // the typed errors below are built from are load-bearing, and a reply that
  // omits the header would silently downgrade them to a bare ApiError.
  const body = readJsonBody(text);
  const message =
    (typeof body?.message === "string" ? body.message : text) || `${options.fallback}: ${response.status}`;
  // Whatever the call builds, a setting that fixes the refusal stays named on it.
  const error = options.error?.(message, body, response.status) ?? new ApiError(message, response.status, body);
  return withUsage(withSetupNeed(error, body?.need), body?.usage);
}

// The first response binds this page. Several reads can start together
// at boot, so check their replies too before exposing any of their data.
let openedSpace: string | undefined;

async function spaceFetch(path: string, init?: RequestInit): Promise<Response> {
  if (openedSpace !== undefined) {
    const headers = new Headers(init?.headers);
    headers.set(SPACE_HEADER, openedSpace);
    init = { ...init, headers };
  }
  const response = await fetch(path, init);
  const served = response.headers.get(SPACE_HEADER);
  if (served) {
    openedSpace ??= served;
    if (served !== openedSpace) throw new ApiError("The open space changed. Reload this tab.", 412);
  }
  return response;
}

/** The raw reply, for a call that reads a 204 as a result rather than an
 * absence. Everything else wants the parsed-JSON helper. */
async function apiFetch(path: string, options: ApiRequestOptions): Promise<Response> {
  const response = await spaceFetch(
    path,
    options.body === undefined
      ? { method: options.method, signal: options.signal }
      : {
          method: options.method,
          headers: { "content-type": "application/json" },
          body: JSON.stringify(options.body),
          signal: options.signal,
        },
  );
  if (!response.ok) throw await readError(response, options);
  // Every request the page makes passes here, so what any of them wrote
  // reaches the views from this one place.
  notifyWritten(readWrittenPaths(response.headers.get(WRITTEN_HEADER)));
  return response;
}

async function request<T>(path: string, options: ApiRequestOptions): Promise<T> {
  const response = await apiFetch(path, options);
  return response.json() as Promise<T>;
}

async function requestVoid(path: string, options: ApiRequestOptions): Promise<void> {
  await apiFetch(path, options);
}

// A title bar's state: `text` is the document's own title, "" when there is
// none, and the bar then shows `placeholder` (the filename) greyed. A note's
// is its leading `# Heading`, lifted out of #editor-cm into the bar and
// snapshotted per tab like `properties`.
export interface ActiveTitle {
  text: string;
  placeholder: string;
}

// What's open in one tab, and what each kind caches. A "document" tab's
// `state` and scroll places stay unset until it is first switched away from,
// and a "flow" tab's viewport until its graph first moves; the
// `{ kind, path }` kinds stay deliberately thin, re-derived on activation.
export type Tab = (
  | {
      kind: "document";
      path: string;
      documentType: DocumentType;
      // Restored from the layout and not yet shown: the tab has read no file
      // and holds no reference on a model, until it first shows.
      deferred?: true;
      // Where it was left, saved with the layout: put back the first time
      // it shows in a session, when it has no scroll place below to go by.
      place?: TabPlace;
      state?: EditorState;
      scrollTop?: number;
      // Reading view scrolls its own element, whose offsets don't map onto
      // the editor's, so its place is kept apart.
      readingScrollTop?: number;
    }
  // A folder's entries as tiles or cards, in the space or a library.
  | { kind: "gallery"; path: string }
  | { kind: "image"; path: string }
  | { kind: "video"; path: string }
  | { kind: "audio"; path: string }
  | { kind: "pdf"; path: string }
  // A LUT's facts and a test strip shown through it.
  | { kind: "lut"; path: string }
  | { kind: "table"; path: string }
  // A Class's notes, read-only, as rows.
  | { kind: "class"; path: string }
  // `viewport` is where the canvas was left, saved with the layout and shown
  // over the file's own on every render, since a pan or zoom never saves the
  // file (docs/flow.md, Graph shape).
  | { kind: "flow"; path: string; viewport?: TabViewport }
  | { kind: "canvas"; path: string }
  | { kind: "applet"; path: string }
  // A `.applet.html` being edited as raw code rather than run: the `⋮` menu's
  // Source mode (docs/architecture.md, Files and views). Caches its
  // CodeMirror state like a "document" tab; persists to the layout as
  // "applet" so a reload comes back running (applets default to run).
  | { kind: "applet-source"; path: string; state?: EditorState; scrollTop?: number }
  // A version History kept of the file at `path`, compared with its text now.
  // Carried on the tab and never persisted: a reload drops it, as a version
  // runs out in a week anyway.
  | { kind: "version"; path: string; version: HistoryVersion }
  // One change an assistant turn proposed or made to the file at `path`, its
  // thread's card behind it. Carried on the tab and never persisted, as the
  // card's buttons live only in this session.
  | { kind: "proposal"; path: string; change: ChangeView }
  // A skill's Markdown file, by its address. That names an entry no tree
  // lists, so the tab has no `path`, and a surface that acts on a tab's file
  // passes it by.
  | { kind: "skill"; address: string; state?: EditorState; scrollTop?: number }
  // A file at the top of the space's trash, by its name there, drawn as a
  // link's preview draws it. It has no `path` for the same reason a skill's
  // tab has none, and is never kept with the layout: the file is on its way
  // out.
  | { kind: "trash"; name: string }
  | { kind: "empty" }
) & {
  // Back and Forward, for the session only. A blank tab may carry one too:
  // a tab whose file was deleted keeps its way back.
  history?: TabHistory;
};

/** A tab that shows something, which Back and Forward can return to. */
export type Place = Exclude<Tab, { kind: "empty" }>;

/** A tab whose content rides on the tab rather than being its file's: a
 * version, an assistant's change. Neither is its file's tab, so neither is
 * where the file opens, and neither is kept with the layout. */
export type CarriedTab = Extract<Tab, { kind: "version" | "proposal" }>;

export function isCarriedTab(tab: Tab): tab is CarriedTab {
  return tab.kind === "version" || tab.kind === "proposal";
}

/** The rooted path of what a tab shows, or undefined for a blank tab, a
 * skill's and a trashed file's, whose file no rooted path names. */
export function tabPath(tab: Tab): string | undefined {
  return tab.kind === "empty" || tab.kind === "skill" || tab.kind === "trash" ? undefined : tab.path;
}

/** What the save queue and the change ask know a tab's copy by: its path,
 * or a skill's address. */
export function tabCopyKey(tab: Tab): string | undefined {
  return tab.kind === "skill" ? tab.address : tabPath(tab);
}

/** The places a tab showed before something replaced them in place, and the
 * ones Back has since left; the next step either way is the last. */
export interface TabHistory {
  readonly back: readonly Place[];
  readonly forward: readonly Place[];
}

/** The space's tree, and the change version it was read at: how a client
 * tells whether a change it hears of is one its copy already holds. */
export async function fetchTree(): Promise<{ tree: SpaceTreeNode[]; changes: string | undefined }> {
  const response = await apiFetch("/api/space/tree", { fallback: "Failed to load space tree" });
  return {
    tree: (await response.json()) as SpaceTreeNode[],
    changes: response.headers.get(CHANGES_HEADER) ?? undefined,
  };
}

/** A listing can arrive from a different version than the tree read beside it. */
export async function fetchSpacePaths(): Promise<RootPathsResponse & { changes?: string }> {
  const response = await apiFetch("/api/space/paths", { fallback: "Failed to list the space" });
  const paths = (await response.json()) as RootPathsResponse;
  const changes = response.headers.get(CHANGES_HEADER);
  return changes === null ? paths : { ...paths, changes };
}

/** The same for one library. */
export async function fetchLibraryPaths(id: string): Promise<RootPathsResponse> {
  return request<RootPathsResponse>(`/api/space/libraries/${encodeURIComponent(id)}/paths`, {
    fallback: "Failed to list library",
  });
}

/** The space's change version, and with `library`, that library's too; with
 * `files`, each file's revision now; with `skills`, the skills' version. */
export async function fetchSpaceChanges(
  library?: string,
  files: readonly string[] = [],
  skills = false,
): Promise<SpaceChangesResponse> {
  const params = new URLSearchParams();
  if (library !== undefined) params.set("library", library);
  for (const file of files) params.append("file", file);
  if (skills) params.set("skills", "");
  const query = params.toString();
  return request<SpaceChangesResponse>(`/api/space/changes${query ? `?${query}` : ""}`, {
    fallback: "Failed to check for changes",
  });
}

/** The space's skills, with its trust. */
export async function fetchSkills(): Promise<SkillsResponse> {
  return request<SkillsResponse>("/api/space/skills", { fallback: "Couldn't read the skills" });
}

export async function fetchSkillSettings(): Promise<SkillSettings> {
  return request<SkillSettings>("/api/skill-settings", { fallback: "Couldn't read the skills setting" });
}

export async function postSkillSettings(userSkills: boolean): Promise<void> {
  await requestVoid("/api/skill-settings", {
    method: "POST",
    body: { userSkills } satisfies SkillSettings,
    fallback: "Couldn't save the skills setting",
  });
}

export async function fetchSkillFile(address: string): Promise<SkillFileResponse> {
  return request<SkillFileResponse>(`/api/space/skills/file?address=${encodeURIComponent(address)}`, {
    fallback: "Couldn't read the skill's file",
  });
}

export async function postRenameSkill(from: string, to: string): Promise<void> {
  await requestVoid("/api/space/skills/rename", {
    method: "POST",
    body: { from, to } satisfies RenameSkillRequest,
    fallback: "Couldn't rename the skill",
  });
}

/** `trash` as the dialog showed it: the server reads a missing one as true. */
export async function postDeleteSkill(folder: string, trash: boolean): Promise<void> {
  await requestVoid("/api/space/skills/delete", {
    method: "POST",
    body: { folder, trash } satisfies DeleteSkillRequest,
    fallback: "Couldn't delete the skill",
  });
}

export async function postRestoreSkill(entry: string, name: string): Promise<NewSkillResponse> {
  return request<NewSkillResponse>("/api/space/skills/restore", {
    method: "POST",
    body: { entry, name } satisfies RestoreSkillRequest,
    fallback: "Couldn't restore the skill",
  });
}

export async function postAdoptSkill(from: string, name: string): Promise<NewSkillResponse> {
  return request<NewSkillResponse>("/api/space/skills/adopt", {
    method: "POST",
    body: { from, name } satisfies AdoptSkillRequest,
    fallback: "Couldn't move the folder into the skills",
  });
}

export async function postImportSkill(name: string, files: ImportSkillRequest["files"]): Promise<NewSkillResponse> {
  return request<NewSkillResponse>("/api/space/skills/import", {
    method: "POST",
    body: { name, files } satisfies ImportSkillRequest,
    fallback: "Couldn't bring the skill in",
  });
}

export async function postNewSkill(name: string, description: string): Promise<NewSkillResponse> {
  return request<NewSkillResponse>("/api/space/skills", {
    method: "POST",
    body: { name, description } satisfies NewSkillRequest,
    fallback: "Couldn't make the skill",
  });
}

/** Makes a skill's Markdown file, and the skill with its SKILL.md. */
export async function postSkillFile(address: string, content: string): Promise<CreateEntryResponse> {
  return request<CreateEntryResponse>(`/api/space/skills/file?address=${encodeURIComponent(address)}`, {
    method: "POST",
    body: { content } satisfies NewSkillFileRequest,
    fallback: "Couldn't add the file to the skill",
  });
}

export async function fetchSpaceSearch(
  query: string,
  dir: string | undefined,
  signal: AbortSignal,
): Promise<SpaceSearchResponse> {
  const params = new URLSearchParams({ q: query });
  if (dir) params.set("dir", dir);
  return request<SpaceSearchResponse>(`/api/space/search?${params}`, { signal, fallback: "Search failed" });
}

export async function fetchSites(): Promise<SpaceSiteEntry[]> {
  return request<SpaceSiteEntry[]>("/api/space/sites", { fallback: "Failed to load sites" });
}

export async function fetchLibraries(): Promise<SpaceLibrariesResponse> {
  return request<SpaceLibrariesResponse>("/api/space/libraries", { fallback: "Failed to load libraries" });
}

// A library's own contents, rooted at the library itself rather
// than the space — same SpaceTreeNode shape /api/space/tree returns, but
// `path` on each node is relative to the library's root, not spaceRoot.
export async function fetchFolder(path: string): Promise<FolderListingResponse> {
  return request<FolderListingResponse>(`/api/space/folder?path=${encodeURIComponent(path)}`, {
    fallback: "Failed to list folder",
  });
}

// The space's Flows edited last, newest first.
export function fetchRecentFlows(): Promise<RecentFlowsResponse> {
  return request<RecentFlowsResponse>("/api/space/recent-flows", { fallback: "Failed to list the Flows" });
}

export function fetchFlowTile(path: string, version: string, signal: AbortSignal): Promise<FlowTileResponse> {
  return request<FlowTileResponse>(`/api/file/flow-tile?${new URLSearchParams({ path, version })}`, {
    fallback: "Failed to load the Flow preview",
    signal,
  });
}

export async function fetchClassRows(path: string): Promise<ClassRow[]> {
  const body = await request<ClassRowsResponse>(`/api/space/class?path=${encodeURIComponent(path)}`, {
    fallback: "Failed to read the Class's notes",
  });
  return body.rows;
}

/** The rows a Class with no source in `dir` would hold. */
export async function fetchFolderRows(dir: string): Promise<ClassRow[]> {
  const body = await request<ClassRowsResponse>(`/api/space/class?dir=${encodeURIComponent(dir)}`, {
    fallback: "Failed to read the folder's notes",
  });
  return body.rows;
}

/** A library's whole tree, or with `dir` everything inside one of its
 * folders, its paths still relative to the library's root. */
export async function fetchLibraryTree(id: string, dir = ""): Promise<SpaceTreeNode[]> {
  const query = dir ? `?${new URLSearchParams({ dir })}` : "";
  return request<SpaceTreeNode[]>(`/api/space/libraries/${encodeURIComponent(id)}/tree${query}`, {
    fallback: "Failed to load library",
  });
}

/** One folder of a library's own entries, "" for its top level, and the
 * library's change version the listing was read at. */
export async function fetchLibraryFolder(
  id: string,
  dir: string,
): Promise<{ entries: SpaceTreeNode[]; changes: string | undefined }> {
  const params = new URLSearchParams({ depth: "1" });
  if (dir) params.set("dir", dir);
  const response = await apiFetch(`/api/space/libraries/${encodeURIComponent(id)}/tree?${params}`, {
    fallback: "Failed to load library",
  });
  return {
    entries: (await response.json()) as SpaceTreeNode[],
    changes: response.headers.get(CHANGES_HEADER) ?? undefined,
  };
}

/** What adding a library offers besides a picker. */
export async function fetchLibraryOffers(): Promise<LibraryOffer[]> {
  return request<LibraryOffer[]>("/api/space/library-offers", { fallback: "Failed to load the libraries to add" });
}

// The library writes that name no path, so they are routes on every
// target rather than Electron channels, like the space registry's own label
// and forget routes. An offer is named by its space and id, never its folder.
export async function postLibraryOffer(offer: AddLibraryRequestBody): Promise<LibraryEntry> {
  return request<LibraryEntry>("/api/space/libraries", {
    method: "POST",
    body: { space: offer.space, id: offer.id } satisfies AddLibraryRequestBody,
    fallback: "Failed to add the library",
  });
}

export async function postLibraryAccess(id: string, access: Access): Promise<void> {
  await requestVoid(`/api/space/libraries/${encodeURIComponent(id)}/access`, {
    method: "POST",
    body: { access } satisfies LibraryAccessRequestBody,
    fallback: "Failed to change the library's access",
  });
}

export async function postLibraryAssistant(id: string, assistant: AssistantAccess): Promise<void> {
  await requestVoid(`/api/space/libraries/${encodeURIComponent(id)}/assistant`, {
    method: "POST",
    body: { assistant } satisfies LibraryAssistantRequestBody,
    fallback: "Failed to change what the assistant may do in the library",
  });
}

export async function postLibraryLabel(id: string, label: string): Promise<void> {
  await requestVoid(`/api/space/libraries/${encodeURIComponent(id)}/label`, {
    method: "POST",
    body: { label } satisfies LibraryLabelRequestBody,
    fallback: "Failed to rename the library",
  });
}

export async function postLibraryDescription(id: string, description: string): Promise<void> {
  await requestVoid(`/api/space/libraries/${encodeURIComponent(id)}/description`, {
    method: "POST",
    body: { description } satisfies LibraryDescriptionRequestBody,
    fallback: "Failed to save the library's description",
  });
}

export async function deleteLibrary(id: string): Promise<void> {
  await requestVoid(`/api/space/libraries/${encodeURIComponent(id)}`, {
    method: "DELETE",
    fallback: "Failed to remove library",
  });
}

export async function fetchSpaceInfo(): Promise<SpaceInfoResponse> {
  return request<SpaceInfoResponse>("/api/space/info", { fallback: "Failed to load space info" });
}

export async function takeMigrations(): Promise<SpaceMigrationsResponse> {
  return request<SpaceMigrationsResponse>("/api/space/migrations", {
    method: "POST",
    fallback: "Failed to read file migration results",
  });
}

// electron/preload.ts's contextBridge surface — present only inside the
// Electron shell, absent in a browser tab on `pragma start` or `pragma dev`,
// so a caller feature-detects `window.pragmaElectron` before offering an
// Electron-only row. Everything these methods do happens in the main
// process (electron/main.ts), never through the shared HTTP API.
export interface PragmaElectronBridge {
  // process.platform's value, verbatim — e.g. "darwin"/"win32"/"linux". Typed
  // as a plain string rather than importing Node's platform union — this
  // project doesn't otherwise pull @types/node into the browser-side tsconfig.
  platform: string;
  browseSpaceLocation(): Promise<string | undefined>;
  // `examples`: the template space's worked examples, or a space without them.
  createSpaceAt(name: string, parentDir: string, examples: boolean): Promise<void>;
  openSpaceFolder(): Promise<void>;
  // Repoints a moved space's registry entry, keeping the id its approvals are
  // keyed by. Native-picker only, so Electron-only — see
  // docs/architecture.md's Document writes and reference integrity section.
  relocateSpace(id: string): Promise<string | undefined>;
  // The welcome window's: every registered space, the app's version, and
  // opening a registered space by its id.
  listSpaces(): Promise<ListedSpace[]>;
  appVersion(): Promise<string>;
  openSpace(id: string): Promise<void>;
  // The Libraries panel's folder-naming actions: a library's folder is a
  // path outside the space, so picking or locating one happens in the main
  // process, from a native picker. Adding an offered one, permission, label
  // and removal name no path and are HTTP routes instead. Each resolves to
  // undefined when the picker is cancelled.
  addLibrary(): Promise<LibraryEntry | undefined>;
  relocateLibrary(id: string): Promise<string | undefined>;
  // The header's colours (CSS rgb()) and height in DIPs, for the window's own
  // controls that Electron draws over it on Windows and Linux.
  styleWindowControls(style: { background: string; foreground: string; height: number }): Promise<void>;
  // The theme picked in Settings, for Electron's own UI.
  setNativeTheme(theme: "system" | "light" | "dark"): Promise<void>;
  // The whole window's zoom, 1 for 100%, iframes included.
  setZoomFactor(factor: number): void;
  // Resolves to { phase: "unsupported" } in unpackaged dev. On macOS it only
  // finds a newer release, which carries its download link. onUpdateStatus
  // streams the follow-on states and returns an unsubscribe fn.
  checkForUpdates(): Promise<UpdateStatus>;
  onUpdateStatus(callback: (status: UpdateStatus) => void): () => void;
  // Whether the launch check runs, held in the main process's config.json.
  getAutomaticUpdates(): Promise<boolean>;
  setAutomaticUpdates(on: boolean): Promise<void>;
  // A file Pragma can't open, by its space path: why it can't go to the
  // system's default app or null, then that open, which says why it didn't
  // happen or null, and the system's file manager showing it.
  defaultAppRefusal(path: string): Promise<string | null>;
  openInDefaultApp(path: string): Promise<string | null>;
  showInFolder(path: string): Promise<void>;
  // The text menu's spelling rows: the word a right-click left uncancelled
  // landed on, or null when it is spelled right or the wait runs out. Then
  // that word, where Chromium selected it, replaced or added to the
  // dictionary, which also clears its underline.
  misspellingAtMenu(): Promise<Misspelling | null>;
  replaceMisspelling(word: string): Promise<void>;
  addToDictionary(word: string): Promise<void>;
  // The words added that way, and one taken back out, which makes it a
  // misspelling again.
  addedWords(): Promise<string[]>;
  removeFromDictionary(word: string): Promise<void>;
  // The languages a word is checked against, passing if any knows it. Only
  // Windows and Linux take a choice: macOS's spellchecker detects the language.
  spellcheckLanguages(): Promise<SpellcheckLanguages>;
  setSpellcheckLanguages(codes: string[]): Promise<void>;
  // macOS's menu bar (view/menuBar.ts): the menus as they stand, sent again
  // whenever they change, and each pick, which arrives as the command and
  // argument its item named. The subscription returns its unsubscribe.
  setMenuBar(menus: MenuBarMenu[]): Promise<void>;
  onMenuCommand(callback: (command: string, arg: unknown) => void): () => void;
  // What the latest Pragma link asks of the window, handed over once, or null;
  // and word that another has come, its subscription returning its
  // unsubscribe.
  takeLink(): Promise<LinkRequest | null>;
  onLinkWaiting(callback: () => void): () => void;
}

declare global {
  interface Window {
    pragmaElectron?: PragmaElectronBridge;
  }
}

export async function fetchSpaceList(): Promise<SpaceListResponse> {
  const list = await request<SpaceListResponse>("/api/space/list", { fallback: "Failed to load spaces" });
  setLinkSpaces(list);
  return list;
}

export async function postSwitchSpace(spacePath: string): Promise<void> {
  await requestVoid("/api/space/switch", {
    method: "POST",
    body: { path: spacePath } satisfies SwitchSpaceRequestBody,
    fallback: "Failed to switch space",
  });
}

/** The Console's server-side entries since `since`, or just a cursor when
 * called without one. Polled only while the Console is open — see
 * src/server/activityLog.ts for what may be in here and why. */
export async function fetchActivity(since?: number): Promise<ActivityResponse> {
  const query = since === undefined ? "" : `?since=${since}`;
  return request<ActivityResponse>(`/api/activity${query}`, { fallback: "Failed to load activity" });
}

/** The open document's async jobs: those still going, and those ended since a
 * window last showed them (src/server/routes/jobs.ts). `waiting` names the
 * jobs a run in this window waits on. */
export async function fetchJobs(path: string, waiting: readonly string[] = []): Promise<JobsResponse> {
  const query = `path=${encodeURIComponent(path)}${waiting.length ? `&waiting=${waiting.map(encodeURIComponent).join(",")}` : ""}`;
  return request<JobsResponse>(`/api/jobs?${query}`, { fallback: "Failed to load jobs" });
}

/** Tells the host which ended jobs this window showed, and which a run here
 * took, so it forgets them. */
export async function markJobsShown(ids: readonly string[], taken: readonly string[] = []): Promise<void> {
  await requestVoid("/api/jobs/shown", {
    method: "POST",
    body: { ids: [...ids], taken: [...taken] } satisfies JobsShownRequestBody,
    fallback: "Failed to mark jobs shown",
  });
}

/** Cancels an async job: the host never saves its result. */
export async function cancelJob(id: string): Promise<void> {
  await requestVoid("/api/jobs/cancel", {
    method: "POST",
    body: { id } satisfies JobCancelRequestBody,
    fallback: "Couldn't cancel the job",
  });
}

export async function fetchApiSettings(): Promise<ApiSettingsResponse> {
  return request<ApiSettingsResponse>("/api/api-settings", { fallback: "Failed to load API settings" });
}

export async function postApiSettings(body: ApiSettingsRequestBody): Promise<void> {
  await requestVoid("/api/api-settings", {
    method: "POST",
    body: body satisfies ApiSettingsRequestBody,
    fallback: "Failed to save API settings",
  });
}

export async function postCreateApiToken(label: string, access: Access): Promise<CreateApiTokenResponse> {
  return request<CreateApiTokenResponse>("/api/api-tokens", {
    method: "POST",
    body: { label, access } satisfies CreateApiTokenRequestBody,
    fallback: "Failed to create token",
  });
}

export async function postDeleteApiToken(id: string): Promise<void> {
  await requestVoid("/api/api-tokens/delete", {
    method: "POST",
    body: { id } satisfies SpaceIdRequestBody,
    fallback: "Failed to delete token",
  });
}

export async function postSpaceLabel(id: string, label: string): Promise<void> {
  await requestVoid("/api/space/label", {
    method: "POST",
    body: { id, label } satisfies SpaceLabelRequestBody,
    fallback: "Failed to rename space",
  });
}

export async function postForgetSpace(id: string): Promise<void> {
  await requestVoid("/api/space/forget", {
    method: "POST",
    body: { id } satisfies SpaceIdRequestBody,
    fallback: "Failed to remove space",
  });
}

export async function postResetSpaceGrants(id: string): Promise<void> {
  await requestVoid("/api/space/grants/reset", {
    method: "POST",
    body: { id } satisfies SpaceIdRequestBody,
    fallback: "Failed to reset permissions",
  });
}

export async function postSpaceTrust(id: string, trusted: boolean): Promise<void> {
  await requestVoid("/api/space/trust", {
    method: "POST",
    body: { id, trusted } satisfies SpaceTrustRequestBody,
    fallback: "Failed to record the space's trust",
  });
}

export async function fetchAppletInfo(): Promise<AppletInfoResponse> {
  return request<AppletInfoResponse>("/api/applet/info", { fallback: "Failed to load version info" });
}

// Settings → General's "Check for updates" in a browser tab, which has no
// Electron bridge: the route is in src/server/routes/updates.ts.
export async function fetchUpdateCheck(): Promise<UpdateStatus> {
  return request<UpdateStatus>("/api/updates/check", { fallback: "Failed to check for updates" });
}

export async function postCreateEntry(
  parentPath: string,
  name: string,
  type: "file" | "directory",
  content?: string,
): Promise<CreateEntryResponse> {
  return request<CreateEntryResponse>("/api/space/create", {
    method: "POST",
    body: { parentPath, name, type, content } satisfies CreateEntryRequestBody,
    fallback: "Create failed",
  });
}

// Raw bytes, not a JSON envelope: the Blob is the body and `dir`/`name` ride
// in the query string. `name` is only a request — the reply says what the
// file ended up called.
//
// Not fetch: it reports nothing about an upload in flight, and a take from a
// footage library is big enough that a silent wait reads as a failure and
// big enough to want stopping. Same-origin, so the session cookie still rides.
export function postUploadFile(
  dir: string,
  name: string,
  file: Blob,
  options: { onProgress?: (sent: number, total: number) => void; signal?: AbortSignal } = {},
): Promise<UploadEntryResponse> {
  const query = `dir=${encodeURIComponent(dir)}&name=${encodeURIComponent(name)}`;
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `/api/space/upload?${query}`);
    if (openedSpace !== undefined) xhr.setRequestHeader(SPACE_HEADER, openedSpace);
    xhr.setRequestHeader("content-type", file.type || "application/octet-stream");
    xhr.upload.addEventListener("progress", (event) => {
      if (event.lengthComputable) options.onProgress?.(event.loaded, event.total);
    });
    xhr.addEventListener("load", () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        notifyWritten(readWrittenPaths(xhr.getResponseHeader(WRITTEN_HEADER)));
        resolve(JSON.parse(xhr.responseText) as UploadEntryResponse);
        return;
      }
      // The same error every fetch-based call raises, read the same way.
      void readError(new Response(xhr.responseText, { status: xhr.status }), { fallback: "Upload failed" }).then(
        reject,
      );
    });
    xhr.addEventListener("error", () => reject(new Error("Upload failed")));
    xhr.addEventListener("abort", () => reject(new DOMException("Upload cancelled", "AbortError")));
    options.signal?.addEventListener("abort", () => xhr.abort(), { once: true });
    xhr.send(file);
  });
}

/** A copy of the template at `template`, in a folder the space lists for
 * templates or with `source` "pragma" one of Pragma's own, in `parentPath`
 * under the name typed for it;
 * the reply says what it ended up called. The moment its dates take is this
 * browser's, since the host may keep another time zone. */
export async function postCreateFromTemplate(
  template: string,
  parentPath: string,
  name: string,
  source?: "pragma",
): Promise<CreateEntryResponse> {
  return request<CreateEntryResponse>("/api/space/create-from-template", {
    method: "POST",
    body: {
      template,
      parentPath,
      name,
      source,
      now: formatClock(readClock(new Date())),
    } satisfies CreateFromTemplateRequestBody,
    fallback: "Create failed",
  });
}

/** The name a copy of the template at `template` starts with, "" for none. */
export async function fetchTemplateStartingName(template: string, source?: "pragma"): Promise<string> {
  const query = new URLSearchParams({ template, now: formatClock(readClock(new Date())) });
  if (source) query.set("source", source);
  const body = await request<TemplateNameResponse>(`/api/space/template-name?${query}`, {
    fallback: "Failed to read the template",
  });
  return body.name;
}

export function fetchCurvePresets(): Promise<CurvePresetsResponse> {
  return request<CurvePresetsResponse>("/api/presets/curves", { fallback: "Couldn't load Curves presets" });
}

export function saveCurvePreset(body: SaveCurvePresetRequestBody): Promise<CurvePresetsResponse> {
  return request<CurvePresetsResponse>("/api/presets/curves", {
    method: "POST",
    body,
    fallback: "Couldn't save the Curves preset",
  });
}

/** Pragma's own size Tables, which a size picker lists after the space's. */
export async function fetchPragmaSizes(): Promise<SizeEntry[]> {
  const body = await request<PragmaSizesResponse>("/api/sizes", { fallback: "Failed to list sizes" });
  return body.sizes;
}

/** The LUT files Pragma ships, which a LUT menu lists after the space's, each
 * by its address. */
export async function fetchPragmaLuts(): Promise<LutEntry[]> {
  const body = await request<PragmaLutsResponse>("/api/luts", { fallback: "Failed to list LUTs" });
  return body.luts;
}

/** The space's copy of a LUT Pragma ships, made unless the space already
 * holds one. */
export async function postCopyLut(lut: string): Promise<CopyLutResponse> {
  return request<CopyLutResponse>("/api/space/copy-lut", {
    method: "POST",
    body: { lut } satisfies CopyLutRequestBody,
    fallback: "Couldn't copy the LUT into the space",
  });
}

/** Pragma's own templates, which New ▸ Template lists after the space's. */
export async function fetchPragmaTemplates(): Promise<TemplateEntry[]> {
  const body = await request<PragmaTemplatesResponse>("/api/templates", { fallback: "Failed to list templates" });
  return body.templates;
}

export async function postDuplicateEntry(path: string): Promise<CreateEntryResponse> {
  return request<CreateEntryResponse>("/api/space/duplicate", {
    method: "POST",
    body: { path } satisfies DuplicateEntryRequestBody,
    fallback: "Duplicate failed",
  });
}

/** `taking` is what a move that takes an earlier one back passes: that
 * move's reported place and rewrites (MoveEntryRequestBody). */
/** A move refused because the folder it goes to already holds its name. */
export class NameTakenError extends ApiError {
  readonly taken: MoveNameTakenBody["taken"];
  readonly free: string;
  constructor(message: string, body: MoveNameTakenBody) {
    super(message, 409, { ...body });
    this.name = "NameTakenError";
    this.taken = body.taken;
    this.free = body.free;
  }
}

function isNameTaken(body: Record<string, unknown> | undefined): body is Record<string, unknown> & MoveNameTakenBody {
  return typeof body?.free === "string" && typeof body.taken === "object" && body.taken !== null;
}

export async function postMoveEntry(
  from: string,
  to: string,
  taking: Pick<MoveEntryRequestBody, "after" | "restore"> = {},
): Promise<MoveEntryResponse> {
  const { after, restore } = taking;
  return request<MoveEntryResponse>("/api/space/move", {
    method: "POST",
    body: {
      from,
      to,
      ...(after !== undefined ? { after } : {}),
      ...(restore ? { restore } : {}),
    } satisfies MoveEntryRequestBody,
    fallback: "Move failed",
    error: (message, body, status) =>
      status === 409 && isNameTaken(body) ? new NameTakenError(message, body) : new ApiError(message, status, body),
  });
}

export async function postDeleteEntry(path: string, trash: boolean): Promise<DeleteEntryResponse> {
  return request<DeleteEntryResponse>("/api/space/delete", {
    method: "POST",
    body: { path, trash } satisfies DeleteEntryRequestBody,
    fallback: "Delete failed",
  });
}

/** Removes the folder at `path` while it holds nothing, past the trash:
 * false when it holds anything, or can't be removed. */
export async function postRemoveEmptyFolder(path: string): Promise<boolean> {
  return request<DeleteEntryResponse>("/api/space/delete", {
    method: "POST",
    body: { path, ifEmpty: true } satisfies DeleteEntryRequestBody,
    fallback: "Couldn't remove the folder",
  }).then(
    () => true,
    () => false,
  );
}

/** What links into `paths` from outside them: what deleting them would break. */
export async function fetchLinkedFrom(paths: readonly string[]): Promise<LinkedFromResponse> {
  return request<LinkedFromResponse>("/api/space/linked-from", {
    method: "POST",
    body: { paths: [...paths] } satisfies LinkedFromRequestBody,
    fallback: "Failed to read what links here",
  });
}

export async function fetchTrash(): Promise<TrashEntry[]> {
  const body = await request<TrashResponse>("/api/space/trash", { fallback: "Failed to load the trash" });
  return body.entries;
}

/** A note, a Table or a screenplay at the top of the trash, for its preview. */
export async function fetchTrashFile(name: string): Promise<TrashFileResponse> {
  return request<TrashFileResponse>(`/api/space/trash/file?name=${encodeURIComponent(name)}`, {
    fallback: "Couldn't read the file in the trash",
  });
}

/** The bytes of a picture, a clip or a PDF at the top of the trash: a `src`,
 * or a fetch of them. */
export function trashRawUrl(name: string): string {
  return `/api/space/trash/raw?name=${encodeURIComponent(name)}`;
}

/** What the media and PDF panes read of a file at the top of the trash. */
export const trashMediaReads = {
  ...bytesReads(trashRawUrl),
  pixelFormat: (name: string): Promise<PixelFormatResponse> =>
    request<PixelFormatResponse>(`/api/space/trash/pixel-format?name=${encodeURIComponent(name)}`, {
      fallback: "Header read failed",
    }),
  videoFormat: (name: string): Promise<ClipHeaderResponse> =>
    request<ClipHeaderResponse>(`/api/space/trash/video-format?name=${encodeURIComponent(name)}`, {
      fallback: "Header read failed",
    }),
};

export async function postDeleteFromTrash(name: string): Promise<void> {
  await requestVoid("/api/space/trash/delete", {
    method: "POST",
    body: { name } satisfies DeleteFromTrashRequestBody,
    fallback: "Delete failed",
  });
}

/** Resolves to where the entry landed, which steps around a taken name. */
export async function postMoveFromTrash(name: string, dir: string): Promise<string> {
  const body = await request<MoveFromTrashResponse>("/api/space/trash/move", {
    method: "POST",
    body: { name, dir } satisfies MoveFromTrashRequestBody,
    fallback: "Moving out of the trash failed",
  });
  return body.path;
}

export async function postEmptyTrash(): Promise<void> {
  await requestVoid("/api/space/trash/empty", { method: "POST", fallback: "Emptying the trash failed" });
}

export async function fetchTrashSettings(): Promise<TrashSettings> {
  return request<TrashSettings>("/api/trash-settings", { fallback: "Failed to load the trash setting" });
}

export async function postTrashSettings(moveToTrash: boolean): Promise<void> {
  await requestVoid("/api/trash-settings", {
    method: "POST",
    body: { moveToTrash } satisfies TrashSettings,
    fallback: "Couldn't save the trash setting",
  });
}

export async function fetchHistorySettings(): Promise<HistorySettings> {
  return request<HistorySettings>("/api/history/settings", { fallback: "Failed to load the history setting" });
}

export async function postHistorySettings(keepHistory: boolean): Promise<void> {
  await requestVoid("/api/history/settings", {
    method: "POST",
    body: { keepHistory } satisfies HistorySettings,
    fallback: "Couldn't save the history setting",
  });
}

export async function fetchHistoryFiles(): Promise<HistoryFile[]> {
  return (await request<HistoryFilesResponse>("/api/history", { fallback: "Couldn't read the history" })).files;
}

export async function fetchHistoryVersions(path: string): Promise<HistoryVersion[]> {
  const response = await request<HistoryVersionsResponse>(`/api/history/file?path=${encodeURIComponent(path)}`, {
    fallback: "Couldn't read the file's history",
  });
  return response.versions;
}

export async function fetchHistoryVersion(path: string, id: string): Promise<HistoryVersionResponse> {
  return request<HistoryVersionResponse>(
    `/api/history/version?path=${encodeURIComponent(path)}&id=${encodeURIComponent(id)}`,
    { fallback: "Couldn't read that version" },
  );
}

export async function postClearHistory(): Promise<void> {
  await requestVoid("/api/history/clear", { method: "POST", fallback: "Couldn't clear the history" });
}

export async function fetchGenerationLogSettings(): Promise<GenerationLogSettings> {
  return request<GenerationLogSettings>("/api/generations/settings", {
    fallback: "Failed to load the generation log setting",
  });
}

export async function postGenerationLogSettings(keepGenerationLog: boolean): Promise<void> {
  await requestVoid("/api/generations/settings", {
    method: "POST",
    body: { keepGenerationLog } satisfies GenerationLogSettings,
    fallback: "Couldn't save the generation log setting",
  });
}

export async function postClearGenerationLog(): Promise<void> {
  await requestVoid("/api/generations/clear", { method: "POST", fallback: "Couldn't clear the generation log" });
}

export async function fetchChatSettings(): Promise<ChatSettings> {
  return request<ChatSettings>("/api/chat/settings", { fallback: "Couldn't read the prompt suggestions setting" });
}

export async function postChatSettings(promptSuggestions: boolean): Promise<void> {
  await requestVoid("/api/chat/settings", {
    method: "POST",
    body: { promptSuggestions } satisfies ChatSettings,
    fallback: "Couldn't save the prompt suggestions setting",
  });
}

export async function fetchFileTypeSettings(): Promise<FileTypeSettings> {
  return request<FileTypeSettings>("/api/file-type-settings", { fallback: "Failed to load the file types setting" });
}

export async function postFileTypeSettings(showAllFileTypes: boolean): Promise<void> {
  await requestVoid("/api/file-type-settings", {
    method: "POST",
    body: { showAllFileTypes } satisfies FileTypeSettings,
    fallback: "Couldn't save the file types setting",
  });
}

export async function fetchFileMigrationSettings(): Promise<FileMigrationSettings> {
  return request<FileMigrationSettings>("/api/file-migration-settings", {
    fallback: "Failed to load the Automatic file migration setting",
  });
}

export async function postFileMigrationSettings(migrateFiles: boolean): Promise<void> {
  await requestVoid("/api/file-migration-settings", {
    method: "POST",
    body: { migrateFiles } satisfies FileMigrationSettings,
    fallback: "Couldn't save the Automatic file migration setting",
  });
}

export async function postSetOrder(dir: string, order: string[]): Promise<void> {
  await requestVoid("/api/space/order", {
    method: "POST",
    body: { dir, order } satisfies SetOrderRequestBody,
    fallback: "Reorder failed",
  });
}

export async function postSetSort(dir: string, sort: SetSortRequestBody["sort"], order?: string[]): Promise<void> {
  await requestVoid("/api/space/sort", {
    method: "POST",
    body: { dir, sort, order } satisfies SetSortRequestBody,
    fallback: "Changing the sort order failed",
  });
}

export async function postLocalSort(
  dir: string,
  sort: LocalSortRequestBody["sort"],
  arrangement?: LocalSortRequestBody["arrangement"],
): Promise<void> {
  await requestVoid("/api/space/local-sort", {
    method: "POST",
    body: { dir, sort, arrangement } satisfies LocalSortRequestBody,
    fallback: "Changing the sort failed",
  });
}

export async function postTableLayout(path: string, layout: TableLayoutRequestBody["layout"]): Promise<void> {
  await requestVoid("/api/space/table-layout", {
    method: "POST",
    body: { path, layout } satisfies TableLayoutRequestBody,
    fallback: "Changing the layout failed",
  });
}

/** The Flows naming a Table column, as space paths: each changed to name
 * the column's new id when `apply` is set, before the Table's own save. */
export async function changeTableColumnId(body: TableColumnIdRequestBody): Promise<string[]> {
  const { flows } = await request<TableColumnIdResponse>("/api/space/table-column-id", {
    method: "POST",
    body: body satisfies TableColumnIdRequestBody,
    fallback: "Changing the column's id failed",
  });
  return flows;
}

export async function postFlowAppMode(path: string, appMode: boolean): Promise<void> {
  await requestVoid("/api/space/flow-app-mode", {
    method: "POST",
    body: { path, appMode } satisfies FlowAppModeRequestBody,
    fallback: "Remembering App mode failed",
  });
}

/** The folder a frame of the clip at `clip`, seen in `context`, saves to by
 * default. */
export async function fetchFrameFolder(clip: string, context: string): Promise<string> {
  const query = `clip=${encodeURIComponent(clip)}&context=${encodeURIComponent(context)}`;
  const answer = await request<FrameFolderResponse>(`/api/space/frame-folder?${query}`, {
    fallback: "Reading the frame folder failed",
  });
  return answer.folder;
}

export async function postFrameFolder(context: string, folder: string): Promise<void> {
  await requestVoid("/api/space/frame-folder", {
    method: "POST",
    body: { context, folder } satisfies FrameFolderRequestBody,
    fallback: "Remembering the frame folder failed",
  });
}

/** What this install keeps for `context`. */
export async function fetchContextPicks(context: string): Promise<ContextPicksResponse> {
  return request<ContextPicksResponse>(`/api/space/context-picks?context=${encodeURIComponent(context)}`, {
    fallback: "Reading the picks failed",
  });
}

export async function postContextPicks(change: ContextPicksRequestBody): Promise<void> {
  await requestVoid("/api/space/context-picks", {
    method: "POST",
    body: change,
    fallback: "Keeping the picks failed",
  });
}

export async function fetchSortKeys(dir: string): Promise<string[]> {
  const body = await request<SortKeysResponse>(`/api/space/sort-keys?dir=${encodeURIComponent(dir)}`, {
    fallback: "Failed to load properties",
  });
  return body.keys;
}

export async function fetchSpaceGraph(): Promise<SpaceGraphResponse> {
  return request<SpaceGraphResponse>("/api/space/graph", { fallback: "Failed to load the graph" });
}

export async function fetchSpaceTags(): Promise<SpaceTagsResponse> {
  return request<SpaceTagsResponse>("/api/space/tags", { fallback: "Failed to load the tags" });
}

export async function postSpaceTagChange(change: SpaceTagChangeRequestBody): Promise<SpaceTagsResponse> {
  return request<SpaceTagsResponse>("/api/space/tags", {
    method: "POST",
    body: change satisfies SpaceTagChangeRequestBody,
    fallback: "Changing the tag failed",
  });
}

export async function postPropertyType(body: PropertyTypeRequestBody): Promise<PropertyTypesResponse> {
  return request<PropertyTypesResponse>("/api/space/property-type", {
    method: "POST",
    body: body satisfies PropertyTypeRequestBody,
    fallback: "Setting the property type failed",
  });
}

export async function fetchPropertyValues(path: string, key: string): Promise<PropertyValuesResponse> {
  const query = new URLSearchParams({ path, key });
  return request<PropertyValuesResponse>(`/api/space/property-values?${query}`, {
    fallback: "Failed to load the values in use",
  });
}

export async function fetchSpaceBookmarks(): Promise<SpaceBookmarksResponse> {
  return request<SpaceBookmarksResponse>("/api/space/bookmarks", { fallback: "Failed to load the bookmarks" });
}

export async function postSpaceBookmarkChange(change: SpaceBookmarkChangeRequestBody): Promise<SpaceBookmarksResponse> {
  return request<SpaceBookmarksResponse>("/api/space/bookmarks", {
    method: "POST",
    body: change satisfies SpaceBookmarkChangeRequestBody,
    fallback: "Changing the bookmarks failed",
  });
}

export async function fetchSpacePresets(): Promise<SpacePresetsResponse> {
  return request<SpacePresetsResponse>("/api/space/presets", { fallback: "Failed to load the presets" });
}

export async function postSpacePresetChange(change: SpacePresetChangeRequestBody): Promise<SpacePresetsResponse> {
  return request<SpacePresetsResponse>("/api/space/presets", {
    method: "POST",
    body: change satisfies SpacePresetChangeRequestBody,
    fallback: "Changing the presets failed",
  });
}

export async function fetchLayout(signal?: AbortSignal): Promise<LayoutResponse> {
  return request<LayoutResponse>("/api/space/layout", { fallback: "Failed to load the layout", signal });
}

export async function postSetFolderState(collapsedFolders: string[], expandedFolders: string[]): Promise<void> {
  await requestVoid("/api/space/layout", {
    method: "POST",
    body: { collapsedFolders, expandedFolders } satisfies LayoutRequestBody,
    fallback: "Saving the layout failed",
  });
}

/** Every folded bookmark group, each by its names from the top. */
export async function postFoldedBookmarkGroups(foldedBookmarkGroups: string[][]): Promise<void> {
  await requestVoid("/api/space/layout", {
    method: "POST",
    body: { foldedBookmarkGroups } satisfies LayoutRequestBody,
    fallback: "Saving the layout failed",
  });
}

/** The folder the Space tree is zoomed into, "" for the whole space. */
export async function postZoomedFolder(zoomedFolder: string): Promise<void> {
  await requestVoid("/api/space/layout", {
    method: "POST",
    body: { zoomedFolder } satisfies LayoutRequestBody,
    fallback: "Saving the layout failed",
  });
}

export async function postSetGroups(groups: LayoutGroup[], focusedGroup: number, recent: RecentEntry[]): Promise<void> {
  await requestVoid("/api/space/layout", {
    method: "POST",
    body: { groups, focusedGroup, recent } satisfies LayoutRequestBody,
    fallback: "Saving the layout failed",
  });
}

// Every read says whether its file is locked against saving, so each one is
// noted for the tabs that show it.
export async function fetchFile(filePath: string): Promise<FileResponse> {
  const file = await request<FileResponse>(`/api/file?path=${encodeURIComponent(filePath)}`, {
    fallback: "Failed to load file",
  });
  noteDocumentLock(filePath, "locked" in file ? file.locked : undefined);
  return file;
}

/** The file as the space keeps it, whatever change to it waits for review. */
export function fetchKeptFile(filePath: string): Promise<FileResponse> {
  return request<FileResponse>(`/api/file?kept=1&path=${encodeURIComponent(filePath)}`, {
    fallback: "Failed to load file",
  });
}

// Thrown when the file no longer has the revision the save named:
// something else wrote it since this copy was read, and nothing was written.
// Unlike every other failure, retrying the same save can never succeed.
export class SaveConflictError extends ApiError {
  constructor(message: string, status: number, body?: Record<string, unknown>) {
    super(message, status, body);
    this.name = "SaveConflictError";
  }
}

// `baseRevision` is the revision `content` was composed from; without one the
// write is unconditional. The reply's revision is the base for the next save.
export async function putFile(
  filePath: string,
  content: string,
  baseRevision?: string,
  source?: Pick<
    PutFileRequestBody,
    "source" | "sourceRef" | "operation" | "canvasImport" | "canvasPixels" | "canvasRelease" | "canvasVersion"
  >,
): Promise<PutFileResponse> {
  // A failed write throws, like every other call here. Everything that
  // writes a document goes through saveQueue, which catches this and retries
  // — or, for a SaveConflictError, holds the content until the user
  // decides.
  //
  // A skill's file saves through the skills' route, as /api/file refuses a
  // hidden entry, so this one queue writes both.
  const url = isSkillAddress(filePath)
    ? `/api/space/skills/file?address=${encodeURIComponent(filePath)}`
    : `/api/file?path=${encodeURIComponent(filePath)}`;
  return request<PutFileResponse>(url, {
    method: "PUT",
    body: { content, baseRevision, ...source } satisfies PutFileRequestBody,
    fallback: "Write failed",
    error: (message, body, status) =>
      status === 409 ? new SaveConflictError(message, status, body) : new ApiError(message, status, body),
  });
}

// The raw-bytes route: an `<img>` src, or a fetch of the bytes themselves.
// `version` makes a new address when its bytes change.
export function rawFileUrl(path: string, version?: string): string {
  const v = version === undefined ? "" : `&v=${encodeURIComponent(version)}`;
  return `/api/file/raw?path=${encodeURIComponent(path)}${v}`;
}

// Any file's bytes, for a drop outside the window to save.
export function downloadFileUrl(path: string): string {
  return `/api/file/download?path=${encodeURIComponent(path)}`;
}

// The path a raw-bytes address names, resolved against this page, or
// undefined for any other address. Comparing origins is the caller's.
export function rawFilePath(url: URL): string | undefined {
  return url.pathname === "/api/file/raw" ? (url.searchParams.get("path") ?? undefined) : undefined;
}

/** The reply whatever its status, for a caller with its own words for a
 * failure. */
export async function fetchFileRaw(path: string): Promise<Response> {
  return spaceFetch(rawFileUrl(path));
}

// What a tab reads of a file's bytes, from the address `urlOf` gives its path.
// A refusal throws the server's words, which the tab shows.
function bytesReads(urlOf: (path: string) => string) {
  async function fetchFile(path: string): Promise<Response> {
    const response = await spaceFetch(urlOf(path));
    if (!response.ok) throw await readError(response, { fallback: "Couldn't read the file" });
    return response;
  }
  return {
    rawFileUrl: urlOf,
    fetchFile,
    /** Undefined where the answer names no size. A refused HEAD carries no
     * words, so a GET asks for them. */
    async fileSize(path: string): Promise<number | undefined> {
      const head = await spaceFetch(urlOf(path), { method: "HEAD" });
      const { body, headers } = head.ok ? head : await fetchFile(path);
      void body?.cancel();
      const length = headers.get("content-length");
      return length === null ? undefined : Number(length);
    },
  };
}

/** What the media, PDF and LUT panes read of a file's bytes. */
export const mediaReads = bytesReads(rawFileUrl);

/** A LUT file's bytes: one's by its rooted path, or one Pragma ships by its
 * address. */
export async function fetchLutRaw(path: string): Promise<Response> {
  return isPragmaLut(path) ? spaceFetch(`/api/luts/raw?path=${encodeURIComponent(path)}`) : fetchFileRaw(path);
}

// A raster image as a canvas draws its layer: its first frame when it moves.
// `version` makes a new address when its bytes change.
export function stillFileUrl(path: string, version: string): string {
  return `/api/file/still?path=${encodeURIComponent(path)}&v=${encodeURIComponent(version)}`;
}

// A canvas's flattened image, a PNG; `version` as the listing names it.
export function canvasPictureUrl(path: string, version?: string): string {
  const v = version === undefined ? "" : `&v=${encodeURIComponent(version)}`;
  return `/api/canvas/picture?path=${encodeURIComponent(path)}${v}`;
}

// One layer of the canvas saved at `revision` as it shows alone, a PNG of the
// canvas's size; `at` is its place among the layers.
export async function fetchCanvasLayerPicture(path: string, revision: string, at: readonly number[]): Promise<Blob> {
  const query = `&revision=${encodeURIComponent(revision)}&layer=${at.join(".")}`;
  const response = await spaceFetch(canvasPictureUrl(path) + query);
  if (!response.ok) throw await readError(response, { fallback: "Couldn't draw the layer" });
  return response.blob();
}

// A smaller copy of a canvas's flattened image, a WebP, for a gallery.
export function canvasCopyUrl(path: string, copy: CanvasCopy, version: string): string {
  return `${canvasPictureUrl(path, version)}&copy=${copy}`;
}

// The tile's copy the host still holds at `version`, from before an edit.
export function heldCanvasTileUrl(path: string, version: string): string {
  return `${canvasPictureUrl(path)}&copy=tile&held=${encodeURIComponent(version)}`;
}

// Opening the editor must never trigger a full render to make a thumbnail.
export function cachedCanvasTileUrl(path: string, revision: string): string {
  return `${canvasPictureUrl(path)}&copy=tile&held=current&revision=${encodeURIComponent(revision)}`;
}

export async function putCanvasTile(
  path: string,
  revision: string,
  sources: CanvasTileSources,
  tile: Blob,
): Promise<void> {
  const body = new FormData();
  body.set("sources", JSON.stringify(sources));
  body.set("tile", tile, "tile.webp");
  const query = new URLSearchParams({ path, revision });
  const response = await spaceFetch(`/api/canvas/tile?${query}`, { method: "PUT", body });
  if (!response.ok) throw await readError(response, { fallback: "Couldn't cache the canvas thumbnail" });
}

// The space's canvases edited last, newest first.
export async function fetchRecentCanvases(): Promise<RecentCanvasesResponse> {
  return request<RecentCanvasesResponse>("/api/canvas/recent", { fallback: "Failed to list the canvases" });
}

// Why the canvas at `path` has no picture, in the host's words.
export async function getCanvasProblem(path: string): Promise<string> {
  const response = await spaceFetch(canvasPictureUrl(path));
  const said = response.ok ? "" : await response.text();
  if (response.ok) void response.body?.cancel();
  return said || "The canvas couldn't be drawn.";
}

// Where each layer path in `srcs` lands, read from the canvas at `path`: an
// image, a font file, a LUT file or a 3D model. Those also in `extruded` come
// with a digest of their contents.
export async function fetchCanvasImages(
  path: string,
  srcs: readonly string[],
  extruded: readonly string[] = [],
): Promise<CanvasImagesResponse> {
  const listed = (name: string, paths: readonly string[]) =>
    paths.map((src) => `&${name}=${encodeURIComponent(src)}`).join("");
  const query = listed("src", srcs) + listed("digest", extruded);
  return request<CanvasImagesResponse>(`/api/canvas/images?path=${encodeURIComponent(path)}${query}`, {
    fallback: "Failed to find the canvas's images",
  });
}

export async function fetchCanvasDigests(
  path: string,
  srcs: readonly string[],
): Promise<CanvasDigestsResponse["digests"]> {
  const query = srcs.map((src) => `&src=${encodeURIComponent(src)}`).join("");
  const { digests } = await request<CanvasDigestsResponse>(
    `/api/canvas/digests?path=${encodeURIComponent(path)}${query}`,
    { fallback: "Failed to read the canvas's files" },
  );
  return digests;
}

// The bytes stay staged until the corresponding save supplies the layer.
export async function postCanvasImport(path: string, file: File, baseRevision: string): Promise<CanvasImportResponse> {
  // Keep the desktop name out of both the request URL and the stored image path.
  const name = randomId() + splitDocumentName(file.name).extension;
  const query = new URLSearchParams({ path, name, baseRevision });
  const response = await spaceFetch(`/api/canvas/import?${query}`, { method: "POST", body: file });
  if (!response.ok) throw await readError(response, { fallback: `Couldn't import "${file.name}"` });
  return response.json() as Promise<CanvasImportResponse>;
}

// A copy of the file a layer links, held the same way: `src` is the path as the
// layer writes it.
export function postCanvasEmbed(path: string, revision: string, src: string): Promise<CanvasEmbedResponse> {
  return request<CanvasEmbedResponse>("/api/canvas/embed", {
    method: "POST",
    body: { path, revision, src } satisfies CanvasEmbedRequestBody,
    fallback: "Couldn't embed that file",
  });
}

export function postCanvasMerge(
  path: string,
  revision: string,
  at: readonly number[],
  count: number,
): Promise<CanvasImportResponse> {
  return request<CanvasImportResponse>("/api/canvas/merge", {
    method: "POST",
    body: { path, revision, at, count } satisfies CanvasMergeLayersRequestBody,
    fallback: "Couldn't merge the selected layers",
  });
}

// Holds a painted image on the host until the save that names it.
export async function postPaintedImage(path: string, name: string, image: Blob): Promise<void> {
  const query = new URLSearchParams({ path, name });
  const response = await spaceFetch(`/api/canvas/pixels?${query}`, { method: "POST", body: image });
  if (!response.ok) throw await readError(response, { fallback: "The painted layer couldn't be saved" });
}

/** The area of a canvas painted anew, as the picture of a layer of its own.
 * `signal` stops the model too, where its provider can be stopped. */
export async function postCanvasFill(body: CanvasFillRequestBody, signal: AbortSignal): Promise<CanvasFillResponse> {
  return request<CanvasFillResponse>("/api/canvas/fill", {
    method: "POST",
    body,
    signal,
    fallback: "Failed to fill the selection",
  });
}

// The installed font families a canvas's text can be set in.
export async function fetchCanvasFonts(): Promise<CanvasFontsResponse> {
  return request<CanvasFontsResponse>("/api/canvas/fonts", { fallback: "Failed to list the installed fonts" });
}

export async function fetchCanvasTextOutlines(
  body: CanvasTextOutlinesRequestBody,
  signal: AbortSignal,
): Promise<CanvasTextOutlinesResponse> {
  return request<CanvasTextOutlinesResponse>("/api/canvas/text-outlines", {
    method: "POST",
    body,
    signal,
    fallback: "Failed to draw the canvas text",
  });
}

// The images the canvas at the rooted path `path` draws now, by the address
// a grant to read each names.
export async function fetchCanvasLayers(path: string): Promise<CanvasLayerRead[]> {
  const { layers } = await request<CanvasLayersResponse>(`/api/canvas/layers?path=${encodeURIComponent(path)}`, {
    fallback: "Failed to read the canvas's layers",
  });
  return layers;
}

export function thumbnailUrl(path: string): string {
  return `/api/file/thumbnail?path=${encodeURIComponent(path)}`;
}

export async function fetchThumbnail(path: string): Promise<Response> {
  return spaceFetch(thumbnailUrl(path));
}

/** Facts for a clip the browser couldn't decode, read by the host from its
 * header and kept in place of a thumbnail for `version`. */
export async function postClipFacts(path: string, version: string): Promise<ClipFactsResponse> {
  return request<ClipFactsResponse>(
    `/api/file/thumbnail-facts?path=${encodeURIComponent(path)}&version=${encodeURIComponent(version)}`,
    { method: "POST", fallback: "Couldn't read the clip's header" },
  );
}

export async function fetchThumbnailUsage(): Promise<ThumbnailUsageResponse> {
  return request<ThumbnailUsageResponse>("/api/thumbnails", { fallback: "Couldn't measure the thumbnails" });
}

export async function postClearThumbnails(): Promise<void> {
  await requestVoid("/api/thumbnails/clear", { method: "POST", fallback: "Couldn't clear the thumbnails" });
}

/** Stores a thumbnail made from the file at `version` (its folder listing's
 * own token), with what was decoded of the file. A 409 means the file changed
 * since; the thumbnail just made still shows, and the next listing makes
 * another. */
export async function putThumbnail(
  path: string,
  version: string,
  { image, width, height, duration }: { image: Blob; width: number; height: number; duration?: number },
): Promise<void> {
  const facts = `&width=${width}&height=${height}${duration === undefined ? "" : `&duration=${duration}`}`;
  const response = await spaceFetch(`${thumbnailUrl(path)}&version=${encodeURIComponent(version)}${facts}`, {
    method: "PUT",
    headers: { "content-type": image.type || "application/octet-stream" },
    body: image,
  });
  if (!response.ok) throw await readError(response, { fallback: "Thumbnail upload failed" });
}

function waveformUrl(path: string): string {
  return `/api/file/waveform?path=${encodeURIComponent(path)}`;
}

/** What the host keeps of an audio file's waveform: its bytes, word that
 * none can be made, or nothing yet, with the version a new one is made from. */
export type HeldWaveform =
  | { state: "held"; bytes: Uint8Array; version: string | undefined }
  | { state: "none" }
  | { state: "absent"; version: string };

export async function fetchWaveform(path: string): Promise<HeldWaveform> {
  const response = await spaceFetch(waveformUrl(path));
  if (response.status === 204) return { state: "none" };
  if (response.ok) {
    // Its entity tag is the version it was made from.
    const version = response.headers.get("etag")?.replaceAll('"', "") || undefined;
    return { state: "held", bytes: new Uint8Array(await response.arrayBuffer()), version };
  }
  const version = response.headers.get(FILE_VERSION_HEADER);
  if (response.status === 404 && version) return { state: "absent", version };
  throw await readError(response, { fallback: "Couldn't read the waveform" });
}

/** Stores a waveform made from the file at `version`, or with `null` word
 * that none can be made. A 409 means the file changed since. */
export async function putWaveform(path: string, version: string, bytes: Uint8Array | null): Promise<void> {
  const query = `${waveformUrl(path)}&version=${encodeURIComponent(version)}${bytes ? "" : "&none=1"}`;
  const response = await spaceFetch(query, {
    method: "PUT",
    headers: { "content-type": "application/octet-stream" },
    body: bytes ? new Blob([bytes as Uint8Array<ArrayBuffer>]) : null,
  });
  if (!response.ok) throw await readError(response, { fallback: "Waveform upload failed" });
}

export async function getAudioFormat(path: string): Promise<AudioFormatResponse> {
  return request<AudioFormatResponse>(`/api/file/audio-format?path=${encodeURIComponent(path)}`, {
    fallback: "Header read failed",
  });
}

export async function getFileSha256(path: string, signal?: AbortSignal): Promise<string> {
  const { sha256 } = await request<FileSha256Response>(`/api/file/sha256?path=${encodeURIComponent(path)}`, {
    fallback: "Hash failed",
    signal,
  });
  return sha256;
}

export async function getFileInfo(path: string): Promise<FileInfoResponse> {
  return request<FileInfoResponse>(`/api/file/info?path=${encodeURIComponent(path)}`, { fallback: "Stat failed" });
}

export async function getSystemPath(path: string): Promise<string> {
  const query = `/api/file/system-path?path=${encodeURIComponent(path)}`;
  return (await request<SystemPathResponse>(query, { fallback: "No place on disk" })).systemPath;
}

export async function getFileDescription(path: string): Promise<string | undefined> {
  const { description } = await request<FileDescriptionResponse>(
    `/api/file/description?path=${encodeURIComponent(path)}`,
    { fallback: "Description read failed" },
  );
  return description;
}

export async function getBacklinks(path: string): Promise<Backlink[]> {
  const { backlinks } = await request<BacklinksResponse>(`/api/file/backlinks?path=${encodeURIComponent(path)}`, {
    fallback: "Backlinks read failed",
  });
  return backlinks;
}

export function fetchRelatedPassages(body: RelatedPassagesRequest, signal: AbortSignal): Promise<PassageResults> {
  return request<PassageResults>("/api/file/related", {
    method: "POST",
    body,
    signal,
    fallback: "Couldn't find related passages",
  });
}

export async function getPixelFormat(path: string): Promise<PixelFormatResponse> {
  return request<PixelFormatResponse>(`/api/file/pixel-format?path=${encodeURIComponent(path)}`, {
    fallback: "Header read failed",
  });
}

export async function getVideoFormat(path: string): Promise<ClipHeaderResponse> {
  return request<ClipHeaderResponse>(`/api/file/video-format?path=${encodeURIComponent(path)}`, {
    fallback: "Header read failed",
  });
}

// What a Flow may touch, asked of the server: one call family for every
// document kind, `kind` naming whose declarations and grants the server
// checks. A sandboxed frame's opaque origin can't reach these, so the parent
// calls them once it has validated the request; Flow nodes run trusted in the
// page and call them directly.
//
// A space image pick never comes here: the host-owned picker reads it
// through /api/file/raw.

export async function requestFlowRead(
  kind: AccessKind,
  path: string,
  targetPath: string,
  run?: string,
): Promise<FlowReadResult> {
  return request<FlowReadResult>("/api/flow/read", {
    method: "POST",
    body: { kind, path, targetPath, ...(run !== undefined ? { run } : {}) } satisfies FlowReadRequestBody,
    fallback: "Read failed",
  });
}

/** The bytes of an image a run passes by reference, its steps drawn. */
export async function requestFlowImage(
  kind: AccessKind,
  path: string,
  image: MediaGraph,
  run?: string,
): Promise<FlowImageResponse> {
  return request<FlowImageResponse>("/api/flow/image", {
    method: "POST",
    body: { kind, path, image, ...(run !== undefined ? { run } : {}) } satisfies FlowImageRequestBody,
    fallback: "Couldn't read the image",
  });
}

export async function requestFlowCanvasPicture(
  body: FlowCanvasPictureRequestBody,
  signal?: AbortSignal,
): Promise<FlowCanvasPictureResponse> {
  return request<FlowCanvasPictureResponse>("/api/flow/canvas-picture", {
    method: "POST",
    body,
    signal,
    fallback: "Couldn't draw the canvas",
  });
}

export async function requestFlowDependencies(
  path: string,
  nodeIds: string[],
  picked: string[],
  now: string,
  signal?: AbortSignal,
): Promise<FlowDependenciesResponse> {
  return request<FlowDependenciesResponse>("/api/flow/dependencies", {
    method: "POST",
    body: { kind: "flow", path, nodeIds, picked, now } satisfies FlowDependenciesRequestBody,
    signal,
    fallback: "Couldn't check the Flow's dependencies",
  });
}

export async function requestFlowClassRows(
  kind: AccessKind,
  path: string,
  targetPath: string,
  query: ClassQuery,
  run?: string,
): Promise<FlowClassRowsResponse> {
  return request<FlowClassRowsResponse>("/api/flow/class-rows", {
    method: "POST",
    body: {
      kind,
      path,
      targetPath,
      query,
      ...(run !== undefined ? { run } : {}),
    } satisfies FlowClassRowsRequestBody,
    fallback: "Couldn't read the Class",
  });
}

export async function requestFlowMatchDocuments(
  kind: AccessKind,
  path: string,
  targetPath: string,
  text: string,
): Promise<FlowMatchDocumentsResponse> {
  return request<FlowMatchDocumentsResponse>("/api/flow/match-documents", {
    method: "POST",
    body: { kind, path, targetPath, text } satisfies FlowMatchDocumentsRequestBody,
    fallback: "Couldn't match the documents",
  });
}

export async function requestFlowReferenceNotes(
  kind: AccessKind,
  path: string,
  node: string,
  query: ReferenceQuery,
  run?: string,
): Promise<FlowReferenceNotesResponse> {
  return request<FlowReferenceNotesResponse>("/api/flow/reference-notes", {
    method: "POST",
    body: { kind, path, node, ...query, run } satisfies FlowReferenceNotesRequestBody,
    fallback: "Couldn't resolve references",
  });
}

/** A run's start or end, for the space's generation log. */
export async function logRun(body: RunLogRequestBody): Promise<void> {
  await requestVoid("/api/generations/runs", { method: "POST", body, fallback: "Couldn't log the run" });
}

export async function requestFlowWrite(
  kind: AccessKind,
  path: string,
  targetPath: string,
  content: string,
): Promise<void> {
  await requestVoid("/api/flow/write", {
    method: "POST",
    body: { kind, path, targetPath, content } satisfies FlowWriteRequestBody,
    fallback: "Write failed",
  });
}

export async function requestFlowAddRow(
  kind: AccessKind,
  path: string,
  targetPath: string,
  values: Record<string, string>,
): Promise<AddRowResponse> {
  return request<AddRowResponse>("/api/flow/add-row", {
    method: "POST",
    body: { kind, path, targetPath, values } satisfies FlowAddRowRequestBody,
    fallback: "Adding the row failed",
  });
}

export async function requestFlowWriteTable(
  kind: AccessKind,
  path: string,
  targetPath: string,
  shape: TableShape,
  rows: Record<string, string>[],
): Promise<WriteTableResponse> {
  return request<WriteTableResponse>("/api/flow/write-table", {
    method: "POST",
    body: { kind, path, targetPath, shape, rows } satisfies FlowWriteTableRequestBody,
    fallback: "Writing the Table failed",
  });
}

export async function requestFlowSaveImage(
  kind: AccessKind,
  path: string,
  saving: Omit<FlowSaveImageRequestBody, keyof FlowRequestBody>,
): Promise<FlowSaveImageResponse> {
  return request<FlowSaveImageResponse>("/api/flow/save-image", {
    method: "POST",
    body: { kind, path, ...saving } satisfies FlowSaveImageRequestBody,
    fallback: "Saving the image failed",
  });
}

export async function requestFlowUpdateRow(
  kind: AccessKind,
  path: string,
  targetPath: string,
  change: Pick<FlowUpdateRowRequestBody, "match" | "place" | "id" | "onlyUnchanged" | "values">,
): Promise<UpdateRowResponse> {
  return request<UpdateRowResponse>("/api/flow/update-row", {
    method: "POST",
    body: { kind, path, targetPath, ...change } satisfies FlowUpdateRowRequestBody,
    fallback: "Updating the row failed",
  });
}

export async function requestFlowAddToNote(
  kind: AccessKind,
  path: string,
  targetPath: string,
  text: string,
  affixMode: AffixMode,
): Promise<void> {
  await requestVoid("/api/flow/add-to-note", {
    method: "POST",
    body: { kind, path, targetPath, text, affixMode } satisfies FlowAddToNoteRequestBody,
    fallback: "Adding to the note failed",
  });
}

export async function requestFlowGrant(kind: AccessKind, path: string, capabilityKey: string): Promise<void> {
  await requestVoid("/api/flow/grant", {
    method: "POST",
    body: { kind, path, capabilityKey } satisfies FlowGrantRequestBody,
    fallback: "Grant failed",
  });
}

export async function requestFlowRevoke(kind: AccessKind, path: string, capabilityKey: string): Promise<void> {
  await requestVoid("/api/flow/revoke", {
    method: "POST",
    body: { kind, path, capabilityKey } satisfies FlowGrantRequestBody,
    fallback: "Revoke failed",
  });
}

export async function requestFlowUnattended(
  kind: AccessKind,
  path: string,
  allowed: boolean,
  until?: string,
): Promise<void> {
  await requestVoid("/api/flow/unattended", {
    method: "POST",
    body: { kind, path, allowed, until } satisfies FlowUnattendedRequestBody,
    fallback: "Couldn't change unattended runs",
  });
}

// A generation's Console entry is the run's to write: this module stays DOM-
// and closure-free.
export async function requestFlowGenerate(
  kind: AccessKind,
  path: string,
  body: GenerateRequestBody,
  signal?: AbortSignal,
): Promise<GenerateResponse> {
  return request<GenerateResponse>("/api/flow/generate", {
    method: "POST",
    body: { kind, path, ...body } satisfies FlowGenerateRequestBody,
    fallback: "Generate failed",
    signal,
  });
}

// What a generation's context would send from, asked before the call so a
// run can ask the user once for every scope not yet allowed.
export async function requestFlowContextScopes(
  kind: AccessKind,
  path: string,
  context: string,
  signal?: AbortSignal,
): Promise<ContextScopesResponse> {
  return request<ContextScopesResponse>("/api/flow/context-scopes", {
    method: "POST",
    body: { kind, path, context } satisfies FlowContextScopesRequestBody,
    fallback: "Couldn't read what the context would send",
    signal,
  });
}

export async function requestFlowGenerateOptions(
  kind: AccessKind,
  path: string,
  body: GenerateOptionsRequestBody,
  signal?: AbortSignal,
): Promise<GenerateOptionsResponse> {
  return request<GenerateOptionsResponse>("/api/flow/generate-options", {
    method: "POST",
    body: { kind, path, ...body } satisfies FlowGenerateOptionsRequestBody,
    fallback: "Generate failed",
    signal,
  });
}

export async function requestFlowGenerateObjects(
  kind: AccessKind,
  path: string,
  body: GenerateObjectsRequestBody,
  signal?: AbortSignal,
): Promise<GenerateObjectsResponse> {
  return request<GenerateObjectsResponse>("/api/flow/generate-objects", {
    method: "POST",
    body: { kind, path, ...body } satisfies FlowGenerateObjectsRequestBody,
    fallback: "Generate failed",
    signal,
  });
}

export async function requestFlowGenerateImage(
  kind: AccessKind,
  path: string,
  body: GenerateImageRequestBody,
  signal?: AbortSignal,
): Promise<GenerateImageRouteResponse> {
  return request<GenerateImageRouteResponse>("/api/flow/generate-image", {
    method: "POST",
    body: { kind, path, ...body } satisfies FlowGenerateImageRequestBody,
    fallback: "Image generation failed",
    signal,
  });
}

/** The newest image made of these inputs, or null with none. Unlike the
 * request above, it never makes one. */
export async function requestFlowFindImage(
  kind: AccessKind,
  path: string,
  body: GenerateImageRequestBody,
): Promise<FlowFindImageResponse> {
  return request<FlowFindImageResponse>("/api/flow/find-image", {
    method: "POST",
    body: { kind, path, ...body } satisfies FlowGenerateImageRequestBody,
    fallback: "Couldn't look for the image",
  });
}

/** The clip already there for these inputs, or the job making it, which the
 * caller then waits on through /api/jobs. */
export async function requestFlowGenerateVideo(
  kind: AccessKind,
  path: string,
  body: GenerateVideoRequestBody,
  signal?: AbortSignal,
): Promise<GenerateVideoRouteResponse> {
  return request<GenerateVideoRouteResponse>("/api/flow/generate-video", {
    method: "POST",
    body: { kind, path, ...body } satisfies FlowGenerateVideoRequestBody,
    fallback: "Video generation failed",
    signal,
  });
}

export async function requestFlowFindVideo(
  kind: AccessKind,
  path: string,
  body: GenerateVideoRequestBody,
): Promise<FlowFindVideoResponse> {
  return request<FlowFindVideoResponse>("/api/flow/find-video", {
    method: "POST",
    body: { kind, path, ...body } satisfies FlowGenerateVideoRequestBody,
    fallback: "Couldn't look for the clip",
  });
}

/** A file the focused pane points at apart from its own: the one its preview
 * shows, or a gallery's selected tile. */
export interface SelectedFile {
  path: string;
  previewing: boolean;
}

// Mirrors the server's EditorContext (chatHandler.ts): the assistant's context
// is keyed off what the editor pane is actually showing, never the
// possibly-stale active path, which would let an open image's bytes (or a
// file a pane renders) be handed to edit_current_document.
//
// `file` goes with any view: the file a gallery has selected, or previews.
export type ChatViewContext = (
  | { view: "document"; path: string; selection?: SelectedRange }
  | { view: "folder"; path: string }
  | { view: "image"; path: string }
  | { view: "video"; path: string }
  | { view: "audio"; path: string }
  | { view: "lut"; path: string }
  | { view: "pdf"; path: string }
  | { view: "applet"; path: string }
  | { view: "flow"; path: string; node?: string }
  | { view: "table"; path: string }
  | { view: "class"; path: string }
  | { view: "canvas"; path: string }
  | { view: "none" }
) & { file?: SelectedFile };

// "none" names no parameter: a request without one is a turn with no file open.
const CHAT_VIEW_QUERY_PARAM: Record<Exclude<ChatViewContext["view"], "none">, string> = {
  document: "path",
  folder: "folderPath",
  image: "imagePath",
  video: "videoPath",
  audio: "audioPath",
  lut: "lutPath",
  pdf: "pdfPath",
  applet: "appletPath",
  flow: "flowPath",
  table: "tablePath",
  class: "classPath",
  canvas: "canvasPath",
};

function selectionQuery(context: ChatViewContext): string {
  if (context.view === "flow" && context.node !== undefined) return `&node=${encodeURIComponent(context.node)}`;
  const selection = context.view === "document" ? context.selection : undefined;
  return selection ? `&selection=${formatSelectedRange(selection)}` : "";
}

// Appended rather than built with URLSearchParams so the path keeps its
// percent-encoding: a space path with a space in it has to survive the trip,
// and URLSearchParams would spell that space as `+`. The tab beside carries
// no selection: the hint is the focused tab's.
function chatViewQuery(context: ChatViewContext, beside: ChatViewContext | undefined): string {
  const params: string[] = [];
  if (context.view !== "none") {
    params.push(`${CHAT_VIEW_QUERY_PARAM[context.view]}=${encodeURIComponent(context.path)}${selectionQuery(context)}`);
  }
  if (context.file) {
    const previewing = context.file.previewing ? "&previewing=1" : "";
    params.push(`selectedFile=${encodeURIComponent(context.file.path)}${previewing}`);
  }
  if (beside && beside.view !== "none") {
    params.push(`${besideParam(CHAT_VIEW_QUERY_PARAM[beside.view])}=${encodeURIComponent(beside.path)}`);
  }
  return params.length === 0 ? "" : `?${params.join("&")}`;
}

/** `beside` is the tab the other editor group shows, when it names a file. */
export async function postChat(
  context: ChatViewContext,
  turn: Pick<ChatRequestBody, "thread" | "turn" | "page" | "scope" | "message" | "tabs" | "attached" | "keepModel">,
  models: Pick<ChatRequestBody, "model" | "effort" | "mode"> = {},
  beside?: ChatViewContext,
): Promise<ChatResponse> {
  return request<ChatResponse>(`/api/chat${chatViewQuery(context, beside)}`, {
    method: "POST",
    body: { ...turn, ...models } satisfies ChatRequestBody,
    fallback: "Chat failed",
  });
}

/** Editor hints name entries for the host to check. File access still
 * goes through the tools the host grants to this thread. */
export function postAgentChat(
  {
    thread,
    turn,
    page,
    scope,
    message,
    mode,
    agent,
    agentModel,
    agentImages,
    editor,
  }: Required<Pick<ChatRequestBody, "thread" | "turn" | "scope" | "message" | "mode" | "agent">> &
    Pick<ChatRequestBody, "page" | "editor" | "agentModel" | "agentImages">,
  signal: AbortSignal,
): Promise<ChatResponse> {
  const { focused, beside, selection, node, selectedFile, tabs } = editor ?? {};
  const hasPath = [focused, beside, selectedFile, tabs].some((named) => named !== undefined);
  return request("/api/chat", {
    method: "POST",
    body: {
      thread,
      turn,
      page,
      scope,
      message,
      mode,
      agent,
      agentModel,
      agentImages: agentImages?.map(({ name, data, regions }) => ({ name, data, regions })),
      editor: hasPath ? { focused, beside, selection, node, selectedFile, tabs } : undefined,
    } satisfies ChatRequestBody,
    signal,
    fallback: `${agentName(agent)} failed`,
  });
}

export function postChatStop({ thread, turn }: ChatStopRequestBody): Promise<void> {
  return requestVoid("/api/threads/stop", {
    method: "POST",
    body: { thread, turn },
    fallback: "Could not stop the turn.",
  });
}

/** The next change for this window to make, or undefined when the host has none
 * after a while. */
export async function fetchHandedWrite(page: string, signal: AbortSignal): Promise<HandedWrite | undefined> {
  const response = await apiFetch(`/api/threads/handed?page=${encodeURIComponent(page)}`, {
    signal,
    fallback: "Couldn't ask for the assistant's changes",
  });
  return response.status === 204 ? undefined : response.json();
}

export function postHandedAnswer(operation: string, answer: HandedAnswer): Promise<void> {
  return requestVoid("/api/threads/handed", {
    method: "POST",
    body: { operation, answer } satisfies HandedAnswerRequestBody,
    fallback: "Couldn't answer for the assistant's change",
  });
}

export async function postThreadUndo(id: string, operation: string): Promise<WrittenChange[]> {
  return request<WrittenChange[]>("/api/threads/undo", {
    method: "POST",
    body: { id, operation } satisfies ThreadUndoRequestBody,
    fallback: "Couldn't undo the change",
  });
}

export async function fetchThreads(): Promise<ThreadSummary[]> {
  const { threads } = await request<ThreadListResponse>("/api/threads", { fallback: "Failed to load threads" });
  return threads;
}

export async function fetchThread(id: string): Promise<ThreadLogResponse> {
  return request<ThreadLogResponse>(`/api/threads/open?id=${encodeURIComponent(id)}`, {
    fallback: "Failed to open the thread",
  });
}

export function fetchThreadReview(id: string): Promise<ThreadReviewResponse> {
  return request(`/api/threads/review?id=${encodeURIComponent(id)}`, {
    fallback: "Couldn't load the thread's changes",
  });
}

export function fetchThreadReviewOriginal(id: string, path: string): Promise<ThreadReviewOriginalResponse> {
  const query = new URLSearchParams({ id, path });
  return request(`/api/threads/review/original?${query}`, { fallback: "Couldn't load the space's copy" });
}

export function postThreadReview(body: ThreadReviewRequestBody): Promise<void> {
  return requestVoid("/api/threads/review", { method: "POST", body, fallback: "Couldn't decide the thread's changes" });
}

export function threadRecoveryUrl(id: string, revision: string): string {
  return `/api/threads/recovery?${new URLSearchParams({ id, revision })}`;
}

export function deleteRecoveredEdits(body: ThreadRecoveryDeleteRequestBody): Promise<void> {
  return requestVoid("/api/threads/recovery/delete", {
    method: "POST",
    body,
    fallback: "Couldn't delete the recovered edits",
  });
}

/** Settles once the model has named the thread after its first reply, true for
 * having waited; at once, false, when it isn't naming it. */
export async function waitThreadNamed(id: string): Promise<boolean> {
  const { waited } = await request<ThreadNamedResponse>(`/api/threads/named?id=${encodeURIComponent(id)}`, {
    fallback: "Failed to wait for the thread's title",
  });
  return waited;
}

export async function postChatSuggestion(
  id: string,
  suggestionId: string,
  signal: AbortSignal,
): Promise<string | undefined> {
  const { suggestion } = await request<ChatSuggestionResponse>("/api/threads/suggest", {
    method: "POST",
    body: { id, suggestionId } satisfies ChatSuggestionRequestBody,
    signal,
    fallback: "Couldn't suggest the next prompt",
  });
  return suggestion;
}

export async function postThreadRecord(record: ThreadRecordRequestBody): Promise<void> {
  await requestVoid("/api/threads/record", { method: "POST", body: record, fallback: "Failed to keep the thread" });
}

export async function postRenameThread(id: string, title: string): Promise<void> {
  await requestVoid("/api/threads/rename", {
    method: "POST",
    body: { id, title } satisfies ThreadRenameRequestBody,
    fallback: "Failed to rename the thread",
  });
}

/** Lets a thread change a folder besides its own, or takes that back: the
 * thread's allowances after. */
export async function postThreadAllow(id: string, folder: string, allow: boolean): Promise<ThreadAllowance[]> {
  const { allowed } = await request<ThreadAllowResponse>("/api/threads/allow", {
    method: "POST",
    body: { id, folder, allow } satisfies ThreadAllowRequestBody,
    fallback: allow ? "Failed to let the thread change the folder" : "Failed to take the folder back",
  });
  return allowed;
}

/** Closes a thread, or reopens it. */
export async function postCloseThread(id: string, closed: boolean): Promise<void> {
  await requestVoid("/api/threads/close", {
    method: "POST",
    body: { id, closed } satisfies ThreadCloseRequestBody,
    fallback: closed ? "Failed to close the thread" : "Failed to reopen the thread",
  });
}

/** Pins a thread, or unpins it. */
export async function postPinThread(id: string, pinned: boolean): Promise<void> {
  await requestVoid("/api/threads/pin", {
    method: "POST",
    body: { id, pinned } satisfies ThreadPinRequestBody,
    fallback: pinned ? "Failed to pin the thread" : "Failed to unpin the thread",
  });
}

export async function postDeleteThread(id: string): Promise<void> {
  await requestVoid("/api/threads/delete", {
    method: "POST",
    body: { id } satisfies ThreadDeleteRequestBody,
    fallback: "Failed to delete the thread",
  });
}

/** Makes the image a thread's card asks for, kept with the thread. `signal`
 * stops the wait, never the making. */
export async function postChatImage(body: ChatImageRequestBody, signal?: AbortSignal): Promise<ChatImageResponse> {
  return request<ChatImageResponse>("/api/threads/images", {
    method: "POST",
    body,
    fallback: "Failed to generate the image",
    signal,
  });
}

/** Keeps a file the user added with a thread, answering with the name the
 * thread keeps it under. */
export async function postChatFile(thread: string, file: File): Promise<string> {
  const query = new URLSearchParams({ id: thread, name: file.name });
  const response = await spaceFetch(`/api/threads/files?${query}`, { method: "POST", body: file });
  if (!response.ok) throw await readError(response, { fallback: `Couldn't add "${file.name}"` });
  return ((await response.json()) as ChatFileResponse).name;
}

/** An image a thread keeps, as an `<img>` src. */
export function chatImageUrl(thread: string, name: string): string {
  return `/api/threads/images?id=${encodeURIComponent(thread)}&name=${encodeURIComponent(name)}`;
}

/** Editor previews can include private pixels. Only the host can authorize
 * each layer of a flattened image for a thread. */
export async function fetchAgentPicture(
  { thread, scope, agent }: Required<Pick<ChatRequestBody, "thread" | "scope" | "agent">>,
  source: { path: string } | { file: string },
  signal: AbortSignal,
): Promise<Blob> {
  const url =
    "file" in source
      ? chatImageUrl(thread, source.file)
      : `/api/chat/picture?${new URLSearchParams({ thread, scope, agent, path: source.path })}`;
  const response = await spaceFetch(url, { signal, cache: "no-store", redirect: "error" });
  if (!response.ok) throw await readError(response, { fallback: "Couldn't attach this picture" });
  return response.blob();
}

/** The size in bytes of an image a thread keeps, from its headers alone;
 * undefined when the host doesn't say. */
export async function chatImageSize(thread: string, name: string): Promise<number | undefined> {
  const response = await spaceFetch(chatImageUrl(thread, name), { method: "HEAD" });
  const length = response.ok ? Number(response.headers.get("content-length")) : Number.NaN;
  return Number.isFinite(length) && length > 0 ? length : undefined;
}

/** Copies an image a thread keeps into a folder, answering with the copy's
 * path. Without a `name`, the image's own steps around a taken one. */
export async function postSaveChatImage(body: ChatImageSaveRequestBody): Promise<ChatImageSaveResponse> {
  return request<ChatImageSaveResponse>("/api/threads/images/save", {
    method: "POST",
    body,
    fallback: "Failed to save the image",
  });
}

/** `fetch: false` skips the remote: the working tree against refs already fetched. */
export async function fetchGitStatus({ fetch = true }: { fetch?: boolean } = {}): Promise<GitStatus> {
  return request<GitStatus>(fetch ? "/api/git/status" : "/api/git/status?fetch=0", {
    fallback: "Failed to load git status",
  });
}

export async function postGitCommit(message: string): Promise<GitActionResponse> {
  return request<GitActionResponse>("/api/git/commit", {
    method: "POST",
    body: { message } satisfies GitCommitRequestBody,
    fallback: "Commit failed",
  });
}

export async function postGitPull(): Promise<GitActionResponse> {
  return request<GitActionResponse>("/api/git/pull", { method: "POST", fallback: "Pull failed" });
}

export async function postGitPush(): Promise<GitActionResponse> {
  return request<GitActionResponse>("/api/git/push", { method: "POST", fallback: "Push failed" });
}

export async function postGitSync(): Promise<GitActionResponse> {
  return request<GitActionResponse>("/api/git/sync", { method: "POST", fallback: "Sync failed" });
}

export async function fetchModels(): Promise<ModelsResponse> {
  return request<ModelsResponse>("/api/models", { fallback: "Failed to load models" });
}

export async function fetchImageModels(): Promise<ImageModelsResponse> {
  return request<ImageModelsResponse>("/api/image-models", { fallback: "Failed to load image models" });
}

export async function postDefaultModel(model: string, space?: string): Promise<void> {
  await requestVoid("/api/models/default", {
    method: "POST",
    body: { model, space } satisfies DefaultModelRequestBody,
    fallback: "Couldn't save the default text model",
  });
}

export async function postDefaultEffort(effort: DefaultEffortRequestBody["effort"]): Promise<void> {
  await requestVoid("/api/models/default-effort", {
    method: "POST",
    body: { effort } satisfies DefaultEffortRequestBody,
    fallback: "Couldn't save the default effort",
  });
}

export async function postDefaultImageModel(model: string): Promise<void> {
  await requestVoid("/api/image-models/default", {
    method: "POST",
    body: { model } satisfies DefaultModelRequestBody,
    fallback: "Couldn't save the default image model",
  });
}

export async function fetchVideoModels(): Promise<VideoModelsResponse> {
  return request<VideoModelsResponse>("/api/video-models", { fallback: "Failed to load video models" });
}

export async function postDefaultVideoModel(model: string): Promise<void> {
  await requestVoid("/api/video-models/default", {
    method: "POST",
    body: { model } satisfies DefaultModelRequestBody,
    fallback: "Couldn't save the default video model",
  });
}

export function fetchAgentSettings(): Promise<AgentSettings> {
  return request("/api/agents", { fallback: "Couldn't check the installed agents." });
}

export function postAgentSetup(body: AgentAction): Promise<AgentSetupResult> {
  return request("/api/agents", { method: "POST", body, fallback: "Couldn't update agent settings." });
}

export async function fetchProviders(): Promise<ProvidersResponse> {
  return request<ProvidersResponse>("/api/providers", { fallback: "Failed to load providers" });
}

export async function postSaveProvider(payload: SaveProviderRequestBody): Promise<void> {
  await requestVoid("/api/providers", {
    method: "POST",
    body: payload,
    fallback: "Couldn't save the provider",
  });
}

/** Saves the enabled lists `lists` names, leaving the others. */
export async function postSaveProviderModels(
  id: string,
  lists: Pick<SaveProviderRequestBody, "textModels" | "imageModels" | "videoModels">,
): Promise<void> {
  await requestVoid("/api/providers", {
    method: "POST",
    body: { id, ...lists } satisfies SaveProviderRequestBody,
    fallback: "Couldn't save the model selection",
  });
}

export async function postDiscoverProviderModels(id: string): Promise<DiscoverModelsResponse> {
  const body = await request<Partial<DiscoverModelsResponse>>("/api/providers/discover", {
    method: "POST",
    body: { id } satisfies ProviderIdRequestBody,
    fallback: "Couldn't reach the provider",
  });
  return {
    textModels: body.textModels ?? [],
    imageModels: body.imageModels ?? [],
    videoModels: body.videoModels ?? [],
  };
}

export async function fetchSharing(): Promise<SharingResponse> {
  return request<SharingResponse>("/api/sharing", { fallback: "Couldn't load Sharing" });
}

/** Saves the bucket's fields, and its secret when given; the server keeps
 * them only once a file has made the round trip through the bucket. */
export async function postSaveSharing(payload: SaveSharingRequestBody): Promise<void> {
  await requestVoid("/api/sharing", { method: "POST", body: payload, fallback: "Couldn't save Sharing" });
}

/** Runs the saved setup's round trip through the bucket again. */
export async function postCheckSharing(): Promise<void> {
  await requestVoid("/api/sharing/check", { method: "POST", fallback: "Couldn't reach the bucket" });
}

export async function postDeleteSharing(): Promise<void> {
  await requestVoid("/api/sharing/delete", { method: "POST", fallback: "Couldn't remove Sharing" });
}

export async function postDeleteProvider(id: string): Promise<void> {
  await requestVoid("/api/providers/delete", {
    method: "POST",
    body: { id } satisfies ProviderIdRequestBody,
    fallback: "Couldn't delete the provider",
  });
}

/** Starts a ChatGPT sign-in and answers the page to approve it on. */
export async function postProviderSignIn(id: string, options: { planUsage?: boolean } = {}): Promise<string> {
  const body = await request<ProviderSignInStartResponse>("/api/providers/sign-in", {
    method: "POST",
    body: { id, ...options } satisfies ProviderSignInRequestBody,
    fallback: "Couldn't start signing in",
  });
  return body.authorizationUrl;
}

export async function fetchProviderSignInStatus(id: string): Promise<ProviderSignInStatus> {
  return request<ProviderSignInStatus>(`/api/providers/sign-in?id=${encodeURIComponent(id)}`, {
    fallback: "Couldn't check the sign-in",
  });
}

export async function postProviderSignOut(id: string): Promise<ProviderSignOutResponse> {
  return request<ProviderSignOutResponse>("/api/providers/sign-out", {
    method: "POST",
    body: { id } satisfies ProviderIdRequestBody,
    fallback: "Couldn't sign out",
  });
}

export async function fetchMcpServers(): Promise<McpServersResponse> {
  return request<McpServersResponse>("/api/mcp-servers", { fallback: "Failed to load MCP servers" });
}

export async function postSaveMcpServer(payload: SaveMcpServerRequestBody): Promise<void> {
  await requestVoid("/api/mcp-servers", {
    method: "POST",
    body: payload,
    fallback: "Couldn't save the MCP server",
  });
}

export async function postDeleteMcpServer(id: string): Promise<void> {
  await requestVoid("/api/mcp-servers/delete", {
    method: "POST",
    body: { id } satisfies McpServerIdRequestBody,
    fallback: "Couldn't delete the MCP server",
  });
}

export async function postConnectMcpServer(id: string): Promise<McpServerConnectResponse> {
  return request<McpServerConnectResponse>("/api/mcp-servers/connect", {
    method: "POST",
    body: { id } satisfies McpServerIdRequestBody,
    fallback: "Couldn't connect to the MCP server",
  });
}

export async function postMcpSignIn(id: string): Promise<string> {
  const body = await request<McpSignInStartResponse>("/api/mcp-servers/sign-in", {
    method: "POST",
    body: { id } satisfies McpServerIdRequestBody,
    fallback: "Couldn't start signing in",
  });
  return body.authorizationUrl;
}

export async function fetchMcpSignInStatus(id: string): Promise<McpSignInStatus> {
  return request<McpSignInStatus>(`/api/mcp-servers/sign-in?id=${encodeURIComponent(id)}`, {
    fallback: "Couldn't check the sign-in",
  });
}

export async function fetchPublishers(): Promise<PublishersResponse> {
  return request<PublishersResponse>("/api/publishers", { fallback: "Failed to load publishers" });
}

export async function postSavePublisher(payload: SavePublisherRequestBody): Promise<PublisherSaveResult> {
  const response = await apiFetch("/api/publishers", {
    method: "POST",
    body: payload,
    fallback: "Couldn't save the publisher",
  });
  if (response.status === 204) return {};
  return (await response.json()) as PublisherSaveResult;
}

// Thrown instead of a plain Error so a failed site create can carry
// `existingSite` back to the New Site modal.
export class CreateSiteError extends Error {
  constructor(
    message: string,
    public readonly existingSite?: ExistingSogmaSite,
  ) {
    super(message);
  }
}

// The site-create call's `error` hook.
function createSiteError(message: string, body: Record<string, unknown> | undefined): CreateSiteError {
  return new CreateSiteError(message, (body as Partial<CreateSiteErrorBody> | undefined)?.existingSite);
}

export async function postCreateSite(
  parentPath: string,
  input: ({ name: string; domain?: string } | { existingSite: ExistingSogmaSite }) & { publisherId?: string },
): Promise<CreateSiteResponse> {
  const body: CreateSiteRequestBody =
    "existingSite" in input
      ? { parentPath, publisherId: input.publisherId, existingSite: input.existingSite }
      : { parentPath, publisherId: input.publisherId, name: input.name, domain: input.domain };
  return request<CreateSiteResponse>("/api/space/site", {
    method: "POST",
    body,
    fallback: "Failed to create site",
    error: createSiteError,
  });
}

export async function postDeletePublisher(id: string): Promise<void> {
  await requestVoid("/api/publishers/delete", {
    method: "POST",
    body: { id } satisfies PublisherIdRequestBody,
    fallback: "Couldn't delete the publisher",
  });
}

export class PublishDocumentError extends Error {}

// The right sidebar's context panel's Publish/Update button
// (docs/publishing.md's Publishing a document section) — one call for both first publish and
// every update after, same as the server route: whether it's a create or an
// update is decided server-side by whether the file already carries an id.
export async function postPublishDocument(path: string): Promise<PublishDocumentResponse> {
  return request<PublishDocumentResponse>("/api/space/publish", {
    method: "POST",
    body: { path } satisfies PublishDocumentRequestBody,
    fallback: "Failed to publish",
    error: (message) => new PublishDocumentError(message),
  });
}

// Update Page Order, beside Update on a published index.md
// (docs/publishing.md's Page order section).
export async function postPublishOrder(path: string): Promise<PublishOrderResponse> {
  return request<PublishOrderResponse>("/api/space/publish/order", {
    method: "POST",
    body: { path } satisfies PublishOrderRequestBody,
    fallback: "Couldn't update the page order",
    error: (message) => new PublishDocumentError(message),
  });
}

// Site Settings (docs/publishing.md) — the publisher's own settings schema
// and current values, and the merge-patch write, both through routes that
// hold the token server-side. A rejected write carries `field`, the JSON
// Pointer of the control the service refused, so the dialog can name it.
export class SiteSettingsError extends Error {
  readonly field?: string;
  constructor(message: string, field?: string) {
    super(message);
    this.name = "SiteSettingsError";
    this.field = field;
  }
}

// The `error` hook both site-settings calls pass to `request`.
function siteSettingsError(message: string, body: Record<string, unknown> | undefined): SiteSettingsError {
  return new SiteSettingsError(message, (body as Partial<SiteSettingsErrorBody> | undefined)?.field);
}

export async function fetchSiteSettings(sitePath: string): Promise<SiteSettingsResponse> {
  return request<SiteSettingsResponse>(`/api/space/site/settings?path=${encodeURIComponent(sitePath)}`, {
    fallback: "Failed to load site settings",
    error: siteSettingsError,
  });
}

// One Save: `changes` carries only what changed, so anything absent is left
// exactly as the service and `_site.json` hold it, including settings this
// pragma never rendered.
export async function postSiteSettings(
  sitePath: string,
  changes: SiteSettingsChanges,
): Promise<SaveSiteSettingsResponse> {
  return request<SaveSiteSettingsResponse>("/api/space/site/settings", {
    method: "POST",
    body: { path: sitePath, ...changes } satisfies SaveSiteSettingsRequestBody,
    fallback: "Failed to save site settings",
    error: siteSettingsError,
  });
}

export async function postSiteImage(sitePath: string, image: string): Promise<SiteImageUploadResponse> {
  return request<SiteImageUploadResponse>("/api/space/site/image", {
    method: "POST",
    body: { path: sitePath, image } satisfies SiteImageUploadRequestBody,
    fallback: "Failed to upload the image",
  });
}
