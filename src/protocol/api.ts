// The HTTP wire contract between pragma's server and its web client: one
// named shape per route response and request body, imported by both
// `src/server/routes/*` (`c.json<XResponse>`) and `web/core/apiClient.ts`
// (`satisfies`), so a field added on one side only fails to compile.
//
// Responses first, then request bodies, each grouped by route family in
// mount order. Only what crosses the wire belongs here — a server-internal
// or client-only shape stays with its owner.

import type { AgentModelList, FlowAgent } from "./agentSetup.ts";
import type { BookmarkChange } from "./bookmarks.ts";
import type { AreaBox, AreaShape } from "./canvasArea.ts";
import type { LayerExtrusion, SnapshotBox } from "./canvasExtrusion.ts";
import type { CanvasTextLayer } from "./canvasFile.ts";
import type { ObjectLight } from "./canvasObject.ts";
import type { ClassRow } from "./class.ts";
import type { FlowAction } from "./flowActions.ts";
import type { FlowDependencyProblem } from "./flowDependencies.ts";
import type { AffixMode, FrameKind } from "./flowNodes.ts";
import type { SortChoice, SortValue } from "./folderSort.ts";
import type { ClassQuery, ClassQueryResult } from "./loadClassNode.ts";
import type { NamedDocument } from "./matchDocumentsNode.ts";
import type { MediaGraph } from "./mediaValue.ts";
import type { PictureRegion } from "./pictureRegions.ts";
import type { PragmaFileRole } from "./pragmaFiles.ts";
import type { LutEntry, PresetChange, PresetKind } from "./presets.ts";
import type { ReferenceQuery, ReferenceSelection } from "./resolveReferencesNode.ts";
import type { SaveImageSettings } from "./savedMedia.ts";
import type { SetupNeed } from "./setupNeed.ts";
import type { SizeEntry } from "./sizePresets.ts";
import type { TagChange, TagDefinition } from "./tags.ts";
import type { TemplateEntry } from "./templates.ts";
import type { FontWeights, TextWeight } from "./textWeight.ts";
import type { TokenUsage } from "./tokenUsage.ts";
import type {
  AppletManifest,
  CardTile,
  ClassFile,
  DocumentType,
  FieldDefinition,
  FlowCapabilityDeclaration,
  FlowGraph,
  GenerateResult,
  MetadataEntry,
  ObjectsResult,
  OptionsResult,
  SmallCardTile,
  TableColumn,
  TableLayout,
  TableRow,
  TableShape,
} from "./types.ts";
import type { VignetteFrame } from "./vignette.ts";

// ---- /api/space: identity, switching, tree, sites, libraries, layout

// The served space's `name`, `label` and `path`, as SpaceRef defines them —
// shown as `label || name`, like every other place a space is named. Unlike
// SpaceRef's, `path` is absent where no local disk is behind the engine.
export interface SpaceInfoResponse {
  name: string;
  label?: string;
  path?: string;
}

// POST /api/space/migrations takes the reports for this space once. Paths
// are space-relative. Only a changed file without a History copy is unkept.
export interface SpaceMigrationsResponse {
  reports: MigrationReport[];
}

export interface MigrationReport {
  id: string;
  label: string;
  singular: string;
  plural: string;
  migrated: string[];
  unkept: string[];
  left: { path: string; reason: string }[];
}

export interface SpaceRef {
  // The registry id (config.spaces). Absent only for a space this process is
  // serving that was never registered — a path passed straight to the CLI on
  // a config that could not be written, say.
  id?: string;
  path: string;
  // The folder's own basename: the display fallback when no label is set.
  name: string;
  // The user-editable display name, set from Manage Spaces. Renaming edits
  // this and never the id, so approvals keyed by the id survive it.
  label?: string;
  // True when the registered path no longer exists on disk — the row renders
  // as unavailable and offers Locate. Absent for the space being served,
  // which exists by definition.
  missing?: boolean;
  // The space's recorded trust — absent until the user has been asked.
  trusted?: boolean;
}

/** A registered space as the desktop app's welcome window lists it: under its
 * name, the folder that holds it. */
export interface ListedSpace extends SpaceRef {
  parent: string;
}

/** One agent-API token, as the Settings panel sees it. Never carries the
 * token itself: that is shown once at creation and only its hash is stored. */
export interface ApiTokenRow {
  id: string;
  label: string;
  createdAt: string;
  access: Access;
  /** The space this token may reach, by display name — the panel shows which
   * space a token belongs to, not the opaque id it keys off. */
  spaceLabel: string;
}

export interface ApiSettingsResponse {
  enabled: boolean;
  port: number;
  /** The port the endpoint is actually listening on, when it is. Differs from
   * `port` until pragma restarts, which is how the panel knows to say so. */
  runningPort?: number;
  tokens: ApiTokenRow[];
}

export interface ApiSettingsRequestBody {
  enabled?: boolean;
  port?: number;
}

export interface CreateApiTokenRequestBody {
  label: string;
  access: Access;
}

/** The one time the token itself is returned. */
export interface CreateApiTokenResponse {
  token: ApiTokenRow;
  secret: string;
}

/** One Console entry the server produced, rather than the browser.
 *
 * Shaped as the console renders it — level, kind, label, content — so a
 * polled entry needs no translation on arrival. `seq` is the cursor: the
 * client passes the newest one it has seen back as `since`. */
export interface ActivityEntry {
  seq: number;
  level: "info" | "warn" | "error";
  kind: string;
  label: string;
  content: string;
}

export interface ActivityResponse {
  /** The newest sequence number the server holds. Pass it back as `since` on
   * the next poll. A first poll (no `since`) returns this and no entries:
   * the Console shows what happens while it is open, never a backlog. */
  cursor: number;
  entries: ActivityEntry[];
}

export interface SpaceLabelRequestBody {
  id: string;
  label: string;
}

export interface SpaceIdRequestBody {
  id: string;
}

export interface SpaceTrustRequestBody {
  id: string;
  trusted: boolean;
}

export interface SpaceListResponse {
  current: SpaceRef;
  // Every registered space, ordered by display name. What the management
  // surfaces list: a space that has aged out of `recent` still holds
  // approvals keyed to its id, so it must stay reachable here.
  spaces: SpaceRef[];
  // The switcher dropdown's short list, capped: the most recently opened
  // first, then spaces never opened in the order they were added. A subset
  // of `spaces`, never a different set.
  recent: SpaceRef[];
}

/** Counts successful tool calls in one active turn. The host supplies a
 * fresh turn ID so observers can distinguish consecutive prompts without
 * exposing the agent session, messages or tool arguments. */
export interface ChatTurnProgress {
  thread: string;
  turn: string;
  phase: "starting" | "working" | "replying" | "stopping";
  listed: number;
  read: number;
  staged: number;
  written: number;
}

/** POST /api/threads/stop targets a single observation on this host. */
export type ChatStopRequestBody = Pick<ChatTurnProgress, "thread" | "turn">;

// GET /api/space/changes: each tree's version. Equal versions mean nothing
// the tree lists changed in between. `library` answers only when one is
// named. A tree read, the space's or a library's, sends its version in an
// X-Pragma-Changes header, read before the walk, so a change made during it
// still shows as one.
//
// Each `file` query names a rooted path, and `files` answers its revision
// now, as a read would: null when nothing is there, left out when its root
// can't be read. With a `skills` query, `skills` answers the version
// GET /api/space/skills would.
export interface SpaceChangesResponse {
  space: string;
  /** The host-selected sandbox ID, absent in the kept view. */
  sandbox?: string;
  agentSetup?: true;
  /** A host offers at most one Claude billing mode. A thread keeps its original mode. */
  claudeCode?: true;
  claudeSubscription?: true;
  flowAgents?: FlowAgent[];
  codex?: true;
  antigravity?: true;
  /** Connected before, and unavailable until the user reconnects. */
  expiredAgents?: Exclude<NonNullable<ThreadSummary["agent"]>, "claude-code">[];
  /** Globally configured choices that need approval before their first launch here. */
  pendingAgents?: FlowAgent[];
  agentModels?: Partial<Record<NonNullable<ThreadSummary["agent"]>, AgentModelList>>;
  agentSpace?: string;
  textDefault?: string | null;
  textDefaultEffort?: EffortLevel | null;
  turns?: ChatTurnProgress[];
  reviews?: ThreadReviewSummary[];
  library?: string;
  files?: Record<string, string | null>;
  skills?: string;
}

// GET /api/space/skills: the skills in the space root's `.agents/skills/`,
// each by its folder's name, addressed `.agents/skills/<folder>`.
export interface SkillsResponse {
  // Moves whenever a skill's files change, and with the space's trust.
  version: string;
  // Whether the space is trusted: no skill reaches a model in one that isn't.
  trusted: boolean;
  // `.agents` or `.agents/skills` when that is a link, which is never
  // followed: nothing is listed then.
  linked?: string;
  skills: SkillEntry[];
  // The user's own skills, from `~/.agents/skills/` and addressed
  // `user:.agents/skills/<folder>`, while Settings turns them on; absent
  // while it doesn't. Pragma only reads them.
  user?: SkillEntry[];
}

export interface SkillEntry {
  folder: string;
  name?: string;
  description?: string;
  // Each rule of the format the skill breaks, worded for whoever fixes it.
  problems: string[];
  // Kept from every model: its SKILL.md is marked private, or its
  // frontmatter doesn't read.
  private: boolean;
  // Its files, from its folder, SKILL.md first.
  files: SkillFileEntry[];
}

export interface SkillFileEntry {
  path: string;
  // Kept from every model, as a private document is.
  private?: boolean;
}

// GET /api/space/skills/file?address=.agents/skills/<skill>/<path>: one of
// a skill's Markdown files as written, or a user skill's by its `user:`
// address. A PUT there takes a PutFileRequestBody and answers a
// PutFileResponse, refusing a stale `baseRevision` with a 409 as /api/file
// does, and refusing a user skill's file outright.
export interface SkillFileResponse {
  address: string;
  content: string;
  revision: string;
}

// A POST there makes the file, refusing with a 409 one that is there, and
// answers a CreateEntryResponse. A new skill starts with its SKILL.md, which
// must name it and describe it; any other file goes in a skill that is there.
export interface NewSkillFileRequest {
  content: string;
}

// POST /api/space/skills: makes `.agents/skills/<name>/SKILL.md` holding the
// format's two fields, refusing with a 409 a name a skill already has.
export interface NewSkillRequest {
  name: string;
  description: string;
}

export interface NewSkillResponse {
  // The new SKILL.md's address.
  address: string;
}

// POST /api/space/skills/rename: moves the skill folder `from` to `to` and
// sets its SKILL.md's `name` to match. `from` is the folder as listed, which
// may break the name rule; `to` must keep it.
export interface RenameSkillRequest {
  from: string;
  to: string;
}

// POST /api/space/skills/delete: the skill folder `folder` into the space's
// `.trash/`, or removed for good only when `trash` is false.
export interface DeleteSkillRequest {
  folder: string;
  trash: boolean;
}

// POST /api/space/skills/restore: the trash entry `entry` back among the
// skills as `name`, its SKILL.md's `name` set to match. Answers a
// NewSkillResponse.
export interface RestoreSkillRequest {
  entry: string;
  name: string;
}

// POST /api/space/skills/adopt: the space folder `from`, holding a SKILL.md,
// moved in among the skills as `name`, its SKILL.md's `name` set to match.
// Answers a NewSkillResponse.
export interface AdoptSkillRequest {
  from: string;
  name: string;
}

// POST /api/space/skills/import: a folder from outside the space made into
// the skill `name`, each file by its path inside the folder, its bytes in
// base64. Answers a NewSkillResponse.
export interface ImportSkillRequest {
  name: string;
  files: { path: string; content: string }[];
}

export const CHANGES_HEADER = "X-Pragma-Changes";

// The editor echoes the root it opened. Two spaces can have the same
// path and file revision, so neither alone can detect a stale tab.
export const SPACE_HEADER = "X-Pragma-Space";

// The entries a request wrote into a space or library, rooted, which the page
// tells its views to read again: a JSON list, URI-encoded so any name
// survives a header. The space's top folder is "", which a list keeps.
export const WRITTEN_HEADER = "X-Pragma-Written";

export function formatWrittenPaths(paths: readonly string[]): string {
  return encodeURIComponent(JSON.stringify(paths));
}

/** The rooted paths a response names as written; none for a missing or
 * unreadable header. */
export function readWrittenPaths(header: string | null): string[] {
  if (!header) return [];
  try {
    const paths: unknown = JSON.parse(decodeURIComponent(header));
    return Array.isArray(paths) ? paths.filter((path): path is string => typeof path === "string") : [];
  } catch {
    return [];
  }
}

// GET /api/space/paths and /api/space/libraries/:id/paths: every file and
// folder the root holds, shown in its tree or not, with dot-entries and links
// left out, and the folders a scope opens over. What a written path is read
// against, so a link's target never depends on which files the tree shows.
// Sends its version as a tree read does.
export interface RootPathsResponse {
  files: string[];
  folders: string[];
  scopes: string[];
  // Each scope's settings (docs/protocol.md, Scopes): its `pragma` value
  // where that is a map, by the folder it opens over, "" for the root's own.
  settings?: Record<string, Record<string, unknown>>;
}

export interface SpaceTreeNode {
  name: string;
  path: string;
  type: "file" | "directory";
  // The verified companion's space path. Its owner is the only row shown.
  canvasAssets?: string;
  // Absent on a directory means not listed — a shallow library read stopped
  // above it — never empty.
  children?: SpaceTreeNode[];
  // Only ever set on directories: whether this directory's own order is
  // manual — it has its own `_structure.json` and no `sort` rule overriding it.
  sortable?: boolean;
  // Only ever set on directories: the rule this directory's own `sort` names,
  // when it has one.
  sort?: SortChoice;
  // Only ever set on the children of a directory shown by a property, and
  // only when they have a value for it.
  sortValue?: SortValue;
  // The entry's description (docs/protocol.md's Descriptions), for a model
  // handed the tree: set only where the parent directory has a
  // `_structure.json`, so a tree read never parses every file for one.
  description?: string;
  // Only ever set on directories: this directory's own `_site.json`, marking
  // it as a published site's root. Drives the tree's site badge and its
  // name-as-tooltip. `assetsFolder` is where an image pasted into a
  // document under this site lands, site-relative.
  site?: { name: string; assetsFolder?: string };
  // Only ever set, and only true, on an `AGENTS.md` that is its scope's own:
  // the root's always, a root being a scope, and any other whose frontmatter
  // opens a scope over its folder. Its icon is then Pragma's mark.
  opensScope?: boolean;
  // Only ever set, and only true, on a folder a scope's World setting
  // names (docs/protocol.md, World names). Its icon is then the world's.
  world?: boolean;
  // Only ever set on a space's file that Pragma itself reads where it sits:
  // the job it does there. Its icon is then the braces in Pragma's colours.
  pragmaFile?: PragmaFileRole;
}

