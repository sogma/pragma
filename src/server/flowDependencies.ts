import path from "node:path";
import type { CanvasLayerRead } from "../protocol/api.ts";
import { headlessCanvasProblem } from "../protocol/canvasDependency.ts";
import { type ClockReading, readClock } from "../protocol/datePlaceholders.ts";
import { analyzeFlow, prepareRun } from "../protocol/flowCompile.ts";
import {
  type FlowDependency,
  type FlowDependencyProblem,
  type FlowDependencySnapshot,
  flowDependencyProblem,
} from "../protocol/flowDependencies.ts";
import { holdsGrant } from "../protocol/folderGrants.ts";
import { canvasReadsForRun, replacedCanvasLayers } from "../protocol/loadCanvasNode.ts";
import { isPrivateMetadata } from "../protocol/metadata.ts";
import { formatRootedPath } from "../protocol/rootedPath.ts";
import { nameTaken, typedNewFile } from "../protocol/savedMedia.ts";
import { parseTableFile } from "../protocol/tableLibrary.ts";
import { type FlowGraph, flowCapabilityKey, noFileAt } from "../protocol/types.ts";
import { canvasLayerReads, findCanvasInText } from "./canvasPicture.ts";
import { contentFiles } from "./contentFiles.ts";
import {
  declaresCapability,
  type FlowDocument,
  FlowRequestError,
  readGrantedClass,
  requireLayer,
} from "./flowAccess.ts";
import { grantedCapabilities } from "./grants.ts";
import { inspectHeldWrite, PathAccessError, resolveHeldPath } from "./rootedFiles.ts";
import { findNameCollision, readSpaceFile } from "./spaceFiles.ts";

function denied({ capability, declared }: FlowDependency): string {
  switch (capability.type) {
    case "generateText":
      return "Permission denied to run an AI generation";
    case "useClaudeCode":
      return "Permission denied to use Claude Code";
    case "useCodex":
      return "Permission denied to use Codex";
    case "useAntigravity":
      return "Permission denied to use Antigravity";
    case "generateImage":
      return `Permission denied to generate images into "${declared}"`;
    case "generateVideo":
      return `Permission denied to generate videos into "${declared}"`;
    case "readCurrentDocument":
      return "Permission denied to read the open document";
    case "writeDocument":
    case "writeColumn":
      return `Permission denied to write "${declared}"`;
    default:
      return `Permission denied to read "${declared}"`;
  }
}

type Snapshot = FlowDependencySnapshot & { layers?: CanvasLayerRead[] };

async function inspect(
  spaceRoot: string,
  file: NonNullable<FlowDependency["file"]>,
  write: boolean,
): Promise<Snapshot | undefined> {
  const shown = formatRootedPath(file.target);
  if (file.kind === "class") {
    const granted = await readGrantedClass(spaceRoot, shown);
    if (!granted.file) throw new FlowRequestError(400, `"${shown}" isn't a readable Class`);
    return { kind: "class", file: granted.file };
  }
  const { filePath, rooted, rootDir } = write
    ? inspectHeldWrite(spaceRoot, shown)
    : resolveHeldPath(spaceRoot, shown, "read");
  switch (file.kind) {
    case "folder":
    case "newNote": {
      const folder = file.kind === "newNote" ? path.dirname(filePath) : filePath;
      if (!(await contentFiles.stat(folder).catch(() => undefined))?.isDirectory()) {
        throw new FlowRequestError(
          400,
          file.kind === "newNote" ? `No folder for "${shown}"` : `"${shown}" isn't a folder`,
        );
      }
      if (file.kind === "newNote" && (await contentFiles.stat(filePath).catch(() => undefined))?.isDirectory()) {
        throw new FlowRequestError(400, `"${shown}" is a folder`);
      }
      break;
    }
    case "image":
    case "video":
    case "audio":
    case "lut":
      if (!(await contentFiles.stat(filePath)).isFile()) throw new FlowRequestError(404, noFileAt(shown));
      break;
    case "note":
      if (write) {
        if (!(await contentFiles.stat(filePath)).isFile()) throw new FlowRequestError(404, noFileAt(shown));
      } else await readSpaceFile(rootDir, rooted.path);
      break;
    case "table": {
      const table = parseTableFile(await readSpaceFile(rootDir, rooted.path));
      if (isPrivateMetadata(table?.metadata)) throw new FlowRequestError(404, noFileAt(shown));
      if (!table) throw new FlowRequestError(400, `"${shown}" isn't a readable Table`);
      return { kind: "table", table };
    }
    case "canvas": {
      const text = await readSpaceFile(rootDir, rooted.path);
      const canvas = await findCanvasInText(spaceRoot, shown, text);
      if (isPrivateMetadata(canvas?.canvas.metadata)) throw new FlowRequestError(404, noFileAt(shown));
      if (!canvas) throw new FlowRequestError(400, `"${shown}" isn't a readable canvas`);
      return { kind: "canvas", canvas: canvas.canvas, layers: canvasLayerReads(spaceRoot, canvas, shown) };
    }
  }
}

