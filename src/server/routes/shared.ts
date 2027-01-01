// What every route family shares: the context a mount is built for, and
// the error shapes.
import type { Context } from "hono";
import type { AgentModelList, FlowAgent } from "../../protocol/agentSetup.ts";
import { isUserSkillAddress } from "../../protocol/agentsAddress.ts";
import type { ChatResponse, ErrorBody, ThreadSummary } from "../../protocol/api.ts";
import { isLibraryPath, isLibraryRoot, parseRootedPath } from "../../protocol/rootedPath.ts";
import { setupNeedOf } from "../../protocol/setupNeed.ts";
import { usageOf } from "../../protocol/tokenUsage.ts";
import type { AgentEndpoint } from "../apiServer.ts";
import type { ContextSourceRegistry } from "../assistantContext.ts";
import type { CanvasCopyStores, CanvasPictureStore } from "../canvasPictureStore.ts";
import type { ChangeFeeds } from "../changeFeeds.ts";
import { contentFiles } from "../contentFiles.ts";
import type { CurvePresetStore } from "../curvePresetStore.ts";
import { EntryListFileError } from "../entryListFile.ts";
import type { AgentFlowCompletion } from "../flowAccess.ts";
import { readLibraries } from "../libraries.ts";
import { PathAccessError } from "../rootedFiles.ts";
import { SkillRequestError } from "../skills.ts";
import type { ThumbnailStore } from "../thumbnailStore.ts";
import { userSkillsFolder } from "../userSkills.ts";
import type { WaveformStore } from "../waveformStore.ts";
import type { AcpTurnInput } from "../workArea/acpTurn.ts";
import type { EditorSandbox } from "../workArea/editorSandbox.ts";
import { DiskError, WorkAreaError } from "../workArea/spaceFS.ts";

// Lets a route hand "switch which space this process serves" to whoever owns
// the running server; routes hold only the spaceRoot they were built for,
// never the listener. Undefined where no host stands behind the routes, as
// in a test that builds them alone, so /api/space/switch 501s there.
export interface SpaceSwitcher {
  switchTo(newSpaceRoot: string): void;
}

export class AgentModelUnavailableError extends Error {}

export interface AcpHost {
  completeText?: AgentFlowCompletion;
  available(root: string, host: EditorSandbox): boolean;
  /** Whether the user connected it before and has to again. */
  expired?(): boolean;
  modelList?(): AgentModelList | undefined;
  run(root: string, host: EditorSandbox, input: AcpTurnInput, signal: AbortSignal): Promise<ChatResponse>;
}

export interface ClaudeCodeHost extends AcpHost {
  subscription?: true;
}

export interface AgentHosts {
  configuredModels?(agent: FlowAgent): AgentModelList | undefined;
  claudeCode?: ClaudeCodeHost;
  codex?: AcpHost;
  antigravity?: AcpHost;
}

export interface RouteContext extends AgentHosts {
  spaceRoot: string;
  agentSetup?: boolean;
  editorSandbox?: EditorSandbox;
  spaceSwitcher?: SpaceSwitcher;
  /** The agent endpoint, when this host runs one. A route may read its port and
   * ask it to re-read config; it can never open a listener itself, and a host
   * that should not offer live control simply passes nothing — the same shape
   * as SpaceSwitcher above. */
  agentEndpoint?: AgentEndpoint;
  // Whether this host is the user's own machine: the desktop app,
  // `pragma start` and `pragma dev`, not the remote-access target, which
  // serves other devices under a service account. An OAuth sign-in needs it,
  // since its redirect to 127.0.0.1 reaches only a browser on this machine.
  ownMachine: boolean;
  thumbnails: ThumbnailStore;
  waveforms: WaveformStore;
  canvasPictures: CanvasPictureStore;
  canvasCopies: CanvasCopyStores;
  curvePresets: CurvePresetStore;
  /** Whether the space's or a library's folders changed: the host's to
   * supply, since what can follow a tree depends on where it is stored. */
  changes: ChangeFeeds;
  /** What modules add to the assistant's orientation. */
  contextSources: ContextSourceRegistry;
}

// RouteContext's host-supplied fields: what this host is allowed or able to
// offer, never per-request state. A host that names no store gets one on
// this machine's disk, one that names no change feeds follows this machine's
// folders, and one that names no context sources gets those of the modules
// Pragma ships.
export interface RouteOptions extends AgentHosts {
  agentSetup?: boolean;
  editorSandbox?: boolean;
  agentEndpoint?: AgentEndpoint;
  ownMachine: boolean;
  thumbnails?: ThumbnailStore;
  waveforms?: WaveformStore;
  canvasPictures?: CanvasPictureStore;
  canvasCopies?: CanvasCopyStores;
  curvePresets?: CurvePresetStore;
  changes?: ChangeFeeds;
  contextSources?: ContextSourceRegistry;
}