// GET /api/space/folder?path=<rooted folder> — that folder's own entries, by
// the tree's visibility rules, for the gallery. `path` is rooted, as asked;
// `modified` an ISO timestamp; `size` means nothing for a directory.
//
// `version` is opaque and changes whenever the file may have; a thumbnail
// upload names it back. `thumbnail` says the host holds one made from this
// version, so a client never asks for one it would have to make.
//
// With a thumbnail come what its maker decoded, the file's displayed width
// and height and a video's duration in seconds, and what the host read of
// its header, `clip` or `picture`. A clip the browser couldn't decode has
// them with no thumbnail, its size and length read from the header. A
// canvas's width and height are its own, given with `canvasPicture`.
export interface FolderEntry {
  name: string;
  path: string;
  type: "file" | "directory";
  size: number;
  modified: string;
  version: string;
  thumbnail: boolean;
  width?: number;
  height?: number;
  duration?: number;
  clip?: ClipDetails;
  picture?: PictureDetails;
  // An audio file's waveform: "held" when the host keeps one, "none" when it
  // keeps word that none can be made (past the decode cap, or undecodable),
  // with its header's facts either way. Absent until a view makes one.
  waveform?: "held" | "none";
  audio?: AudioFormatResponse;
  // Its description (docs/protocol.md's Descriptions), for its card or its
  // tile's tooltip.
  description?: string;
  // A note's or a screenplay's opening, for its tile, and for its card where
  // it has no description. A note's is Markdown, a block per paragraph,
  // heading or list item, with its bold and italic and no other mark. A
  // screenplay's is Fountain from the top, without what Fountain never prints.
  excerpt?: string;
  // A note's first picture, for its tile.
  notePicture?: NotePicture;
  // A canvas's flattened image's version, for its tile. It changes when an
  // image the canvas links does, which `version` doesn't follow.
  canvasPicture?: string;
  // The copy of that picture the host holds for the tile, which an edit
  // since may have outdated: its version, and the canvas's size when it was
  // made.
  canvasTile?: CanvasTile;
}

export interface CanvasTile {
  version: string;
  width: number;
  height: number;
}

// A tile needs geometry and the built-in type for its default color. Wires
// use array indices so no ids, labels, configuration or results travel with it.
export interface FlowTileGraph {
  nodes: {
    x: number;
    y: number;
    width?: number;
    height?: number;
    type?: string;
    color?: string;
    collapsed?: boolean;
    disabled?: boolean;
  }[];
  edges: { source: number; target: number }[];
}

// GET /api/file/flow-tile?path=…&version=… — no graph leaves the file icon.
export interface FlowTileResponse {
  graph?: FlowTileGraph;
}

// GET /api/space/recent-flows — the space's Flows edited last, newest first,
// each with the version its tile is asked for by.
export type RecentFlow = Pick<FolderEntry, "path" | "modified" | "version">;

export interface RecentFlowsResponse {
  flows: RecentFlow[];
}

/** A picture file or a canvas a note embeds, with what its tile needs to
 * show it: the version its thumbnail, or the canvas's flattened image, is
 * kept under, and whether the host holds a thumbnail. */
export interface NotePicture {
  path: string;
  version: string;
  thumbnail: boolean;
}

// `entries` come in the order shown: the folder's own, or this install's
// sort while it shows the folder another way.
export interface FolderListingResponse {
  entries: FolderEntry[];
  order: FolderOrder;
}

export interface FolderOrder {
  default: SortChoice;
  local?: SortChoice;
}

// GET /api/space/class?path=<rooted Class> — the notes the
// Class holds, each with its frontmatter and title, in the order a view
// with no sort of its own keeps. ?dir=<rooted folder> instead gives the
// rows a Class with no source in that folder would hold.
export interface ClassRowsResponse {
  rows: ClassRow[];
}

// One `_site.json` in the space, for the Websites panel's list. `path` is
// the site's own root directory, space-relative with forward slashes.
export interface SpaceSiteEntry {
  id: string;
  slug: string;
  name: string;
  domain?: string;
  primaryDomain: string | null;
  publisherId?: string;
  path: string;
}

/** What pragma may do inside a library's folder, or an agent-API token in
 * its space. A newly registered library is read-only; read-write is chosen
 * per entry, by a user. */
export type Access = "read-only" | "read-write";

/** What the assistant may do in a library: nothing at all, read it, or also
 * change it. Never more than the library's own access; a library starts with
 * none. */
export type AssistantAccess = "none" | Access;

// A library the space declares (its `_libraries.json`), as this host finds
// it: the folder its space's registry entry keeps, and what Pragma and the
// assistant may do there.
export interface LibraryEntry {
  id: string;
  label: string;
  description?: string;
  path: string;
  access: Access;
  assistant: AssistantAccess;
}

// One row of GET /api/space/libraries, for every library the space declares.
// `path` is absent until this host locates the library, and `missing` holds
// then and whenever its folder can't be reached: computed per request, never
// stored, since the declaration travels with the space and the folder
// doesn't. Same row-over-record split as ApiTokenRow.
export interface LibraryRow extends Omit<LibraryEntry, "path"> {
  path?: string;
  missing: boolean;
}

// One of GET /api/space/library-offers: what adding a library offers besides
// a picker. A folder on this computer's list of library folders, or, except
// on the remote-access target, one this computer located for another
// `space`'s library. Picking one names it back by `space` and `id`, never by
// its path, so no request names a folder.
export interface LibraryOffer {
  // Absent for a folder on this computer's list.
  space?: string;
  id: string;
  label: string;
  description?: string;
  path: string;
}

// POST /api/space/libraries: the offer to add.
export type AddLibraryRequestBody = Pick<LibraryOffer, "space" | "id">;

// GET /api/space/libraries. `problem` says why a `_libraries.json` that
// exists declares none.
export interface SpaceLibrariesResponse {
  libraries: LibraryRow[];
  problem?: string;
}

// POST /api/space/libraries/:id/access
export interface LibraryAccessRequestBody {
  access: Access;
}

// POST /api/space/libraries/:id/assistant
export interface LibraryAssistantRequestBody {
  assistant: AssistantAccess;
}

// POST /api/space/libraries/:id/label. Blank means the folder's own name.
export interface LibraryLabelRequestBody {
  label: string;
}

// POST /api/space/libraries/:id/description. Blank takes it away.
export interface LibraryDescriptionRequestBody {
  description: string;
}

// The persisted projection of an open tab (the space's saved layout) — just
// enough to reopen it fresh on the next load. Never carries editor state.
// "corkboard" is read, never written: a saved layout may still name one,
// and it reopens as a gallery.
export interface LayoutTab {
  kind:
    | "document"
    | "corkboard"
    | "gallery"
    | "image"
    | "video"
    | "audio"
    | "pdf"
    | "lut"
    | "table"
    | "class"
    | "flow"
    | "canvas"
    | "applet"
    | "applet-source"
    | "skill"
    | "empty";
  /** A skill's tab holds its file's address here. */
  path?: string;
  /** A document's, once it has shown. */
  place?: TabPlace;
  /** A Flow's, once its graph has moved. */
  viewport?: TabViewport;
}

/** Where a document tab was left: the file line at the top of the surface
 * showing it, 12.5 halfway down line 12, and the editor's caret. Lines, not
 * pixels, so a text size changed since still lands on the same text. */
export interface TabPlace {
  line: number;
  caret?: { line: number; column: number };
}

/** `value` as a TabPlace, or undefined when it isn't one. */
export function readTabPlace(value: unknown): TabPlace | undefined {
  if (!value || typeof value !== "object") return undefined;
  const { line, caret } = value as { line?: unknown; caret?: unknown };
  if (typeof line !== "number" || !Number.isFinite(line) || line < 0) return undefined;
  if (caret === undefined) return { line };
  if (!caret || typeof caret !== "object") return undefined;
  const { line: caretLine, column } = caret as { line?: unknown; column?: unknown };
  if (typeof caretLine !== "number" || !Number.isInteger(caretLine) || caretLine < 1) return undefined;
  if (typeof column !== "number" || !Number.isInteger(column) || column < 0) return undefined;
  return { line, caret: { line: caretLine, column } };
}

/** Where a Flow tab left its view, in the graph's own `viewport` shape.
 * The tab opens there over the file's `viewport`, which a pan or zoom never
 * writes (docs/flow.md, Graph shape). */
export interface TabViewport {
  x: number;
  y: number;
  zoom: number;
}

/** `value` as a TabViewport, or undefined when it isn't one. */
export function readTabViewport(value: unknown): TabViewport | undefined {
  if (!value || typeof value !== "object") return undefined;
  const { x, y, zoom } = value as { x?: unknown; y?: unknown; zoom?: unknown };
  if (typeof x !== "number" || !Number.isFinite(x) || typeof y !== "number" || !Number.isFinite(y)) return undefined;
  if (typeof zoom !== "number" || !Number.isFinite(zoom) || zoom <= 0) return undefined;
  return { x, y, zoom };
}

// One editor group's tabs, in strip order, which of them shows, and whether
// the group is in reading view or Source mode. A group without `readingView`
// opens editing; one without `sourceMode` shows its notes formatted.
export interface LayoutGroup {
  tabs: LayoutTab[];
  activeTabIndex: number;
  readingView?: boolean;
  sourceMode?: boolean;
}

/** A page an editor group showed, by its rooted path or a skill's address,
 * and when it was last opened, in milliseconds since the epoch. */
export interface RecentEntry {
  path: string;
  type: "file" | "directory";
  openedAt: number;
}

export function isRecentEntry(value: unknown): value is RecentEntry {
  if (!value || typeof value !== "object") return false;
  const { path, type, openedAt } = value as { path?: unknown; type?: unknown; openedAt?: unknown };
  return typeof path === "string" && (type === "file" || type === "directory") && Number.isFinite(openedAt);
}

// Each root records only its exceptions: a space folder starts open, so
// `collapsedFolders` holds space paths; a library folder starts collapsed, so
// `expandedFolders` holds `lib:<id>/…` paths. A space whose folds were never
// saved answers with every folder below its top level folded. `groups` run
// left to right, and `focusedGroup` indexes into them.
//
// A bookmark group starts open, so `foldedBookmarkGroups` holds the folded
// ones, each by its names. `recent` lists what the groups have shown, newest
// first, closed tabs' pages included.
export interface LayoutResponse {
  collapsedFolders: string[];
  expandedFolders: string[];
  foldedBookmarkGroups: string[][];
  /** The space folder the Space tree is zoomed into, absent for the whole space. */
  zoomedFolder?: string;
  groups: LayoutGroup[];
  focusedGroup: number;
  recent: RecentEntry[];
}

// ---- /api/space/search: the Search view

/** One match. A text file matches by line — 1-based, counting the whole
 * file, frontmatter included. A Table, Class or Flow matches by value, named
 * by what holds it (a column, a field, a node), since its lines are markup.
 * A PDF matches by a line of its text, on its page counted from 1. */
export type SpaceSearchHit =
  { line: number; text: string } | { label: string; text: string } | { page: number; text: string };

/** One entry's matches. `named` when its name, as the tree shows it with
 * extensions hidden, holds the query's text: those entries come first, the
 * rest after, each in the order the space tree lists them. A folder, or a
 * file with no text, is found by its name alone. */
export interface SpaceSearchFile {
  path: string;
  type: "file" | "directory";
  named: boolean;
  matches: SpaceSearchHit[];
}

export interface SpaceSearchResponse {
  files: SpaceSearchFile[];
  /** The match cap cut the scan short: there are more than shown. */
  truncated: boolean;
}

// ---- /api/space: entries (create, duplicate, move, delete, folder properties)

export interface CreateEntryResponse {
  path: string;
  type: "file" | "directory";
  // The folders above the new entry it made, outermost first: a new
  // entry's folders are made with it.
  folders?: string[];
}

/** What `/api/space/upload` actually wrote. The requested name is a request,
 * not a promise: the server sanitizes it and steps around an existing file
 * rather than overwriting one, so the caller has to be told the name it ended
 * up with before it can link to it. */
export interface UploadEntryResponse {
  path: string;
  name: string;
}

/** A path a move rewrote in one document: as written before it, and after. */
export interface RewrittenPath {
  was: string;
  now: string;
}

export interface MoveEntryResponse {
  path: string;
  /** The companion moved with a canvas. Tabs on its assets follow this path. */
  companion?: { from: string; to: string };
  /** Rooted paths whose references the move rewrote (docs/architecture.md's
   * Moves and references). A client holding one of these open must reload it
   * before its next save, or the stale buffer overwrites the rewrite. */
  rewritten?: string[];
  /** What the move broke and the rewrite could not repair — shown to the
   * user, never a reason to fail the move. */
  warnings?: string[];
  /** Where the entry stood in the manual order of the folder it left: the
   * name it followed, or null when it came first. Absent for a move within
   * one folder, which keeps its place, or one its old folder's order didn't list. */
  wasAfter?: string | null;
  /** The paths each rewritten document holds that the move changed, in
   * document order, keyed by the document's path after the move. */
  rewrites?: Record<string, RewrittenPath[]>;
}

export interface DeleteEntryResponse {
  path: string;
  companion?: string;
  // How many already-published deleted documents couldn't be unpublished
  // immediately (no publisher key, Unpublish not live, a network error) and
  // remain queued in that site's `_queue.json` — see docs/publishing.md's
  // Pending queue section. The delete itself succeeds regardless.
  pendingUnpublish: number;
}

// POST /api/space/linked-from: the documents outside `paths` holding a path
// into one of them, rooted and in path order, and how many such paths they
// hold all told: what a delete of `paths` would leave pointing at nothing.
export interface LinkedFromResponse {
  files: string[];
  links: number;
}

// GET /api/space/trash: the top level of the space's `.trash/`, in tree order.
export interface TrashEntry {
  name: string;
  type: "file" | "directory";
  /** A folder holding a SKILL.md, which can go back among the skills: the
   * name its frontmatter gives, when it gives one. */
  skill?: { name?: string };
}

export interface TrashResponse {
  entries: TrashEntry[];
}

// The folder at a root's top that Delete moves entries into.
export const TRASH_FOLDER = ".trash";

// GET /api/space/trash/file?name=: a note, a Table or a screenplay at the top
// of the space's trash, as /api/file reads it, for its preview. A trashed
// file is in no Class, so its toolkits, Class links and fields are empty.
export type TrashFileResponse = TextFileResponse | TableFileResponse;

// GET /api/space/sort-keys: the frontmatter keys that hold a sortable value
// in at least one of the directory's entries, most widely used first.
export interface SortKeysResponse {
  keys: string[];
}

// ---- /api/space/bookmarks: the space's bookmarks

// One bookmark, and what it names on disk as it was read. A path naming
// nothing has no `type`: it is kept, and shown as missing.
export interface SpaceBookmark {
  path: string;
  type?: "file" | "directory";
  // Shown in place of the entry's name.
  label?: string;
}

// A group of bookmarks, by its name, holding bookmarks and groups.
export interface SpaceBookmarkGroup {
  group: string;
  bookmarks: SpaceBookmarkItem[];
}

export type SpaceBookmarkItem = SpaceBookmark | SpaceBookmarkGroup;

// What `.pragma/bookmarks.json` holds, in its order. `problem` says why a
// file that exists can't be read: it then holds none, and a change is
// refused until the file is fixed.
export interface SpaceBookmarksResponse {
  bookmarks: SpaceBookmarkItem[];
  problem?: string;
}

// ---- /api/space/presets: the folders the space's `_presets.json` lists

// One listed folder, as this host finds it. `path` is the folder rooted and
// spelled as found, `library` the library holding one outside the space.
// `missing` says why it holds nothing here: its folder is gone, or its
// library isn't located on this computer.
//
// Each kind answers what it holds, each path rooted: templates, LUTs, or a
// sizes folder's size Tables.
export interface PresetFolderView {
  kind: PresetKind;
  written: string;
  path: string;
  library?: { id: string; label: string };
  missing?: "folder" | "library";
  templates?: TemplateEntry[];
  luts?: LutEntry[];
  sizes?: SizeEntry[];
}

// Every listed folder, kind by kind, each kind's in file order. GET answers
// it; POST takes one PresetChange and answers it as it then stands.
// `problem` says why a file that exists can't be read: it then lists none,
// and a change is refused until the file is fixed.
export interface SpacePresetsResponse {
  folders: PresetFolderView[];
  problem?: string;
}

export interface CurvePreset {
  name: string;
  settings: string;
}