/** Each grant is checked before opening its file. Snapshots live for one
 * check only. Executors still authorize and reopen files at the point of use.
 * `clock` is the run's own, for a date in the name of a file to be made. */
export async function checkFlowDependencies(
  spaceRoot: string,
  doc: FlowDocument,
  checks: readonly FlowDependency[],
  clock: ClockReading,
  signal?: AbortSignal,
  { graph = doc.graph, picked, headless }: { graph?: FlowGraph; picked?: ReadonlySet<string>; headless?: boolean } = {},
): Promise<FlowDependencyProblem[]> {
  const granted = new Set(await grantedCapabilities(spaceRoot, doc.subject));
  const hasGrant = (key: string) => holdsGrant(granted, key);
  const problems: FlowDependencyProblem[] = [];
  const snapshots = new Map<string, Promise<Snapshot | undefined>>();
  for (const check of checks) {
    signal?.throwIfAborted();
    const { node, wired, capability, file } = check;
    const nodeId = node.id;
    const key = flowCapabilityKey(capability);
    if (!declaresCapability(doc, key) || !hasGrant(key)) {
      problems.push({ nodeId, message: denied(check) });
      continue;
    }
    if (!file) continue;
    const shown = formatRootedPath(file.target);
    try {
      const write =
        capability.type === "writeDocument" ||
        capability.type === "generateImage" ||
        capability.type === "generateVideo";
      const id = `${write}:${file.kind}:${shown}`;
      const pending = snapshots.get(id) ?? inspect(spaceRoot, file, write);
      snapshots.set(id, pending);
      const snapshot = await pending;
      if (!snapshot) {
        const name = file.kind === "folder" ? typedNewFile(node, wired, clock) : undefined;
        const taken = name && findNameCollision(inspectHeldWrite(spaceRoot, shown).filePath, name);
        if (taken) problems.push({ nodeId, message: nameTaken(taken) });
        continue;
      }
      const message = flowDependencyProblem(check, snapshot);
      if (message) {
        problems.push({ nodeId, message });
        continue;
      }
      if (snapshot.layers) {
        const replaced = replacedCanvasLayers(graph, nodeId, picked);
        if (headless && snapshot.kind === "canvas" && replaced.size) {
          const message = headlessCanvasProblem(snapshot.canvas, replaced, graph, nodeId);
          if (message) {
            problems.push({ nodeId, message });
            continue;
          }
        }
        for (const layer of canvasReadsForRun(snapshot.layers, replaced)) {
          await requireLayer(doc, layer, shown, hasGrant);
        }
      }
    } catch (error) {
      const message =
        error instanceof FlowRequestError || error instanceof PathAccessError ? error.message : noFileAt(shown);
      problems.push({ nodeId, message });
    }
  }
  return problems;
}

/** A browser names nodes only. The saved graph determines every file,
 * grant, column and layer this can inspect for them. */
export async function checkSavedDependencies(
  spaceRoot: string,
  doc: FlowDocument,
  nodeIds: string[],
  signal: AbortSignal,
  { picked, clock = readClock(new Date()) }: { picked?: string[]; clock?: ClockReading } = {},
) {
  const selected = new Set(nodeIds);
  const run = prepareRun(analyzeFlow(doc.graph), { flowPath: doc.path, target: { kind: "all" } });
  const { checks, problems } = run.dependencies;
  const wanted = checks.filter(({ node }) => selected.has(node.id));
  const errors = problems.filter(({ nodeId }) => selected.has(nodeId));
  const known = new Set([...wanted.map(({ node }) => node.id), ...errors.map(({ nodeId }) => nodeId)]);
  for (const nodeId of selected) {
    if (!known.has(nodeId))
      errors.push({ nodeId, message: "The Flow's dependencies changed. Reopen it and run again." });
  }
  if (errors.length) return errors;
  return checkFlowDependencies(spaceRoot, doc, wanted, clock, signal, { picked: new Set(picked) });
}