export function checkAgentRequest(c: Context, action: string) {
  const url = new URL(c.req.url);
  const origin = c.req.header("origin");
  const site = c.req.header("sec-fetch-site");
  if ((origin !== undefined && origin !== url.origin) || site === "cross-site" || site === "same-site")
    return c.text("Cross-origin request blocked", 403);
  if (c.req.header("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json")
    return c.text(`${action} requires JSON.`, 415);
  if (url.search) return c.text("Unexpected query parameters.", 400);
}

export function acpHost(routes: RouteContext, agent: NonNullable<ThreadSummary["agent"]>) {
  if (agent === "codex" || agent === "antigravity") return routes[agent];
  const { claudeCode } = routes;
  const claudeAgent = claudeCode?.subscription ? "claude-subscription" : "claude-code";
  return agent === claudeAgent ? claudeCode : undefined;
}

export function agentModels(host: AcpHost): AgentModelList | undefined {
  return host.modelList ? host.modelList() : { models: [], fixed: true };
}

// The generate routes' error shape.
export function sendDispatchError(c: Context, error: unknown): Response {
  return c.json<ErrorBody>(
    {
      message: error instanceof Error ? error.message : "Internal error",
      need: setupNeedOf(error),
      usage: usageOf(error),
    },
    500,
  );
}

// A refusal a setting fixes goes as JSON, or its need would never reach the
// client.
export function sendTextError(c: Context, error: unknown): Response {
  const message = error instanceof Error ? error.message : "Internal error";
  const need = setupNeedOf(error);
  const usage = usageOf(error);
  return need || usage ? c.json<ErrorBody>({ message, need, usage }, 500) : c.text(message, 500);
}

/** That the folder holding everything at `address`, its library's say, is
 * away, as on an unplugged drive: nothing is known of a file in it then, so
 * no route may answer that one has gone. A client empties the tabs of a file
 * it hears has gone. Undefined while the folder is there. */
export function unreachableFolder(spaceRoot: string, address = ""): string | undefined {
  const away = (dir: string | undefined, whose: string) =>
    dir === undefined || contentFiles.exists(dir) ? undefined : `${whose} folder can't be reached right now.`;
  if (isUserSkillAddress(address)) return away(userSkillsFolder(), "The user skills");
  const root = isLibraryPath(address) ? parseRootedPath(address).root : "space";
  const library = isLibraryRoot(root) && readLibraries(spaceRoot).find(({ id }) => id === root.library);
  // The space lists its libraries, so with the space away none is found.
  return library ? away(library.path, "This library's") : away(spaceRoot, "This space's");
}

/** What a route answers for whatever it throws: a refused path with the
 * status that says which thing to fix, a file that isn't there as 404 (a
 * pane reads it to say a file has gone, not failed), a list file that
 * doesn't parse as 409, anything else as sendTextError does. A route
 * catches only what has a status of its own.
 *
 * With the folder it was asked about away, a miss or a failure is put down to
 * that. */
export function answerError(error: unknown, c: Context, spaceRoot: string): Response {
  const answer = answerThrown(error, c);
  if (answer.status !== 404 && answer.status < 500) return answer;
  const away = unreachableFolder(spaceRoot, c.req.query("path") ?? c.req.query("address"));
  return away === undefined ? answer : c.text(away, 503);
}

function answerThrown(error: unknown, c: Context): Response {
  if (error instanceof WorkAreaError) {
    if (error instanceof DiskError) return c.text(error.message, 500);
    if (error.code === "storage") return c.text("Could not read the sandbox", 500);
    if (error.code === "unavailable") return c.text("Not found", 404);
    return c.text(error.message, error.code === "invalid" ? 400 : error.code === "denied" ? 403 : 409);
  }
  if (error instanceof PathAccessError) return c.text(error.message, error.status);
  if (error instanceof EntryListFileError) return c.text(error.message, 409);
  if (error instanceof SkillRequestError) return c.text(error.message, error.status);
  if ((error as NodeJS.ErrnoException).code === "ENOENT") return c.text("Not found", 404);
  return sendTextError(c, error);
}

// A request body as it arrives, for a handler that validates before it
// trusts: the contract's field names, each `unknown` until narrowed.
export type Incoming<T> = { [K in keyof T]?: unknown };

// A body as a handler hands it on, naming every field of the contract: one
// added to the contract fails to compile until the handler reads it, rather
// than being dropped from every request without a sound.
export type EveryField<T> = { [K in keyof Required<T>]: T[K] };