// GET and POST /api/presets/curves. An unreadable Personal collection
// leaves Pragma's available, but blocks saving until the file is fixed.
export interface CurvePresetsResponse {
  personal: CurvePreset[];
  pragma: CurvePreset[];
  personalError?: string;
}

// ---- /api/space/tags: the space's tags

// The tags `_tags.json` declares, in its order. `problem` says why a file
// that exists can't be read: it then declares none, and a change is refused
// until the file is fixed.
//
// `used` holds the tags documents carry that no entry declares, each once,
// spelled as most of them write it, in name order. `counts` holds how many
// documents carry each declared or used tag, nested ones included, keyed by
// `tagKey`; a tag none carries is left out.
export interface SpaceTagsResponse {
  tags: TagDefinition[];
  used?: string[];
  counts?: Record<string, number>;
  problem?: string;
}

// POST /api/space/property-type — sets one key's type for the place the
// document `path` sits in, or clears it with `type` null. It is written in
// the context that types the key already, else in the document's closest
// context where `here` says so, else in its root's own. Answers with the
// types the document reads now.
export interface PropertyTypeRequestBody {
  path: string;
  key: string;
  type: FieldDefinition | null;
  here?: boolean;
}

// The types a document reads: each key's, the context folder typing it, and
// its closest context, every folder rooted.
export interface PropertyTypesResponse {
  fields: TableColumn[];
  typedIn: Record<string, string>;
  context: string;
}

// GET /api/space/property-values?path=<rooted document>&key=<key> — the
// values the other notes the key's type covers there give it, the most used
// first.
export interface PropertyValueCount {
  value: string;
  count: number;
}

export interface PropertyValuesResponse {
  values: PropertyValueCount[];
}

// ---- /api/space/graph

// What a graph node stands for: a file by its kind, a folder, a tag, or a
// path a document names where nothing is.
export type GraphNodeKind =
  | "note"
  | "screenplay"
  | "table"
  | "class"
  | "flow"
  | "applet"
  | "canvas"
  | "image"
  | "video"
  | "audio"
  | "pdf"
  | "file"
  | "folder"
  | "tag"
  | "missing";

// How one entry reaches another: a note's link or embedded image, a Class's
// row or link, a Table's link, a path a Table, Flow, Applet or Canvas holds, a
// tag a document carries, or a folder holding an entry.
export type GraphEdgeKind =
  | "link"
  | "embed"
  | "member"
  | "classLink"
  | "tableLink"
  | "tablePath"
  | "flowRead"
  | "flowWrite"
  | "flowApplet"
  | "appletImport"
  | "canvasLayer"
  | "tag"
  | "contains";

// A scope nodes sit in: "" for the space's own, a folder an AGENTS.md opens
// one over, or `lib:<id>` for a library, whose entries the graph groups as one.
export interface GraphScope {
  id: string;
  name: string;
  parent: string | null;
  library?: true;
}

// `id` is the entry's rooted path, a folder's ending in `/`; a tag's is `#`
// and its folded name, a missing target's `?` and the path as read. `scope`
// is a GraphScope's id, null for a tag. `opensScope` marks a scope's own
// AGENTS.md, the space root's included, `preset` an entry in a listed preset
// folder; `color` is a tag's, from `_tags.json`.
export interface GraphNode {
  id: string;
  kind: GraphNodeKind;
  label: string;
  scope: string | null;
  opensScope?: true;
  preset?: true;
  library?: true;
  color?: string;
}

// `from` and `to` index the response's nodes. `crosses` marks a path written
// across a scope's edge; `weight` counts how often one entry reaches the
// other that way, when more than once.
export interface GraphEdge {
  from: number;
  to: number;
  kind: GraphEdgeKind;
  crosses?: true;
  weight?: number;
}

// The space as a graph: every entry the tree shows, the tags, library files
// and missing targets its documents reach, and the scopes they sit in,
// parents before children.
export interface SpaceGraphResponse {
  scopes: GraphScope[];
  nodes: GraphNode[];
  edges: GraphEdge[];
}

// ---- /api/file, /api/prompt/save

// One Flow resolved as a toolkit for a text document or a Table: the
// Classes holding it can link more than one (docs/protocol.md's Toolkit
// resolution), so this is an array on its read. Only its buttons come down with the
// document; the graph is read fresh when one is clicked, as every Flow run
// reads it.
export interface TextToolkitInfo {
  // The Class that gave the document this toolkit, holding it as a row, or
  // the Table that links it.
  classPath: string;
  path: string;
  // The flow's display name; empty falls back to its file name.
  name: string;
  actions: FlowAction[];
}

/** The files a Class holding the document as a row links it to that are
 * neither a Flow nor a template, for the document's Links tab. */
export interface ClassLinks {
  classPath: string;
  // The Class's title, else its file's name.
  name: string;
  // Rooted, each an existing file.
  paths: string[];
}

export interface TextFileResponse {
  kind: "text";
  path: string;
  // Opaque token for the exact bytes this response was read from — echo it
  // as PutFileRequestBody.baseRevision. Named apart from `version`, which a
  // Table, Class or Flow already uses for its format version.
  revision: string;
  content: string;
  documentType: DocumentType;
  toolkits: TextToolkitInfo[];
  classLinks: ClassLinks[];
  // The types its context gives its properties, one per key.
  fields: TableColumn[];
  // The context it sits in, as its scope folder's rooted path, and the
  // context folder typing each typed key, where a change to its type is
  // written. Absent where none can be, as in the Trash.
  context?: string;
  typedIn?: Record<string, string>;
}

// Saving a partial read can discard content. A file can be a newer major,
// unreadable as a whole, or readable except for unsupported content such
// as a layer (docs/protocol.md's "Reading and write protection").
export type DocumentLock = "newer-format" | "unreadable" | "unsupported-content";

export interface TableFileResponse {
  kind: "table";
  path: string;
  revision: string;
  version: string;
  name?: string;
  metadata?: MetadataEntry[];
  // The types its context gives its metadata's keys, and the contexts, as
  // a text read's `fields`, `context` and `typedIn` are.
  propertyTypes?: TableColumn[];
  context?: string;
  typedIn?: Record<string, string>;
  columns: TableColumn[];
  rows: TableRow[];
  // What the file says it opens as; absent means the list.
  layout?: TableLayout;
  // The layout picked for it on this install, which it opens in over
  // `layout`; absent where none was.
  localLayout?: TableLayout;
  // `data-row-height` as written; absent shows one line.
  rowHeight?: string;
  // The Flows the Table links, as written, and those that resolve, in their
  // order, as its toolkits (docs/protocol.md, Toolkit resolution). Absent
  // reads as none.
  links?: string[];
  toolkits?: TextToolkitInfo[];
  // A row card's tiles; absent shows every column.
  card?: CardTile[];
  // The tiles of the card a cards view draws; absent composes it.
  smallCard?: SmallCardTile[];
  // Set only when a host must not save over this file.
  locked?: DocumentLock;
  // Nothing is at the path. It still reads as a new, empty Table; a caller
  // that syncs from the columns must not take it for one whose columns went.
  missing?: true;
}

export interface AppletFileResponse {
  kind: "applet";
  path: string;
  revision: string;
  manifest: AppletManifest;
  // The raw file, what the frame runs and Source mode edits.
  html: string;
  // The file's and its imports' hash, which an Applet node records.
  contentHash: string;
  // The manifest's imports, read for the frame, in manifest order.
  imports: AppletImportSource[];
  // Why the Applet mustn't run, its code still here to read: an import can't
  // be read, or its changes wait for the user's review.
  refusal?: string;
}

export interface AppletImportSource {
  specifier: string;
  // Space-relative, as resolved.
  path: string;
  // The module the frame imports: the file's own text, or for a model, a
  // module exporting its bytes.
  source: string;
}

export interface FlowFileResponse {
  kind: "flow";
  path: string;
  revision: string;
  version: string;
  name?: string;
  metadata?: MetadataEntry[];
  // The types its context gives its metadata's keys, and the contexts, as
  // a text read's `fields`, `context` and `typedIn` are.
  propertyTypes?: TableColumn[];
  context?: string;
  typedIn?: Record<string, string>;
  graph: FlowGraph;
  // Whether this install shows App mode, which it opens in over the graph's
  // `appModeActive`; absent where it was never switched here.
  localAppMode?: boolean;
  // Set only when a host must not save over this file.
  locked?: DocumentLock;

  // Derived from the graph on every read, never stored — see flowNodes.ts.
  capabilities: FlowCapabilityDeclaration[];
  // Scoped to the capability digest rather than the whole file, so a Flow's
  // grants survive edits that don't change what a run does.
  grantedCapabilities: string[];
  // Whether the agent API may run this Flow with nobody at the graph.
  runsUnattended: boolean;
  // The last day that leave was given, `YYYY-MM-DD`, passed or not. Absent
  // for a leave given until revoked, and for none.
  unattendedUntil?: string;
}

// A Class's definition. Its rows are its notes', read apart (see
// ClassRowsResponse), since they change as the notes do.
export interface ClassFileResponse extends ClassFile {
  kind: "class";
  path: string;
  revision: string;
  // Its fields come typed by its own context, whose types its metadata's
  // keys take too, as a Table's do.
  propertyTypes?: TableColumn[];
  context?: string;
  typedIn?: Record<string, string>;
  // Set only when a host must not save over this file.
  locked?: DocumentLock;
}

export interface CanvasImportResponse {
  token: string;
  name: string;
  src: string;
  size: { width: number; height: number };
}

// POST /api/canvas/embed stages a copy of the file a layer of the canvas at
// `path` links, `src` as the canvas writes it, for the canvas's own folder. Only
// the save that uses its import token changes the canvas.
export interface CanvasEmbedRequestBody {
  path: string;
  revision: string;
  src: string;
}

export type CanvasEmbedResponse = Omit<CanvasImportResponse, "size">;

// POST /api/canvas/merge stages a PNG of consecutive siblings starting at
// `at`, top first. Only the save that uses its import token changes the canvas.
export interface CanvasMergeLayersRequestBody {
  path: string;
  revision: string;
  at: readonly number[];
  count: number;
}

// POST /api/canvas/fill — the area of the canvas at `path` painted anew from a
// prompt, for a layer above the one at `above`, or an empty canvas's first.
// `area` is in the canvas's pixels and `revision` the saved text it lies on.
// `references` are images of the space, by path.
export interface CanvasFillRequestBody {
  path: string;
  revision: string;
  area: AreaShape;
  above: number[];
  prompt: string;
  model?: string;
  references?: string[];
}

/** The layer's picture, a PNG in base64 that is clear outside the area, and
 * the box it is drawn in, in whole canvas pixels. `mask`, a PNG of the same
 * size for the same box, shows what the model changed; it is left out where
 * that is all of the area, or none of it. */
export interface CanvasFillResponse {
  data: string;
  mask?: string;
  place: AreaBox;
  warnings: string[];
}

// A Canvas (docs/protocol.md's "Canvases"): its text, which the editor
// reads and patches as any save does, and where its layers' images are now.
export interface CanvasFileResponse {
  kind: "canvas";
  path: string;
  revision: string;
  locked?: DocumentLock;
  // Its `<title>`, its display title.
  name?: string;
  content: string;
  // The types its context gives its metadata's keys, and the contexts, as
  // a Flow read's are.
  propertyTypes?: TableColumn[];
  context?: string;
  typedIn?: Record<string, string>;
  images: Record<string, CanvasLayerImage>;
  fonts: Record<string, CanvasLayerFont>;
  luts: Record<string, CanvasLayerLut>;
  models: Record<string, CanvasLayerModel>;
}

/** Where an object's model path lands: the file's rooted path, its version
 * and size, and a digest of its contents, which a copy or a sync leaves as it
 * was. One too large to open has no digest. */
export interface CanvasLayerModel {
  path: string;
  version: string;
  bytes: number;
  digest?: string;
  owned?: true;
}

/** Where a LUT layer's path lands: the LUT file's rooted path, and its
 * version, which changes with its bytes. */
export interface CanvasLayerLut {
  path: string;
  version: string;
  owned?: true;
}

/** Where a text layer's font path lands: the font file's rooted path, its
 * version, which changes with its bytes, and the weights it holds, where the
 * host can read them. The digest of its contents is there for one a text is
 * drawn in 3D from. */
export interface CanvasLayerFont {
  path: string;
  version: string;
  weights?: FontWeights;
  digest?: string;
}

/** Where a layer's path lands: the image's rooted path, and its version,
 * which changes with its bytes. The digest of its contents is there for one
 * that is drawn in 3D. */
export interface CanvasLayerImage {
  path: string;
  version: string;
  digest?: string;
  /** The canvas reading the file owns it in its verified companion. */
  owned?: true;
  /** A vector image's own size, which a browser can't be trusted to give for
   * an SVG that sets none, and the size of one drawn in 3D, whose file the
   * page never loads. */
  size?: { width: number; height: number };
}

// GET /api/canvas/images — where each `src` asked for lands, read from the
// canvas at `path`, as an image, a font file, a LUT file or a 3D model; one
// naming nothing that is there is absent. An image or a font asked for as a
// `digest` too comes with its contents' digest, as every model does, and an
// image with its size.
export interface CanvasImagesResponse {
  images: Record<string, CanvasLayerImage>;
  fonts: Record<string, CanvasLayerFont>;
  luts: Record<string, CanvasLayerLut>;
  models: Record<string, CanvasLayerModel>;
}

/** PUT /api/canvas/tile carries the WebP and the files the stage drew,
 * keyed by the paths as written. A linked file can change without a save. */
export type CanvasTileSources = Record<string, { path: string; version: string }>;

// GET /api/canvas/digests — the SHA-256, as hex, of each image and LUT file
// `src` names, read from the canvas at `path` and by the version it was taken
// of; one that isn't there is absent. Apart from where the files land, as
// it reads every one whole.
export interface CanvasDigestsResponse {
  digests: Record<string, { version: string; digest: string }>;
}

// GET /api/canvas/recent — the space's canvases edited last, newest first,
// each with what its picture is shown by, as a folder's listing has it.
export type RecentCanvas = Pick<FolderEntry, "path" | "modified" | "canvasPicture" | "canvasTile" | "width" | "height">;

export interface RecentCanvasesResponse {
  canvases: RecentCanvas[];
}

/** An installed font family and the weights it comes in. */
export interface CanvasFontFamily {
  name: string;
  weights: FontWeights;
}

// GET /api/canvas/fonts — the font families installed where the space is
// served, which a text layer can name and its picture be drawn in.
export interface CanvasFontsResponse {
  families: CanvasFontFamily[];
}

export type CanvasTextSetting = TextWeight &
  Pick<
    CanvasTextLayer,
    "text" | "size" | "lineHeight" | "tracking" | "width" | "align" | "color" | "font" | "fontFamily" | "stroke"
  >;

export interface CanvasTextOutlinesRequestBody {
  path: string;
  layer: CanvasTextSetting;
}

/** The unrotated layout box, what a vignette fills and its ink, both offset
 * from the box's top left.
 * The SVG contains glyph paths and any outline stroke. Blank text has no ink. */
export type CanvasTextOutlinesResponse = {
  boxWidth: number;
  boxHeight: number;
  frame: VignetteFrame;
  left: number;
  top: number;
  width: number;
  height: number;
  svg: string;
} | null;

/** An asset and the scope a grant to draw it names. A pin may swap its
 * picture for a replacement that needs a different asset. */
export interface CanvasLayerRead {
  name: string;
  path: string;
  scope: string;
  /** The layer's id, when it has one. */
  id?: string;
  /** Absent for assets needed either way, including masks and LUTs. */
  when?: "saved" | "replaced";
}

// GET /api/canvas/layers — the assets the canvas at `path` can draw.
export interface CanvasLayersResponse {
  layers: CanvasLayerRead[];
}

export type FileResponse =
  TextFileResponse | TableFileResponse | ClassFileResponse | AppletFileResponse | FlowFileResponse | CanvasFileResponse;

// GET /api/file/sha256 — the lowercase hex SHA-256 of any file's bytes, the
// whole file regardless of size. A folder is a 400.
export interface FileSha256Response {
  sha256: string;
}

// GET /api/file/description — any entry's description (docs/protocol.md's
// Descriptions), read from disk; absent where it has none.
export interface FileDescriptionResponse {
  description?: string;
}

/** Where a note links to a document or embeds it: the line, counted from 1
 * over the whole file, as written, and where on it the path starts and how
 * long it is. */
export interface BacklinkMention {
  line: number;
  text: string;
  at: number;
  length: number;
}

/** A note whose own text links to a document or embeds it, by its rooted
 * path. */
export interface Backlink {
  path: string;
  mentions: BacklinkMention[];
}

// GET /api/file/backlinks — the notes linking to a document, its Links tab's
// Backlinks. A library document's come from its library and the space.
export interface BacklinksResponse {
  backlinks: Backlink[];
}

// POST /api/file/related uses the open note's text, including unsaved edits.
// Its path is excluded from the notes ranked under the folder.
export interface RelatedPassagesRequest {
  path: string;
  folder: string;
  query: string;
}

/** The best section in a note, starting at a one-based file line.
 * A possible reference can link to its target elsewhere in the note. */
export interface Passage {
  path: string;
  line: number;
  heading?: string;
  anchor?: string;
  passage: string;
  score: number;
  linksTo?: string;
}

export interface PassageResults {
  matches: Passage[];
  references: Passage[];
}

// GET /api/file/info — what the filesystem says about any entry the tree
// lists, file or folder, whatever its kind; "" is the space's own folder.
// `modified` is an ISO timestamp; `size` is in bytes and means nothing for a
// directory.
//
// `name` is the entry's whole name, extension included, and `systemFolder`
// the folder holding it on disk, as the operating system spells it: absent
// where no local disk is behind the engine.
export interface FileInfoResponse {
  kind: "file" | "directory";
  name: string;
  size: number;
  modified: string;
  systemFolder?: string;
}

// GET /api/file/system-path: where a space or `lib:` path sits on disk, as
// the operating system spells it, whether or not anything is there. Copy
// path's "from system root", which a chip naming a missing file offers too.
export interface SystemPathResponse {
  systemPath: string;
}

// GET /api/file/pixel-format — a raster image's color model, read from its
// header. `bitDepth` is bits per channel, or per palette index for
// `indexed`. `alpha` is a true alpha channel only: a palette's transparent
// entry is not one. With it, the IPTC source type its XMP declares, as in
// PictureDetails. An SVG or a non-image is a 400, a header that doesn't parse a 422.
export interface PixelFormatResponse {
  colorModel: "grayscale" | "rgb" | "cmyk" | "indexed";
  alpha: boolean;
  bitDepth: number;
  sourceType: string | null;
}

/** A raster image's pixels as its header gives them: the pixel format
 * without the source type. */
export type PixelFormat = Omit<PixelFormatResponse, "sourceType">;

// GET /api/file/video-format — a clip's ClipHeaderResponse, read from the
// container's header; a non-video is a 400, a header that doesn't parse a
// 422. `codec` is a display name ("H.264", "ProRes 422 HQ"), or the
// container's own code when unnamed here. `frameRate` is exact for a constant
// rate, the average when `variableFrameRate`, null when the header doesn't say.
export interface VideoFormatResponse {
  codec: string | null;
  frameRate: number | null;
  variableFrameRate: boolean;
}

/** What the host reads of a clip's header for its folder entry: the codec
 * and frame rate, the picture's bits per sample, an HDR transfer (`pq`,
 * `hlg`; null is SDR), transparency, the first audio track, and the first
 * frame's timecode (`01:00:00:00`, a `;` before the frames when drop-frame). */
export interface ClipDetails extends VideoFormatResponse {
  bitDepth: number | null;
  hdr: "pq" | "hlg" | null;
  alpha: boolean;
  audio: { codec: string; channels: number | null } | null;
  startTimecode: string | null;
}

// GET /api/file/waveform?path= — an audio file's waveform, in the version 2
// layout of src/protocol/waveform.ts: 200 with its bytes, 204 where the
// host keeps word that none can be made, else 404 naming the file's version
// in FILE_VERSION_HEADER. PUT ?path=&version= stores one a client made from
// that version, or with ?none=1 and no body, word that none can be.

// GET /api/file/audio-format — what the host reads of an audio file's
// header, without decoding it. Each fact is null where the header doesn't
// give it: a lossy codec has no bit depth.
export interface AudioFormatResponse {
  /** The codec's short name: `MP3`, `MP2`, `AAC`, `ALAC`, `FLAC`, `PCM`, `ADPCM`, `Opus`, `Vorbis`. */
  codec: string | null;
  /** Seconds. */
  duration: number | null;
  /** Hz, the rate the samples are stored at. */
  sampleRate: number | null;
  bitDepth: number | null;
  channels: number | null;
  /** Bits per second, an average where the rate varies. */
  bitrate: number | null;
}

/** A clip's details with the displayed size and the length its header
 * gives, which stand in for the browser's where it can't decode the clip. */
export interface ClipHeaderResponse extends ClipDetails {
  width: number | null;
  height: number | null;
  duration: number | null;
}

/** What the host reads of a picture's header for its folder entry: the IPTC
 * digital source type its XMP declares (`trainedAlgorithmicMedia`,
 * `digitalCapture`), or null where it names none, and its pixels, or null
 * where the header doesn't give them. */
export interface PictureDetails {
  sourceType: string | null;
  pixels: PixelFormat | null;
}

// POST /api/file/thumbnail-facts?path=&version= — for a clip the browser
// couldn't decode, its facts read from its header and kept in place of a
// thumbnail; a 409 when the file changed since `version`, a 422 when the
// header doesn't give its picture's size.
export interface ClipFactsResponse {
  width: number;
  height: number;
  duration?: number;
  clip: ClipDetails;
}

// A GET of a file's thumbnail that finds none names the file's version in
// this header, so a client that knows the file by its path alone makes one
// and uploads it under that version, as a gallery does with its listing's.
export const FILE_VERSION_HEADER = "X-Pragma-File-Version";

// GET /api/thumbnails — what the install's thumbnails and waveforms take;
// POST /api/thumbnails/clear drops them all, to be made again as views show
// their files.
export interface ThumbnailUsageResponse {
  bytes: number;
  count: number;
}

// The `created`/`updated` bookkeeping dates a save stamps into a document
// eligible for them (a note, not private, inside a site — docs/publishing.md's
// Frontmatter fields section). The server wrote these into the file a moment
// after the client's own save, so the client folds them into its live
// working copy.
export interface SavedDocumentDates {
  created: string;
  updated: string;
}

// `/api/file`'s PUT reply. `revision` is the file's revision after the whole
// save, date stamping included — the base the next save must name.
export interface PutFileResponse {
  revision: string;
  dates?: SavedDocumentDates;
  /** For a save into a thread's pending set: the version it made, and the one
   * it replaced. A decision may follow the user's own saves this way. */
  review?: { setId: string; previous: number; version: number };
}

// ---- /api/flow/*: what a Flow may touch

// Whose declarations and grants an /api/flow/* request is checked against: a
// Flow's, the one kind whose documents declare capabilities.
export type AccessKind = "flow";

/** A clip a granted read found, by reference: never its bytes, which can
 * run to gigabytes. `digest` is the SHA-256 of the bytes as hex; the rest is
 * what its header gives, null where it gives nothing, and `frameRate` is an
 * average where `variableFrameRate` says the rate varies. */
export interface ClipFacts {
  mediaType: string;
  digest: string;
  width: number | null;
  height: number | null;
  duration: number | null;
  frameRate: number | null;
  variableFrameRate: boolean;
}

/** A sound a granted read found, by reference as a clip is. `duration` is in
 * seconds, null where its header gives none. */
export interface SoundFacts {
  mediaType: string;
  digest: string;
  duration: number | null;
}

// What a granted read comes back as: a table already parsed, since there is
// no table-HTML parser in the browser, an image's or a clip's facts, or any
// other file's text.
export type FlowReadResult =
  | { kind: "table"; columns: TableColumn[]; rows: TableRow[] }
  // An image file by reference, as a clip is: `digest` is the SHA-256 of its
  // bytes as hex and `size` their count. Its width and height are the ones it
  // shows at, its orientation applied, null where they can't be read.
  | {
      kind: "image";
      mediaType: string;
      digest: string;
      size: number;
      width: number | null;
      height: number | null;
    }
  // An image no file holds, in base64: a canvas drawn. It carries the
  // metadata of the revision drawn, even with layer replacements, and the
  // addresses of the images drawn from files.
  | {
      kind: "image";
      mediaType: string;
      data: string;
      metadata?: MetadataEntry[];
      from?: string[];
      // A replaced canvas's original size and source revision, even for a smaller card picture.
      canvas?: { width: number; height: number; version: string; preview: boolean };
    }
  | ({ kind: "video" } & ClipFacts)
  | ({ kind: "audio" } & SoundFacts)
  // A LUT file the host could read, by reference alone.
  | { kind: "lut"; digest: string }
  | { kind: "text"; content: string };

// A generation's reply is the dispatch result itself, unwrapped.
export type GenerateResponse = GenerateResult;
export type GenerateOptionsResponse = OptionsResult;
export type GenerateObjectsResponse = ObjectsResult;

// ---- /api/providers, /api/models

// `chatgpt` is a ChatGPT sign-in: requests run on the user's ChatGPT plan,
// never on a key. `vercel` is Vercel's AI Gateway, one key for many makers'
// models.
export type ProviderKind = "anthropic" | "openai" | "google" | "vercel" | "chatgpt";
export type ProviderConnection = "api" | "subscription" | "local";

// A custom address may be a hosted gateway. Only a loopback endpoint
// counts as local, regardless of the provider's name or key requirements.
export function providerConnection(provider: { kind: ProviderKind; baseURL?: string }): ProviderConnection {
  if (provider.kind === "chatgpt") return "subscription";
  if (!provider.baseURL || !/^https?:\/\//i.test(provider.baseURL)) return "api";
  const host = URL.parse(provider.baseURL)?.hostname;
  return host === "localhost" || host === "127.0.0.1" || host === "[::1]" ? "local" : "api";
}

// A `chatgpt` provider's sign-in. `planUsage` is whether the user let
// Pragma use their ChatGPT plan: signed in without it, no request is sent.
// `message` says why the last attempt failed; it lasts until the next one.
export interface ProviderSignInStatus {
  state: "signed-in" | "signed-out" | "pending";
  email?: string;
  planUsage?: boolean;
  message?: string;
}

// Where a user reviews what each app spends of their ChatGPT plan, and caps it.
export const CHATGPT_USAGE_URL = "https://chatgpt.com/settings/usage";

// How a secret is held at rest — drives Settings' honest storage copy.
export interface CredentialStoreDescription {
  kind: "plain-files" | "safe-storage";
  encrypted: boolean;
  available: boolean;
}

// One resolved provider, with enough to render and edit its row — but never
// a key value, only whether and whence one resolves. `vendor` is set as on
// ModelProviderSummary below.
export interface ProviderRow {
  id: string;
  label: string;
  kind: ProviderKind;
  baseURL: string;
  vendor?: ProviderKind;
  textModels: string[];
  imageModels: string[];
  videoModels: string[];
  // Where the key comes from. "unreadable" is a key saved but not usable
  // here, with `keyProblem` saying why and what to do.
  keySource: "stored" | "env" | "none" | "unreadable";
  keyProblem?: string;
  // Set for a provider that signs in instead of taking a key.
  signIn?: ProviderSignInStatus;
}

export interface ProvidersResponse {
  providers: ProviderRow[];
  store: CredentialStoreDescription;
  // Whether this host can sign in: the sign-in page returns to a loopback
  // address, which only a browser on this machine reaches.
  signInAllowed: boolean;
}

// One enabled model across every configured provider, as a
// "<providerId>/<model>" ref.
export interface ModelOption {
  id: string;
  label: string;
}

// How much effort a model spends on a turn, least first: a slice of the AI
// SDK's provider-neutral reasoning scale, which each provider's package turns
// into its own setting. Its order is the one a pick moves along to the
// nearest level a model takes.
export const EFFORT_LEVELS = ["low", "medium", "high", "xhigh"] as const;
export type EffortLevel = (typeof EFFORT_LEVELS)[number];

export function isEffortLevel(value: unknown): value is EffortLevel {
  return EFFORT_LEVELS.includes(value as EffortLevel);
}

/**
 * The level a call sends for `pick`: the model's own level nearest it, or
 * none when the pick is the default, isn't a level, or the model takes none.
 */
export function effortFor(
  pick: string | undefined,
  levels: readonly EffortLevel[] | undefined,
): EffortLevel | undefined {
  const wanted = EFFORT_LEVELS.indexOf(pick as EffortLevel);
  if (wanted < 0 || !levels?.length) return undefined;
  const distance = (level: EffortLevel) => Math.abs(EFFORT_LEVELS.indexOf(level) - wanted);
  return levels.reduce((nearest, level) => (distance(level) < distance(nearest) ? level : nearest));
}

// What the assistant may do in a turn. Viewing reads and answers; Suggesting
// shows every change for the user to accept; Editing applies changes the
// moment they arrive, each with an Undo. The server enforces a mode through
// the tools it hands the model, never through the prompt alone.
export const CHAT_MODES = ["viewing", "suggesting", "editing"] as const;
export type ChatMode = (typeof CHAT_MODES)[number];

// A model as a picker groups it: under `provider`, by `model`, what that
// provider calls it (an MCP server names its models apart from their ids).
// `effortLevels` lists the levels it takes, least first, and is absent where
// Pragma can't tell what a level would do.
//
// `references` is how many of each kind it takes and `frames` which frames,
// from the host's model support file, each absent where unknown.
export interface GroupedModelOption extends ModelOption {
  provider: string;
  model: string;
  effortLevels?: EffortLevel[];
  references?: ReferenceCounts;
  frames?: FrameKind[];
  // An image model that can fill part of a picture and leave the rest.
  fills?: true;
  // A model's sizes in its catalog's own names; empty for one that takes no
  // size.
  resolutions?: string[];
  settings?: ModelSetting[];
}

/** A setting a model takes beyond its node's own inputs, as its provider's
 * catalog describes it: a choice among `options`, an on/off switch, or a
 * number from `min` to `max`. Left unset, the provider's default applies. */
export interface ModelSetting {
  name: string;
  kind: "choice" | "switch" | "number";
  options?: Array<string | number>;
  min?: number;
  max?: number;
  default?: ModelSettingValue;
  required?: boolean;
  description?: string;
}

export type ModelSettingValue = string | number | boolean;

export interface ReferenceCounts {
  image?: number;
  video?: number;
  audio?: number;
}

// A provider, or a server switched on for Flows, as a picker heads its
// models. `vendor` is set only for an entry with no baseURL, the one that
// talks to its kind's own endpoint: an LM Studio entry is the `openai` kind
// too, and must not wear OpenAI's mark.
export interface ModelProviderSummary {
  id: string;
  label: string;
  vendor?: ProviderKind;
  // A server can offer models without revealing how its upstream provider connects.
  connection?: ProviderConnection;
}

// `defaultModel` is config.json's `defaultTextModel`, the model a call that
// names none runs on; null is none, and such a call fails. `defaultEffort`
// is the level such a call runs it at when it picks none, moved to the
// model's nearest; null is the model's own.
export interface ModelsResponse {
  models: GroupedModelOption[];
  providers: ModelProviderSummary[];
  defaultModel: string | null;
  defaultEffort: EffortLevel | null;
}

// Every image model the providers list and the Flows-enabled MCP servers
// offer, as "<providerId>/<model>" refs. A server whose list couldn't be read
// is named in `failures` instead of failing the whole list. `defaultModel` is
// config.json's `defaultImageModel`.
export interface ImageModelsResponse {
  models: GroupedModelOption[];
  providers: ModelProviderSummary[];
  defaultModel: string | null;
  failures: Array<{ server: string; message: string }>;
}

// The same listing for video models; `defaultModel` is `defaultVideoModel`.
export type VideoModelsResponse = ImageModelsResponse;

// Settings → AI Models' defaults, one route each: a ref from that kind's list,
// or "" for none.
export interface DefaultModelRequestBody {
  model: string;
  // Only an ACP pick depends on a connection approved in a particular space.
  space?: string;
}

// POST /api/models/default-effort: the text default's effort, a level or ""
// for the model's own. Kept whatever the default model is: a model that
// takes no levels runs at its own.
export interface DefaultEffortRequestBody {
  effort: EffortLevel | "";
}

// What a provider's endpoint serves, split by how Pragma calls a model:
// `imageModels` and `videoModels` are the ids its kind makes images and
// videos with, `textModels` the rest. Each list is in the order the endpoint
// means: newest first by its dates, or by its catalog's priority, else as it
// lists them; never A–Z.
export interface DiscoverModelsResponse {
  textModels: string[];
  imageModels: string[];
  videoModels: string[];
}

// The JSON error body the provider, publisher, and publishing routes use.
// `need` is there when a setting fixes the refusal.
export interface ErrorBody {
  message: string;
  need?: SetupNeed;
  usage?: TokenUsage;
}

// ---- /api/sharing

// The bucket Pragma shares files from when a provider fetches them by link:
// where it is and whose access key reads it, never the secret, only whether
// one is saved and usable.
export interface SharingRow {
  kind: "s3";
  endpoint: string;
  bucket: string;
  region: string;
  accessKeyId: string;
  keySource: "stored" | "none" | "unreadable";
  keyProblem?: string;
}

export interface SharingResponse {
  sharing: SharingRow | null;
  store: CredentialStoreDescription;
}

// The fields replace what's saved. A `secretAccessKey` is kept only once a
// file has gone into the bucket, out by its link and been deleted again;
// left out, the saved secret stays.
export interface SaveSharingRequestBody {
  endpoint: string;
  bucket: string;
  region?: string;
  accessKeyId: string;
  secretAccessKey?: string;
}

// ---- /api/mcp-servers

// A server's OAuth sign-in. `message` says why the last attempt failed, or
// that a sign-in expired; it lasts until the next attempt.
export type McpSignInState = "signed-in" | "signed-out" | "pending";

export interface McpSignInStatus {
  state: McpSignInState;
  message?: string;
}

// One configured MCP server, with enough to render and edit its row — never
// the token value, only whether one is stored.
export interface McpServerRow {
  id: string;
  label: string;
  url: string;
  keySource: "stored" | "none" | "unreadable";
  keyProblem?: string;
  // A sign-in is used ahead of a stored token.
  signIn: McpSignInStatus;
  assistant: boolean;
  // Whether pragma's own nodes may use the server; `flowsAvailable` says
  // whether any node can, which decides whether the switch is offered.
  flows: boolean;
  flowsAvailable: boolean;
}

export interface McpServersResponse {
  servers: McpServerRow[];
  store: CredentialStoreDescription;
  // Whether this host can sign in: the sign-in page returns to a loopback
  // address, which only a browser on this machine reaches.
  signInAllowed: boolean;
}

// What POST /api/mcp-servers/connect found. A server that refused for want of
// credentials has a sign-in started when it offers OAuth and this host can
// sign in; otherwise it needs a token.
export type McpServerConnectResponse =
  | { state: "connected"; tools: string[] }
  | { state: "sign-in"; authorizationUrl: string }
  | { state: "needs-token"; message: string };

// What POST /api/mcp-servers/sign-in answers: the page to approve the
// sign-in on, for the user's own browser.
export interface McpSignInStartResponse {
  authorizationUrl: string;
}

// ---- /api/publishers, /api/space/site, /api/space/publish

export type PublisherKind = "sogma";

export interface PublisherRow {
  id: string;
  label: string;
  kind: PublisherKind;
  baseURL: string;
  configured: boolean;
  keySource: "stored" | "none" | "unreadable";
  keyProblem?: string;
}

export interface PublishersResponse {
  publishers: PublisherRow[];
  store: CredentialStoreDescription;
}

export interface PublisherSaveResult {
  // Set when the verification call itself failed (network error) even though
  // the key was still accepted ("can't disprove it") — see publisher.ts.
  error?: string;
}

// A site as Sogma knows it. New Site's error body carries one back when the
// remote create succeeded but local scaffolding then failed and the automatic
// rollback couldn't confirm the site was gone — a retry sends it back so the
// route redoes only the local steps against that same site instead of
// minting a second one.
export interface ExistingSogmaSite {
  id: string;
  slug: string;
  name: string;
  domain?: string;
  primaryDomain: string | null;
}

export interface CreateSiteResponse {
  path: string;
  siteId: string;
  siteSlug: string;
}

export interface CreateSiteErrorBody extends ErrorBody {
  existingSite?: ExistingSogmaSite;
}

// ---- /api/space/site/settings

// One editable site setting, already resolved from the publisher's own
// settings schema (protocol/settingsSchema.ts) so the client never parses
// JSON Schema itself. `pointer` is the field's JSON Pointer into the
// service's settings object and doubles as the form control's id; `value`
// is what it currently holds.
interface SiteSettingsFieldBase {
  pointer: string;
  label: string;
  description?: string;
  placeholder?: string;
  group?: string;
}

// Text, "" for unset. An image field's value is the `public_id` of a file
// the site holds.
export interface SiteSettingsTextField extends SiteSettingsFieldBase {
  kind?: "image";
  value: string;
  // What an image field's current file looks like, when it holds one.
  preview?: SiteImagePreview;
}

// An on/off switch, which has no unset state to show.
export interface SiteSettingsToggleField extends SiteSettingsFieldBase {
  kind: "toggle";
  value: boolean;
}

export type SiteSettingsField = SiteSettingsTextField | SiteSettingsToggleField;

// A file the publisher holds, as the form shows it. `url` is null until the
// service has finished checking the file, or when it can't be read; `label`
// then says which.
export interface SiteImagePreview {
  url: string | null;
  label: string;
}

// Uploads one space image to a site's publisher, for an image setting. The
// setting itself changes only on Save, which sends the returned `publicId`.
export interface SiteImageUploadRequestBody {
  path: string;
  image: string;
}

export interface SiteImageUploadResponse {
  publicId: string;
  preview: SiteImagePreview;
}

export interface SiteSettingsResponse {
  // The site's name as the publisher holds it, or `_site.json`'s copy when
  // the publisher's couldn't be read. Titles the dialog and fills its Name.
  siteName: string;
  // Set when the read found `_site.json`'s copy of the name out of date and
  // rewrote it, so the views that show the copy can reload.
  siteNameUpdated?: boolean;
  // The label of the publisher this site is bound to, which only the server
  // can name: a `_site.json` without a `publisherId` resolves to the first
  // configured publisher, so the client can't derive it from the site alone.
  publisherLabel: string;
  fields: SiteSettingsField[];
  // How many settings the publisher declares that this pragma can't draw.
  // Surfaced rather than silently dropped, so nobody hunts for a setting
  // the service has and the form doesn't show.
  skipped: number;
  // The site's own assets folder from `_site.json`, "" when unset. Local
  // to the space, unlike `fields`, which the publisher holds.
  assetsFolder: string;
}

// What one Save changes, and nothing else. `edits` are the publisher's
// settings keyed by pointer, as a merge patch: anything absent stays
// untouched, which keeps a write from clobbering settings this pragma never
// rendered. `null` clears one; a toggle is sent as `true` or `false`.
// `name` and `assetsFolder` ("" clears it) are present only when changed.
export interface SiteSettingsChanges {
  edits: Record<string, string | boolean | null>;
  name?: string;
  assetsFolder?: string;
}

export interface SaveSiteSettingsRequestBody extends SiteSettingsChanges {
  path: string;
}

// What `_site.json` holds after a Save: the name the publisher stored,
// which it trims, and the assets folder as a site-relative path.
export interface SaveSiteSettingsResponse {
  siteName: string;
  assetsFolder: string;
}

// The keys a refusal blames General's two fields with. A setting is blamed
// by its `SiteSettingsField.pointer`, which always starts with "/".
export const SITE_NAME_FIELD = "name";
export const SITE_ASSETS_FOLDER_FIELD = "assetsFolder";

// A rejected Save names the control to blame where it can, so the dialog
// can point at it instead of at the whole form.
export interface SiteSettingsErrorBody extends ErrorBody {
  field?: string;
}

/** Something a publish did to the body that the file on disk does not show.
 * `warn` is an embed left as written, which is a broken image on the live
 * page; `info` is a choice worth knowing about that cost nothing, such as an
 * image sent from outside the site folder. */
export interface PublishNote {
  level: "info" | "warn";
  text: string;
}

/** How many published pages the order named. Below two, nothing was sent. */
export interface PublishOrderResponse {
  pages: number;
}

export interface PublishDocumentResponse {
  id: string;
  url: string;
  pushed: string;
  /** The publication date a first push added to the frontmatter, when it
   * added one (docs/publishing.md's Publishing a document section). */
  date?: string;
  // Empty when a publish has nothing to report — see docs/publishing.md's
  // Images section.
  notes: PublishNote[];
  // Every file the publish wrote back into: each section `index.md` it
  // published first, then the document itself.
  writeBacks: PublishWriteBack[];
}

// The editor can advance to the published revision only if it held the
// file the metadata was added to. A second editor may have saved meanwhile.
export interface PublishWriteBack {
  path: string;
  baseRevision: string;
  revision: string;
  id: string;
  pushed: string;
  date?: string;
}

// ---- /api/chat

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

/** The range the user has selected in the editor, from one cursor
 * position to another. Lines are whole-file numbers, the ones the gutter
 * shows, which for a note count the frontmatter and lifted
 * heading its text area never displays. Both count from 1, and a column
 * counts UTF-16 code units, as the editor's own positions do. */
export interface SelectedRange {
  startLine: number;
  startColumn: number;
  endLine: number;
  endColumn: number;
}

// A proposed rewrite of a whole file. `before` is the text the assistant based
// it on, so the client diffs exactly the change it meant to make, even when
// the file has moved on since.
export interface ProposedFileEdit {
  path: string;
  before: string;
  newContent: string;
  // The file's revision when `before` was read. A write nobody reviewed names
  // it as its base, so it refuses a file that has changed since.
  revision: string;
  // The "<providerId>/<model>" ref the turn ran on, which a save of the edit
  // names, so History says which model made it.
  model?: string;
  // The `HandedWrite` it came as, which its save names.
  operation?: string;
}

// A file or folder the assistant proposes to create, under the name the
// create route makes it with. `content` is present when a file should be
// born with text (a new applet, say) rather than empty.
export interface ProposedCreate {
  parentPath: string;
  name: string;
  type: "file" | "directory";
  content?: string;
}

/** One file or folder a turn proposes to create or change. */
export type ProposedChange = ({ kind: "create" } & ProposedCreate) | ({ kind: "edit" } & ProposedFileEdit);

/** A change as a turn hands it back. `needs` lists, by their places in the
 * turn's changes, the ones it needs written first: a Table a Flow names, the
 * folder a new file goes in. Absent when it needs none. `outside` marks one
 * outside every folder the thread may change, naming the scope it falls in,
 * "" for the space's own: it waits for the user, who may allow that scope. */
export type TurnChange = ProposedChange & { needs?: number[]; outside?: string };

export interface ChatResponse {
  reply: string;
  usage?: TokenUsage;
  // Names assigned to image snapshots kept with an agent turn.
  attached?: ChatAttachment[];
  // Only the live reply can request a prediction. A restored transcript
  // never triggers a model call.
  suggestionId?: string;
  // The files and folders the assistant proposes to create or change, one
  // entry each, in the order they are written: a folder before what goes in
  // it. Nothing is written until the user accepts, or in Editing as the
  // reply arrives. An edit to a document on screen is drawn over it.
  changes?: TurnChange[];
  // Set when the assistant proposes an image. Nothing is made until the user
  // picks the image model on its card and generates it there.
  proposedImage?: ProposedImage;
  // The images the assistant looked at this turn, by space path: each one was
  // sent to the model, which the user is told under the reply.
  lookedAt?: string[];
  // The same for images made in this thread, by name.
  lookedAtChatImages?: string[];
  // The skills the assistant read this turn, by folder name, which the user
  // is told under the reply.
  usedSkills?: string[];
  // Set when the assistant looked at a gallery's thumbnails this turn: the
  // folder, by space path ("" for the space's own), and how many were sent.
  lookedAtGallery?: { folder: string; images: number };
  // The web pages the assistant read this turn, which the user is shown
  // under the reply and later turns are handed again.
  readPages?: ReadPage[];
  // The links the assistant asked to read that the user never wrote in the
  // thread, each shown to the user to add.
  askedToRead?: string[];
  // Set, with `reply` empty, when the turn ended without a reply.
  unanswered?: ChatUnanswered;
  // Set when the turn used every step it may take, to how many that is: its
  // work may be unfinished, so the user is offered to continue it.
  stepLimit?: number;
  // The files the assistant changed in the space during the turn, each made
  // as its tool ran.
  written?: WrittenChange[];
}

/** One file the assistant changed in the space itself. It is "unsure" when
 * the write was cut off and the file has since changed again, so nothing
 * tells whether it was made. */
export interface WrittenChange {
  operation: string;
  path: string;
  /** The assistant made it. */
  created?: true;
  /** It is a folder. */
  folder?: true;
  state: "made" | "undone" | "unsure";
  /** Undo can still put back what it replaced. */
  undo?: true;
}

/** POST /api/threads/undo */
export interface ThreadUndoRequestBody {
  id: string;
  operation: string;
}

/** GET /api/threads/handed?page=: a change to a file, for the window that sent
 * the turn to make itself if it has the file open. Answered with a 204 when
 * there is none after a while. `before` is the text at `revision`. */
export interface HandedWrite {
  operation: string;
  path: string;
  revision: string;
  before: string;
  content: string;
}

/** What the window does with one. It says "take" before it makes the change,
 * and then saves the file naming the operation; "leave" is for a file it
 * doesn't have open, which the host writes itself. "changed" and "refuse"
 * leave the file as it is. */
export type HandedAnswer = "take" | "leave" | "changed" | "refuse";

/** POST /api/threads/handed */
export interface HandedAnswerRequestBody {
  operation: string;
  answer: HandedAnswer;
}

/** A web page the assistant read, kept with the thread as `file`, from the link
 * it asked for, at `readAt` (ms since the epoch). A short page went to it
 * whole; from a longer one, only the `answer` to its `query`. */
export interface ReadPage {
  file: string;
  url: string;
  title: string;
  readAt: number;
  query?: string;
  answer?: string;
  /** Only reuse an answer while the kept Markdown matches this revision. */
  markdownRevision?: string;
}

/** An image the assistant proposes: the prompt for an image model, and the
 * aspect ratio it asks for, one of IMAGE_ASPECT_RATIOS (aspectRatio.ts). */
export interface ProposedImage {
  prompt: string;
  aspectRatio?: string;
  references?: ChatImageReference[];
}

/** An image another is made from, numbered as the prompt's `@image_N` names
 * it: an image of the space or a library by its rooted path, or one made
 * earlier in the same thread by its name. */
export type ChatImageReference = { pin: number; path: string } | { pin: number; image: string };

/** Why a turn ended without a reply: a model call spent its whole output
 * limit, which the model's thinking counts toward when `thinking`; the
 * conversation filled the model's context window first; the turn's last
 * step, which can call no tool, wrote nothing either; or the model wrote
 * nothing. */
export type ChatUnanswered =
  | { reason: "outputLimit"; outputTokens: number; thinking: boolean }
  | { reason: "contextLimit" }
  | { reason: "stepLimit"; steps: number }
  | { reason: "empty" };

// ---- /api/threads

const isMintedId = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{32}$/.test(value);

/** A thread id: 32 lowercase hex digits, minted by the client that starts the
 * thread, so a turn that fails still belongs to a thread it can name. */
export const isThreadId = (value: unknown): value is string => isMintedId(value);

/** A turn id, minted the same way by the client that sends the turn, so a
 * message sent twice is known for one. */
export const isTurnId = (value: unknown): value is string => isMintedId(value);

/** A window's name for itself, minted the same way as it loads. */
export const isPageId = (value: unknown): value is string => isMintedId(value);

export function isClaudeAgent(value: unknown): value is "claude-code" | "claude-subscription" {
  return value === "claude-code" || value === "claude-subscription";
}

export function isChatAgent(value: unknown): value is NonNullable<ThreadSummary["agent"]> {
  return isClaudeAgent(value) || value === "codex" || value === "antigravity";
}

/** A thread as the Threads list shows it. `scope` is the folder whose thread it is,
 * "" for the space's own; `title` is the one given, else the first message's
 * first line. Times are milliseconds since the epoch. `formerScope` is set
 * for a thread whose folder no longer opens a scope: that folder, `scope` then
 * being the scope that holds it now.
 *
 * `allowed` lists the folders the user let it change besides, oldest first. */
export interface ThreadSummary {
  id: string;
  agent?: "claude-code" | "claude-subscription" | "codex" | "antigravity";
  agentModel?: string;
  model?: string;
  scope: string;
  title: string;
  created: number;
  updated: number;
  formerScope?: string;
  allowed?: ThreadAllowance[];
  /** When the user closed it, absent while it's open. */
  closed?: number;
  /** The user pinned it. A closed one keeps its pin for when it's reopened. */
  pinned?: true;
}

/** A folder a thread may change besides its scope's, the folders in it
 * included. `gone` once the folder isn't there: it then covers nothing, and
 * covers its tree again if the folder comes back. */
export interface ThreadAllowance {
  folder: string;
  gone?: true;
}

/** A card's words as kept: text, and paths drawn as path labels, each with
 * what follows it at once. */
export type ChatSentence = (string | { path: string; after?: string })[];

export function isChatSentence(value: unknown): value is ChatSentence {
  return (
    Array.isArray(value) &&
    value.every((part: unknown) => {
      if (typeof part === "string") return true;
      if (typeof part !== "object" || part === null) return false;
      const { path, after } = part as Record<string, unknown>;
      return typeof path === "string" && (after === undefined || typeof after === "string");
    })
  );
}

/** One row of a turn's change card as kept: the entry it changes, a folder
 * marked so, what the row last said of the change ("Created", "Not
 * applied") and how that went, the color a reopened thread draws it in. A
 * Flow's row keeps a line for each node the change touched. */
export interface ChatCardRow {
  path: string;
  folder?: true;
  said: string;
  state: ChatCardRowState;
  lines?: ChatCardLine[];
}

export type ChatCardRowState = "pending" | "applied" | "changed" | "declined";

/** A node a Flow change touched, by its label ("Join Text · separator"),
 * and what the change does to it ("added", "Append → Prepend", "yours
 * kept"). */
export interface ChatCardLine {
  name: string;
  said: string;
  kind: ChatCardLineKind;
}

export type ChatCardLineKind = "added" | "removed" | "changed" | "kept";

const CARD_ROW_STATES: readonly string[] = ["pending", "applied", "changed", "declined"] satisfies ChatCardRowState[];
const CARD_LINE_KINDS: readonly string[] = ["added", "removed", "changed", "kept"] satisfies ChatCardLineKind[];

function isChatCardLines(value: unknown): value is ChatCardLine[] {
  return (
    Array.isArray(value) &&
    value.every((line: unknown) => {
      if (typeof line !== "object" || line === null) return false;
      const { name, said, kind } = line as Record<string, unknown>;
      return (
        typeof name === "string" &&
        typeof said === "string" &&
        typeof kind === "string" &&
        CARD_LINE_KINDS.includes(kind)
      );
    })
  );
}

export function isChatCardRows(value: unknown): value is ChatCardRow[] {
  return (
    Array.isArray(value) &&
    value.every((row: unknown) => {
      if (typeof row !== "object" || row === null) return false;
      const { path, folder, said, state, lines } = row as Record<string, unknown>;
      return (
        typeof path === "string" &&
        (folder === undefined || folder === true) &&
        typeof said === "string" &&
        typeof state === "string" &&
        CARD_ROW_STATES.includes(state) &&
        (lines === undefined || isChatCardLines(lines))
      );
    })
  );
}

/** An image made in a thread and kept with it, never in the space: its name
 * among the thread's images, the model that made it, the prompt and the
 * references it was made from, and the rooted paths the user saved copies
 * of it at. */
export interface ChatImage {
  name: string;
  model: string;
  prompt: string;
  references?: ChatImageReference[];
  saved?: string[];
}

/** What a reopened thread shows, in order: each message, each reply or why
 * there was none, each turn that failed, with any `reply` it had begun, or
 * that the user `stopped`, and each card in its last words, with the images
 * made from it. */
export type ThreadEntry =
  | { kind: "asked"; text: string; attached?: ChatAttachment[]; interrupted?: true }
  | ({ kind: "answered" } & Pick<
      ChatResponse,
      | "reply"
      | "usage"
      | "unanswered"
      | "stepLimit"
      | "lookedAt"
      | "lookedAtGallery"
      | "lookedAtChatImages"
      | "usedSkills"
      | "readPages"
      | "askedToRead"
    >)
  | { kind: "failed"; message: string; need?: SetupNeed; reply?: string; usage?: TokenUsage; stopped?: true }
  | { kind: "written"; changes: WrittenChange[] }
  | { kind: "card"; text: ChatSentence; failure?: true; rows?: ChatCardRow[]; images?: ChatImage[] };

export interface ThreadListResponse {
  threads: ThreadSummary[];
}

// /api/threads/open?id=
export interface ThreadLogResponse {
  thread: ThreadSummary;
  entries: ThreadEntry[];
  /** An unanswered prompt still has a thread owner. Only the owning
   * process can report tool progress. */
  agentBusy?: true;
}

/** A thread can retain recoverable manual edits after its pending set closes. */
export interface ThreadReviewSummary {
  id: string;
  setId?: string;
  version: number;
  changes: { path: string; kind: ThreadReviewChangeKind }[];
  jobs: number;
  recoveries: number;
}

/** What Keep would do to the space; `folder` adds one. */
export type ThreadReviewChangeKind = "create" | "edit" | "delete" | "folder";

export interface ThreadReviewChange {
  path: string;
  kind: ThreadReviewChangeKind;
  /** The scope a change outside the thread's folders falls in, "" for the
   * space's own, which the user can let the thread change. */
  outside?: string;
  actors: ("assistant" | "user" | "picture" | "test")[];
  before?: string;
  after?: string;
}

export interface ThreadReviewResponse extends ThreadReviewSummary {
  changes: ThreadReviewChange[];
  pendingJobs: string[];
  recovered: { path: string; revision: string; text?: string }[];
}

/** /api/threads/recovery/delete: the recovered edits to remove for good, by
 * the revisions a review listed. */
export interface ThreadRecoveryDeleteRequestBody {
  id: string;
  revisions: string[];
}

/** /api/threads/review/original?id=&path=: the space's copy of one document a
 * thread's pending set changes, taken as the set first changed it. */
export interface ThreadReviewOriginalResponse {
  setId: string;
  /** Null for a document the set adds. */
  text: string | null;
  /** The space's copy differs from `text` now, so Keep refuses the set. */
  outdated: boolean;
}

/** The host resolves the sandbox and the full set from the thread.
 * A decision cannot supply a subset of paths or bypass a later edit. */
export interface ThreadReviewRequestBody {
  id: string;
  setId: string;
  version: number;
  action: "keep" | "discard";
  /** The changes shown as outside the thread's folders. Keep refuses a set
   * with one the user wasn't told of. */
  outside: string[];
}

/** /api/threads/record: a card's words as they stand now, its earlier words
 * replaced in place, and what the assistant is told of the user's decision. */
export interface ThreadRecordRequestBody {
  id: string;
  card?: { id: string; text: ChatSentence; failure?: true; rows?: ChatCardRow[] };
  note?: string;
}

// /api/threads/named?id=: whether the model was naming the thread, so its title
// may have changed.
export interface ThreadNamedResponse {
  waited: boolean;
}

export interface ChatSuggestionRequestBody {
  id: string;
  suggestionId: string;
}

export interface ChatSuggestionResponse {
  suggestion?: string;
}

export interface ThreadRenameRequestBody {
  id: string;
  title: string;
}

/** Closes a thread, or reopens it with `closed: false`. */
export interface ThreadCloseRequestBody {
  id: string;
  closed: boolean;
}

/** Pins a thread, or unpins it with `pinned: false`. */
export interface ThreadPinRequestBody {
  id: string;
  pinned: boolean;
}

export interface ThreadDeleteRequestBody {
  id: string;
}

/** POST /api/threads/allow: lets a thread change a folder besides its own, in
 * the space or a library whose Assistant setting is Read & write, or with
 * `allow: false` takes that back. Answers the thread's allowances as they
 * stand after. */
export interface ThreadAllowRequestBody {
  id: string;
  folder: string;
  allow: boolean;
}

export interface ThreadAllowResponse {
  allowed: ThreadAllowance[];
}

/** POST /api/threads/images: makes an image for a thread's card, on `model`, a
 * "<providerId>/<model>" ref or blank for the default image model. */
export interface ChatImageRequestBody {
  id: string;
  card: string;
  prompt: string;
  model?: string;
  aspectRatio?: string;
  resolution?: string;
  references?: ChatImageReference[];
}

/** The image made and kept with the thread, and what its model changed or
 * ignored, said for a user to read. GET /api/threads/images?id=&name= serves
 * its bytes. */
export interface ChatImageResponse {
  image: ChatImage;
  warnings: string[];
}

/** POST /api/threads/images/save: copies a thread's image into `folder`, a rooted
 * path, under its own name or, when that is taken, the name stepped around it. */
export interface ChatImageSaveRequestBody {
  id: string;
  image: string;
  folder: string;
}

export interface ChatImageSaveResponse {
  path: string;
  pending?: true;
}

// ---- /api/git/*

export interface GitFileEntry {
  path: string;
  // Two-char git short-status code (index + working_dir), e.g. "M ", "??".
  statusCode: string;
}

export type GitStatus =
  | { isRepo: true; restricted?: false; branch: string | null; ahead: number; behind: number; files: GitFileEntry[] }
  // A repository was found but the space isn't trusted, so no git command ran.
  // `trust` says whether the user has been asked; `parentRepo` is the
  // repository's root when it sits above the space rather than at it.
  | { isRepo: true; restricted: true; trust: "undecided" | "declined"; parentRepo?: string }
  | { isRepo: false };

// What a git action did, for a client holding editor buffers over the same
// working tree. Only pull and sync rewrite files, so only they report
// `changedPaths`/`deletedPaths` — space-relative, spelled as GitFileEntry
// spells them, so a caller re-reads exactly what moved rather than reloading
// everything it has open.
export interface GitActionResponse {
  status: GitStatus;
  changedPaths?: string[];
  deletedPaths?: string[];
}

// ---- /api/applet/info, /api/updates/check

export interface AppletInfoResponse {
  version: string;
  /** The page that holds this version's release notes. Absent when the build
   * links none, and the Release notes link stays hidden. */
  releaseNotesUrl?: string;
}

// The full update lifecycle. A check that installs nothing (a browser tab's,
// the macOS desktop app's) reports only "checking", "available",
// "not-available" and "error"; the desktop app on Windows and Linux adds the
// download phases, and an unpackaged build answers "unsupported".
//
// `downloadUrl`: where to download a release the app can't install itself.
export type UpdateStatus =
  | { phase: "checking" }
  | { phase: "available"; version: string; downloadUrl?: string }
  | { phase: "not-available" }
  | { phase: "downloading"; percent: number }
  | { phase: "downloaded"; version: string }
  | { phase: "error"; message: string }
  | { phase: "unsupported" };

// The misspelled word a right-click in the desktop app landed on, as
// Chromium reports it, with its dictionary's suggestions.
export interface Misspelling {
  word: string;
  suggestions: string[];
}

// The languages the desktop app's spellchecker checks a word against, and
// every language it has a dictionary for.
export interface SpellcheckLanguages {
  chosen: string[];
  available: string[];
}

// A desktop switch goes through the editor's save guard. A link's entry
// waits for the new window to open the requested space.
export type LinkRequest = { switchSpace: string } | { open: { path: string; folder: boolean } } | { refusal: string };

// The desktop app's macOS menu bar as the page describes it, for the main
// process to draw. A pick of a command item comes back to the page as its
// command and argument; a role is one of macOS's own items, run by the
// system. A chord is in the keybinding grammar, canonical.
export type MenuBarRole =
  | "about"
  | "services"
  | "hide"
  | "hideOthers"
  | "unhide"
  | "quit"
  | "undo"
  | "redo"
  | "cut"
  | "copy"
  | "paste"
  | "pasteAndMatchStyle"
  | "delete"
  | "selectAll"
  | "close"
  | "togglefullscreen"
  | "toggleDevTools"
  | "minimize"
  | "zoom"
  | "front";

export type MenuBarItem =
  | { separator: true }
  // `chord` replaces the role's own shortcut.
  | { role: MenuBarRole; chord?: string }
  | { label: string; submenu: MenuBarItem[] }
  // Without a command, a line that only says something.
  | { label: string; command?: string; arg?: unknown; enabled: boolean; checked?: boolean; chord?: string };

export interface MenuBarMenu {
  label: string;
  // The Window or Help menu, which macOS adds its own items to.
  role?: "window" | "help";
  items: MenuBarItem[];
}

// ---- Request bodies. A handler that trusts its body reads it as the type;
// one that validates reads it as Partial<> (or with every field unknown, see
// routes/shared.ts) and narrows. No route reads a field these don't name.

// /api/space: switch, init, layout

export interface SwitchSpaceRequestBody {
  path: string;
}

// Each folder list, the zoomed folder ("" for the whole space) and the
// groups may be sent alone; the server writes whichever are present. The
// focused group and `recent` go with the groups.
export interface LayoutRequestBody {
  collapsedFolders?: string[];
  expandedFolders?: string[];
  foldedBookmarkGroups?: string[][];
  zoomedFolder?: string;
  groups?: LayoutGroup[];
  focusedGroup?: number;
  recent?: RecentEntry[];
}

// /api/space: entries, binder order, folder properties

export interface CreateEntryRequestBody {
  parentPath: string;
  name: string;
  type: "file" | "directory";
  // Optional seed text for a new file — the assistant's propose_create_document
  // sends this when it's scaffolding a file with content; the tree's own
  // "New note" button omits it and gets an empty file.
  content?: string;
}

// POST /api/space/create-from-template: a copy of the template at
// `template`, made in `parentPath` under the name typed for it. The path is
// rooted, in a folder the space's `_presets.json` lists for templates, or
// with `source` "pragma" one GET /api/templates lists. The reply is
// CreateEntryResponse.
//
// `now`, the user's local time with its offset, as
// `2026-11-09T14:30:05+01:00`, is the moment its dates take; without it,
// the host's own.
export interface CreateFromTemplateRequestBody {
  template: string;
  parentPath: string;
  name: string;
  source?: "space" | "pragma";
  now?: string;
}

// GET /api/space/template-name?template=&source=&now=: the name a copy of
// that template starts with before the user types one, "" for none.
export interface TemplateNameResponse {
  name: string;
}

// GET /api/templates: Pragma's own templates, which New ▸ Template offers
// after the space's.
export interface PragmaTemplatesResponse {
  templates: TemplateEntry[];
}

// GET /api/sizes: Pragma's own size Tables, which a size picker offers after
// the space's, each path relative to where Pragma keeps them.
export interface PragmaSizesResponse {
  sizes: SizeEntry[];
}

// GET /api/luts: the LUT files Pragma ships, which a LUT menu offers after the
// space's, each path the address GET /api/luts/raw?path= answers its bytes at.
export interface PragmaLutsResponse {
  luts: LutEntry[];
}

// POST /api/space/copy-lut copies the LUT at that address into the space,
// unless its LUT folders already hold a copy, and answers the copy's rooted
// path, which a canvas or a Flow links. `made` says it is a new file.
export interface CopyLutRequestBody {
  lut: string;
}

export interface CopyLutResponse {
  path: string;
  made: boolean;
}

// POST /api/space/upload has no request-body shape to name: it carries the
// file's raw bytes, with `dir` and `name` as query parameters. The one write
// route that isn't a JSON envelope — base64 inside JSON would inflate every
// image by a third on the way to a local disk, and the bytes have no fields
// for a contract to pin. The reply is UploadEntryResponse.

export interface MoveEntryRequestBody {
  from: string;
  to: string;
  /** Where the entry goes in the destination folder's manual order, for a
   * move between folders: after the entry of this name, or first for null.
   * A response's `wasAfter`, passed back, puts an entry back in its place. */
  after?: string | null;
  /** The `rewrites` of the move this one takes back: each path it wrote is
   * put back as it was written, where that still names the same entry. */
  restore?: Record<string, RewrittenPath[]>;
}

/** A move's 409 when the folder it goes to already holds its name, as names
 * fold: the entry in the way, and the name the move could take instead,
 * stepped around it as a duplicate's is. */
export interface MoveNameTakenBody extends ErrorBody {
  taken: { name: string; type: "file" | "directory" };
  free: string;
}

// POST /api/space/duplicate — a file only. The copy's name is chosen by the
// server, so the reply is a CreateEntryResponse naming the path it made.
export interface DuplicateEntryRequestBody {
  path: string;
}

export interface DeleteEntryRequestBody {
  path: string;
  trash?: boolean;
  // Removes a folder only while it holds nothing, past the trash, refusing
  // one that holds anything with a 409.
  ifEmpty?: boolean;
}

export interface LinkedFromRequestBody {
  paths: string[];
}

// GET and POST /api/trash-settings: whether Delete offers to move to the
// trash, one answer for every browser on the host. It only picks what the
// confirmation offers: the delete request carries the choice that was
// confirmed, so a change made elsewhere meanwhile never turns a trash into a
// permanent delete.
export interface TrashSettings {
  moveToTrash: boolean;
}

// GET and POST /api/skill-settings: whether the assistant uses the user's own
// skills, from `~/.agents/skills/`, one answer for every browser on the host.
export interface SkillSettings {
  userSkills: boolean;
}

// GET and POST /api/file-type-settings: whether the space lists every file,
// not only those Pragma opens, one answer for every browser on the host.
export interface FileTypeSettings {
  showAllFileTypes: boolean;
}

// GET and POST /api/file-migration-settings: whether opening a space may rewrite
// its files saved in an older format, one answer for every space on the host.
export interface FileMigrationSettings {
  migrateFiles: boolean;
}

// /api/history/* — earlier versions of the space's files, kept as host state.

/** Who made the change that replaced a version's text: your own save, an
 * accepted assistant edit, a Flow's write or its accepted proposal, links
 * updated after a move, a publish stamp, a restore, or a change made outside
 * Pragma. */
export type HistorySource = "edit" | "assistant" | "flow" | "links" | "published" | "restored" | "outside";

export interface HistoryVersion {
  id: string;
  /** When it was kept, in milliseconds since the epoch. */
  time: number;
  source: HistorySource;
  /** Which one made it: for `flow` the Flow's space path, for `assistant` the
   * "<providerId>/<model>" ref its turn ran on. */
  sourceRef?: string;
}

export interface HistoryFile {
  path: string;
  /** When its newest version was kept. */
  latest: number;
}

export interface HistoryFilesResponse {
  files: HistoryFile[];
}

export interface HistoryVersionsResponse {
  versions: HistoryVersion[];
}

export interface HistoryVersionResponse {
  content: string;
  /** The text of the version kept next, which this version's change left;
   * absent for the newest version, whose change left `current`. */
  next?: string;
  /** The file's text now; absent once the file is gone. */
  current?: string;
}

export interface HistorySettings {
  keepHistory: boolean;
}

export interface GenerationLogSettings {
  keepGenerationLog: boolean;
}

export interface ChatSettings {
  promptSuggestions: boolean;
}

// POST /api/space/trash/delete — one entry of the trash by its bare name.
// Emptying the whole trash is its own route, POST /api/space/trash/empty, so
// no missing field can ever mean "everything".
export interface DeleteFromTrashRequestBody {
  name: string;
}

// POST /api/space/trash/move — one entry of the trash, by its bare name, into
// `dir`, a folder of the space ("" is its top level). The reply names where
// it landed: a name already taken there is stepped around.
export interface MoveFromTrashRequestBody {
  name: string;
  dir: string;
}

export interface MoveFromTrashResponse {
  path: string;
}

// POST /api/space/local-sort: how one folder, in any root, lists on this
// install. `sort: null` shows its own order. `arrangement` is a dragged
// order's entry names; null forgets the one kept, absent keeps it.
export interface LocalSortRequestBody {
  dir: string;
  sort: SortChoice | null;
  arrangement?: string[] | null;
}

// POST /api/space/table-layout: how one Table draws its rows, in any root,
// on this install. Its file's own layout keeps nothing.
export interface TableLayoutRequestBody {
  path: string;
  layout: TableLayout;
}

// POST /api/space/table-column-id: a Table column's id changed in the Flows
// that name it, before the Table's own save changes it there. Without
// `apply`, nothing is written, and `flows` lists what would be.
export interface TableColumnIdRequestBody {
  path: string;
  from: string;
  to: string;
  apply: boolean;
}

export interface TableColumnIdResponse {
  /** The Flows naming the column, as space paths. */
  flows: string[];
}

// POST /api/space/flow-app-mode: whether one Flow shows App mode, in any
// root, on this install. Its file's own `appModeActive` keeps nothing.
export interface FlowAppModeRequestBody {
  path: string;
  appMode: boolean;
}

// GET /api/space/frame-folder?clip=&context=: the folder a frame of that
// clip, seen in that context, saves to by default on this install. A rooted
// path, "" for the space's top folder. A context is the scope a surface's
// tab is seen in, its folder's rooted path, "" for the space's own.
export interface FrameFolderResponse {
  folder: string;
}

// POST /api/space/frame-folder: remembers the folder a frame seen in
// `context` was saved to, for every clip seen there.
export interface FrameFolderRequestBody {
  context: string;
  folder: string;
}

// The mode a row's card was last switched to in a context.
export const CARD_MODES = ["read", "edit"] as const;
export type CardMode = (typeof CARD_MODES)[number];

export function isCardMode(value: unknown): value is CardMode {
  return CARD_MODES.includes(value as CardMode);
}

// How every gallery seen in a context draws its folder: tiles of a size, or
// cards that carry each entry's description.
export const GALLERY_LAYOUTS = ["tiles-small", "tiles-medium", "tiles-large", "cards"] as const;
export type GalleryLayout = (typeof GALLERY_LAYOUTS)[number];

export function isGalleryLayout(value: unknown): value is GalleryLayout {
  return GALLERY_LAYOUTS.includes(value as GalleryLayout);
}

export const CANVAS_MODES = ["fixed", "infinite"] as const;
export type CanvasMode = (typeof CANVAS_MODES)[number];

export function isCanvasMode(value: unknown): value is CanvasMode {
  return CANVAS_MODES.includes(value as CanvasMode);
}

// GET /api/space/context-picks?context=: the guides and look this install
// keeps for a context's media, its row cards' mode, its galleries' layout,
// the mode a new canvas starts in, and the model and effort its threads run
// on, each null where none was kept.
//
// The guides and look are the client's own shapes, which it reads as none
// where it doesn't know them.
export interface ContextPicksResponse {
  guides: unknown;
  look: unknown;
  cardMode: CardMode | null;
  galleryLayout: GalleryLayout | null;
  canvasMode: CanvasMode | null;
  chatModel: string | null;
  chatEffort: EffortLevel | "" | null;
}

// POST /api/space/context-picks: keeps any of those for a context. A blank
// chat model or effort is the default's.
export interface ContextPicksRequestBody {
  context: string;
  guides?: unknown;
  look?: unknown;
  cardMode?: CardMode;
  galleryLayout?: GalleryLayout;
  canvasMode?: CanvasMode;
  chatModel?: string;
  chatEffort?: EffortLevel | "";
}

// POST /api/space/order
export interface SetOrderRequestBody {
  dir: string;
  order: string[];
}

// POST /api/space/sort: a folder's own order. Manual removes its `sort`;
// `order` is then its current entries in the order shown, written as its
// `_structure.json` if it has none, and an existing one is kept.
export interface SetSortRequestBody {
  dir: string;
  sort: SortChoice;
  order?: string[];
}

// POST /api/space/tags: one tag's change.
export type SpaceTagChangeRequestBody = TagChange;

// POST /api/space/bookmarks: one bookmark's change.
export type SpaceBookmarkChangeRequestBody = BookmarkChange;

// POST /api/space/presets: one listed folder's change, its folder rooted.
export type SpacePresetChangeRequestBody = PresetChange;

// POST /api/presets/curves always writes to Personal. Only an explicit
// replacement can change a preset with the same name.
export interface SaveCurvePresetRequestBody extends CurvePreset {
  replace?: boolean;
}

// /api/file (PUT), /api/prompt/save

export interface PutFileRequestBody {
  content: string;
  canvasImport?: string;
  // The images painted since the last save, by file name, each one sent
  // ahead to /api/canvas/pixels.
  canvasPixels?: string[];
  canvasRelease?: string;
  canvasVersion?: string;
  // The revision `content` was composed from. When the file on disk no
  // longer has it, the save is refused with a 409 and nothing is written.
  // Absent writes unconditionally.
  baseRevision?: string;
  // What wrote `content` when it wasn't the user's own typing, which
  // History labels the change by, and as a version's `sourceRef`, which one.
  source?: "assistant" | "restored" | "flow";
  sourceRef?: string;
  // The `HandedWrite` this save carries out. It is that change or nothing: a
  // save of one the host no longer waits for is refused with a 409.
  operation?: string;
}

// /api/flow/*: every body names the document the request is about.

export interface PickedImagePayload {
  mediaType: string;
  data: string;
}

export interface FlowRequestBody {
  kind: AccessKind;
  path: string;
}

/** The run, and the node in it, a generation or a read belongs to, which the
 * space's generation log files it under. Never changes what the call does. */
export interface GenerationTrace {
  run?: string;
  node?: string;
}

export interface FlowDependenciesRequestBody extends FlowRequestBody {
  nodeIds: string[];
  // Session picks name their source nodes only. No image bytes are sent.
  picked?: string[];
  // The run's clock, RFC 3339 local time with its offset, for a date in a
  // typed name that must not be taken. Without it, the host's own.
  now?: string;
}
export type FlowDependenciesResponse = FlowDependencyProblem[];

export interface FlowReadRequestBody extends FlowRequestBody {
  targetPath: string;
  run?: string;
}

export interface FlowWriteRequestBody extends FlowRequestBody {
  targetPath: string;
  content: string;
}

/** A run replaces an image or text by layer id. The canvas controls fitting.
 * The pin name identifies the layer if the host refuses the replacement. A
 * request brings the image as a run passes it, and the drawing takes its
 * bytes. */
export interface CanvasReplacement<Image = PickedImagePayload> {
  id: string;
  name: string;
  image?: Image;
  text?: string;
}

// POST /api/flow/image: the bytes of an image a run passes by reference, its
// steps drawn, for what takes no reference: a text model, an Applet, a
// caller outside the app. The host reads each file it names under the Flow's
// grants, and refuses one that changed since.
export interface FlowImageRequestBody extends FlowRequestBody {
  image: MediaGraph;
  run?: string;
}

export type FlowImageResponse = PickedImagePayload;

// POST /api/flow/save-image: an image a run passes, its steps drawn at full
// size, as a file at `targetPath`, a path in a folder the Flow may write in.
// `ifNameTaken` says what happens where a file has that name. `quality` runs
// from 1 to 100, only for a type that takes one.
export interface FlowSaveImageRequestBody extends FlowRequestBody, SaveImageSettings {
  targetPath: string;
  image: MediaGraph;
  run?: string;
}

// The image's rooted path, and whether it is a file that was there before and
// was left as it is.
export interface FlowSaveImageResponse {
  path: string;
  kept: boolean;
}

/** Only a solid's new content travels to the renderer. File access and
 * placement stay with the host that checked the canvas and its grants. */
export type FlowCanvasSolid = {
  id: string;
  name: string;
  key: string;
  flat: { width: number; height: number };
  look: Pick<
    LayerExtrusion,
    "view" | "groundShadow" | "depth" | "bevel" | "edge" | "shine" | "unlit" | "depthColor" | "bevelColor"
  > & {
    light: ObjectLight;
    color: string;
    rotation?: number;
  };
} & (
  | { outlines: NonNullable<CanvasTextOutlinesResponse>; size: number }
  | { image: PickedImagePayload; vector?: { width: number; height: number } }
);

/** The total encoded bytes of the 3D layers in either direction. */
export const MAX_FLOW_SOLID_DATA = 96 * 1024 * 1024;

export interface FlowSolidPicture {
  id: string;
  box: SnapshotBox;
  data: string;
}

export type FlowCanvasPictureResponse = FlowReadResult | { kind: "solids"; request: string; solids: FlowCanvasSolid[] };

// POST /api/flow/canvas-picture — a run's flattened image. A request for
// solids takes a second call with the same inputs and the temporary PNGs.
export interface FlowCanvasPictureRequestBody extends FlowRequestBody {
  targetPath: string;
  replacements: CanvasReplacement<MediaGraph>[];
  drawn?: { request: string; pictures: FlowSolidPicture[] };
  preview?: boolean;
  run?: string;
}

// A Class's rows, kept, sorted and cut by a Load Class node's query.
export interface FlowClassRowsRequestBody extends FlowRequestBody {
  targetPath: string;
  query: ClassQuery;
  run?: string;
}

export type FlowClassRowsResponse = ClassQueryResult;

// The documents under a folder that a Match Documents node's text names.
export interface FlowMatchDocumentsRequestBody extends FlowRequestBody {
  targetPath: string;
  text: string;
}

// Each by its path from the root, with the name as the text first spells it.
export interface FlowMatchDocumentsResponse {
  documents: NamedDocument[];
}

export interface FlowReferenceNotesRequestBody extends FlowRequestBody, ReferenceQuery {
  node: string;
  run?: string;
}

export type FlowReferenceNotesResponse = ReferenceSelection;

// One row onto a Table the document declares a write of, its cells by column
// id. A column `values` leaves out gets what a new row gets.
export interface FlowAddRowRequestBody extends FlowRequestBody {
  targetPath: string;
  values: Record<string, string>;
}

// The Table's path from the space root, for whatever shows it to read again.
export interface AddRowResponse {
  path: string;
}

// The one row of a Table to give `values` by column id, a column left out
// keeping what it holds: the row with `id` alone, refused with `onlyUnchanged`
// when it no longer holds every field of `match`; else the row holding them,
// the one at `place`, from 0, when that one does.
export interface FlowUpdateRowRequestBody extends FlowRequestBody {
  targetPath: string;
  match: Record<string, string>;
  place?: number;
  id?: string;
  onlyUnchanged?: boolean;
  values: Record<string, string>;
}

// The Table's path from the space root, as Add Row's reply gives it.
export type UpdateRowResponse = AddRowResponse;

// A Table written whole, at a path in a folder the document declares a write
// of: `shape`'s columns and layouts, and `rows`, each one's cells by column
// id. A Table already at the path keeps its title, metadata and links.
export interface FlowWriteTableRequestBody extends FlowRequestBody {
  targetPath: string;
  shape: TableShape;
  rows: Record<string, string>[];
}

export type WriteTableResponse = AddRowResponse;

// A text onto a note the document declares a write of: at its end, or where
// its body starts.
export interface FlowAddToNoteRequestBody extends FlowRequestBody {
  targetPath: string;
  text: string;
  affixMode: AffixMode;
}

// grant and revoke
export interface FlowGrantRequestBody extends FlowRequestBody {
  capabilityKey: string;
}

// A Flow's unattended grant, set or withdrawn. `until` is the last day it
// holds, `YYYY-MM-DD`; without one it holds until revoked.
export interface FlowUnattendedRequestBody extends FlowRequestBody {
  allowed: boolean;
  until?: string;
}

// The generation envelope. A blank `model` runs on config.json's default.
// `context` is the address a `context` pin's wire brought, whose files go
// with the call once its scope is granted.
export interface GenerateRequestBody extends GenerationTrace {
  instruction: string;
  values?: Record<string, string>;
  images?: Record<string, PickedImagePayload>;
  model?: string;
  // A run that checked permissions against the default must stop if it
  // changed before dispatch. Empty means the run saw no default.
  expectedDefault?: string;
  context?: string;
  // The effort a node picked, run at the model's nearest level.
  effort?: EffortLevel;
}

export interface GenerateOptionsRequestBody extends GenerateRequestBody {
  numOptions: number;
}

// Exactly `numObjects` records, or as many as the instruction asks for.
export interface GenerateObjectsRequestBody extends GenerateRequestBody {
  numObjects?: number;
}

export type FlowGenerateObjectsRequestBody = FlowRequestBody & GenerateObjectsRequestBody;

export type FlowGenerateRequestBody = FlowRequestBody & GenerateRequestBody;

// POST /api/flow/context-scopes: the scopes a generation's `context` at
// that address would send from, as each folder's address, the path's own
// first, for a run to ask for those not yet allowed before it generates.
export interface FlowContextScopesRequestBody extends FlowRequestBody {
  context: string;
}

export interface ContextScopesResponse {
  scopes: string[];
}

// A reference image as a Generate node sends it, with the pin it came in
// on, `image_<pin>`, which the prompt's mentions name. The host reads the
// files it was made from under the Flow's grants.
export interface ReferenceImagePayload {
  pin: number;
  image: MediaGraph;
}

// Audio and video reach Generate Video by address and digest. The host
// reads the bytes under the Flow's grants and rejects a changed file.
export interface VideoReferencePayload {
  pin: number;
  path: string;
  digest: string;
}

// A generation that may start an async job, sent with an id of the caller's
// own for the start. The job carries it from the moment it is recorded, so
// the caller can tell its job from others' before the start answers.
export interface JobStartRequestBody extends GenerationTrace {
  startId?: string;
}

// An image generation into `folder`, which must be the folder the document
// declares. `references` go in pin order, and the host spells the prompt's
// mentions of them for the model. `prefix` starts the result's file name.
//
// `seed` is part of the result's digest whether or not the model takes one;
// take N sends it plus N - 1, and a blank one sends none. `take` picks the
// take that ends the name: "new" is one past the highest these inputs have
// in the folder or a running job, "newest" that highest, or 1 with none.
export interface GenerateImageRequestBody extends JobStartRequestBody {
  folder: string;
  prompt: string;
  references: ReferenceImagePayload[];
  model?: string;
  aspectRatio?: string;
  // A size in the model's own name, as its list gives it; absent for the
  // model's own.
  resolution?: string;
  seed?: string;
  take: TakeAsked;
  prefix?: string;
  // The prefix as typed on the node, placeholders and all, when no wire
  // brought it: what a result already made is matched against.
  prefixTyped?: string;
}

export type FlowGenerateImageRequestBody = FlowRequestBody & GenerateImageRequestBody;

// What a call spent, in the provider's own unit ("credits").
export interface GenerationCost {
  amount: number;
  unit: string;
}

// The result, new or found already in the folder under the same inputs and
// take. `model` is the resolved ref; `cost` is absent on a reused result,
// which spent nothing, and when the provider names no price. `warnings` are
// about settings the request sent, for the node; `notes` are what the
// provider decided about the rest, for a record of the call.
export interface GenerateImageResponse {
  image: PickedImagePayload;
  path: string;
  model: string;
  take: number;
  reused: boolean;
  warnings: string[];
  notes?: string[];
  cost?: GenerationCost;
}

/** Which take a generation asks for (GenerateImageRequestBody). */
export type TakeAsked = "new" | "newest";

// A video generation into `folder`, the folder the document declares. The
// frames are the clip's first and last; `references` go as an image
// generation's do, and `videoReferences` beside them, never beside a frame. `resolution` is a size such as
// `720p`, `duration` whole seconds; `take` names the result as an
// image's does and never reach the model, and `prefix` starts its file name.
//
// `modelSettings` are the chosen model's own settings, by the names its
// catalog gives them (ModelSetting).
export interface GenerateVideoRequestBody extends JobStartRequestBody {
  folder: string;
  prompt: string;
  startFrame?: MediaGraph;
  endFrame?: MediaGraph;
  references?: ReferenceImagePayload[];
  videoReferences?: VideoReferencePayload[];
  audioReferences?: VideoReferencePayload[];
  model?: string;
  aspectRatio?: string;
  resolution?: string;
  duration?: string;
  take: TakeAsked;
  prefix?: string;
  prefixTyped?: string;
  modelSettings?: Record<string, ModelSettingValue>;
}

export type FlowGenerateVideoRequestBody = FlowRequestBody & GenerateVideoRequestBody;

// The clip, by its path only: it is too big to send back. `take` is as an
// image's. `resumed` is a job an earlier request started and stopped waiting
// on. `quote` is the price asked before the job, which the charge can differ
// from. `warnings` and `notes` split as an image's do.
export interface GenerateVideoResponse {
  path: string;
  model: string;
  take: number;
  reused: boolean;
  resumed: boolean;
  warnings: string[];
  notes?: string[];
  quote?: GenerationCost;
}

/** What a generation route answers when no result is there yet: the job
 * making it, which the run then waits on through /api/jobs, and the take it
 * makes. `resumed` is a job an earlier request started. */
export interface GenerationStarted {
  job: string;
  take: number;
  resumed: boolean;
}

export type GenerateVideoRouteResponse = GenerateVideoResponse | GenerationStarted;

// An image whose provider makes it as a job is answered as a clip is.
export type GenerateImageRouteResponse = GenerateImageResponse | GenerationStarted;

/** POST /api/flow/find-image and /api/flow/find-video, with the body of the
 * route that generates: the newest result made of those inputs, or null with
 * none, or where the Flow may not generate into the folder. They start no
 * generation, so a Save can ask. */
export type FlowFindImageResponse = GenerateImageResponse | null;
export type FlowFindVideoResponse = GenerateVideoResponse | null;

/** How a Flow run was started, as the generation log names it: from the
 * graph, App mode, a node's Generate, a toolkit button, `pragma run`, or an
 * agent through the agent API. */
export type RunStart = "graph" | "app" | "generate" | "toolkit" | "cli" | "agent";

/** POST /api/generations/runs: a window's run of a Flow, as it starts and as
 * it ends, for the space's generation log. `node` is the node a Generate ran
 * for, `document` the one a toolkit button ran on; `errors` are the nodes
 * that failed, by id. */
export interface RunLogRequestBody {
  path: string;
  run: string;
  event: "start" | "end";
  started?: RunStart;
  node?: string;
  document?: string;
  outcome?: "finished" | "failed" | "cancelled";
  errors?: { node: string; message: string }[];
}

// /api/jobs, /api/jobs/shown

/** What a job makes: each setting as the provider took it, or as it was
 * sent when the provider says nothing, and left out when neither names it.
 * `resolution` is a size such as `720p`, `duration` seconds. */
export interface JobSettings {
  aspectRatio?: string;
  resolution?: string;
  duration?: number;
}

/** One async job of the open document, for its Tools tab and the runs that
 * wait on it: still going, or ended and not yet shown. `file` is the saved
 * clip's path as a tab names it and `result` as the node hands it on;
 * `problem` is what keeps a live job from finishing, `delivered` an outcome
 * a waiting run had, `interrupted` a start the host closed in the middle of. */
export interface JobView {
  id: string;
  // The id its start was sent with, when the caller sent one.
  startId?: string;
  kind: "video" | "image";
  stage: "starting" | "running" | "saved" | "failed" | "cancelled";
  model: string;
  // The provider's name as Settings lists it.
  provider?: string;
  summary: string;
  settings?: JobSettings;
  folder: string;
  startedAt: number;
  endedAt?: number;
  quote?: GenerationCost;
  file?: string;
  result?: string;
  warnings?: string[];
  notes?: string[];
  error?: string;
  problem?: string;
  delivered?: boolean;
  interrupted?: boolean;
}

export interface JobsResponse {
  jobs: JobView[];
}

// The ended jobs a window has shown, and those whose outcome a run there
// took. The host forgets one a run had only once that run took it.
export interface JobsShownRequestBody {
  ids: string[];
  taken?: string[];
}

// A job the user cancelled: the host never saves its result.
export interface JobCancelRequestBody {
  id: string;
}

export type FlowGenerateOptionsRequestBody = FlowRequestBody & GenerateOptionsRequestBody;

// /api/providers (upsert), /api/providers/delete, /api/providers/discover

// An upsert: `id` names the row, every other field is merged over what's
// stored. A model list alone toggles that enabled list; `apiKey` alone
// rotates the key (verified against the endpoint before it is kept).
export interface SaveProviderRequestBody {
  id: string;
  kind?: ProviderKind;
  label?: string;
  baseURL?: string;
  textModels?: string[];
  imageModels?: string[];
  videoModels?: string[];
  apiKey?: string;
}

export interface ProviderIdRequestBody {
  id: string;
}

// /api/providers/sign-in: POST starts a sign-in and answers the page to
// approve it on; GET ?id= answers a ProviderSignInStatus. `planUsage` asks
// again for the permission to use the ChatGPT plan, after it was declined.
export interface ProviderSignInRequestBody {
  id: string;
  planUsage?: boolean;
}

export interface ProviderSignInStartResponse {
  authorizationUrl: string;
}

// /api/providers/sign-out. `revoked` is false when ChatGPT didn't confirm it
// ended the session: the user then disconnects Pragma in ChatGPT's settings.
export interface ProviderSignOutResponse {
  revoked: boolean;
}

// /api/publishers, /api/publishers/delete, /api/space/site, /api/space/publish

export interface SavePublisherRequestBody {
  id: string;
  kind?: PublisherKind;
  label?: string;
  baseURL?: string;
  apiKey?: string;
}

export interface PublisherIdRequestBody {
  id: string;
}

// /api/mcp-servers (upsert), /api/mcp-servers/delete, /api/mcp-servers/connect,
// /api/mcp-servers/sign-in

// An upsert: `id` names the row, every other field is merged over what's
// stored. `apiKey` alone rotates the bearer token, and revokes a sign-in.
export interface SaveMcpServerRequestBody {
  id: string;
  label?: string;
  url?: string;
  apiKey?: string;
  assistant?: boolean;
  flows?: boolean;
}

export interface McpServerIdRequestBody {
  id: string;
}

// A first attempt sends `name` (and `domain`); a retry after a failed local
// scaffold sends the `existingSite` the error body carried back instead.
// `publisherId` names which configured publisher the site is created on and
// bound to; omitted, the first configured one is used.
export interface CreateSiteRequestBody {
  parentPath: string;
  name?: string;
  domain?: string;
  publisherId?: string;
  existingSite?: ExistingSogmaSite;
}

// /api/space/publish: the document to send.
export interface PublishDocumentRequestBody {
  path: string;
}

/** /api/space/publish/order: `path` is a section's or the home page's
 * `index.md`. */
export interface PublishOrderRequestBody {
  path: string;
}

// Built-in chat carries the editor views in the query. ACP turns keep
// their space-relative hints in the same JSON request as the prompt.

/** The parameter naming the other editor group's tab: the focused tab's
 * own, prefixed, so `flowPath` becomes `besideFlowPath`. */
export function besideParam(name: string): string {
  return `beside${name[0].toUpperCase()}${name.slice(1)}`;
}

/** A snapshot at Send. Paths and selection coordinates identify what to
 * look up in the thread's working view. They confer no file access. */
export interface ChatEditorHint {
  focused?: string;
  beside?: string;
  selectedFile?: string;
  selection?: string;
  node?: string;
  // The tabs open behind those on screen, which the assistant is told by name.
  tabs?: string[];
}

/** Image bytes travel with the agent turn so a draft upload can never
 * create files in a thread belonging to another view or account. */
export interface AgentChatImage {
  name: string;
  data: string;
  regions?: PictureRegion[];
}

export interface ChatRequestBody {
  agent?: ThreadSummary["agent"];
  agentImages?: AgentChatImage[];
  // An ACP option value, scoped to this agent. Absent only for an agent
  // whose startup flags fix its model.
  agentModel?: string;
  editor?: ChatEditorHint;
  // What `editor` names in a turn of an agent's, for built-in chat: the tabs
  // open behind the ones the query names, by path.
  tabs?: string[];
  // The thread the turn belongs to, started by its first turn in `scope`, the
  // folder whose thread it is ("" for the space's own). The host keeps the
  // thread, so a turn sends only its own message.
  thread: string;
  // Named by the client, so the same message sent again is refused rather
  // than answered twice. The host names one sent without.
  turn?: string;
  // The window's own name, 32 hex digits, when it makes the assistant's
  // changes to the files it has open itself (`HandedWrite`). Without one the
  // host writes every file.
  page?: string;
  scope: string;
  message: string;
  // The chat panel's own model pick, a "<providerId>/<model>" ref. Blank runs
  // on config.json's default, and with none set is a `no_model` error.
  model?: string;
  // Retain a chat-specific default when reopening the thread. Ordinary
  // built-in picks stay with their scope.
  keepModel?: true;
  // One of the model's own effort levels; absent leaves the model at its own
  // default. A level the model doesn't take is refused, never dropped.
  effort?: EffortLevel;
  // Absent is "suggesting". An unknown mode is refused, never read as one
  // that grants more.
  mode?: ChatMode;
  // What the user added to the turn, each read for the model with it.
  attached?: ChatAttachment[];
}

/** Something the user adds to a turn: an entry of the space or a library,
 * by its rooted path, or a file the thread keeps, by its name there. A picture
 * carries the regions the user selected on it, if any; a PDF from the space,
 * `text`, the file the thread keeps its text in, read as it was added. */
export type ChatAttachment =
  | { path: string; folder?: true; regions?: PictureRegion[]; text?: string }
  | { file: string; regions?: PictureRegion[] };

/** POST /api/threads/files?id=&name=: the name the thread keeps the file under,
 * its own stepped around one taken. */
export interface ChatFileResponse {
  name: string;
}

// /api/git/commit

export interface GitCommitRequestBody {
  message: string;
}
