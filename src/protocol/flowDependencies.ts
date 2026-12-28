import { canvasDependencyProblem } from "./canvasDependency.ts";
import type { CanvasFile } from "./canvasFile.ts";
import { classDependencyProblem, tableDependencyProblem } from "./dataDependencies.ts";
import type { PreparedRun } from "./flowCompile.ts";
import { definitionOf, type FlowNodeTypeDefinition, type runRequirements } from "./flowNodes.ts";
import { resolveDeclaredPath } from "./relativeReference.ts";
import { dirnameOf, formatDeclaredPath, parseRootedPath, type RootedPath } from "./rootedPath.ts";
import {
  audioMediaTypeForPath,
  type ClassFile,
  type FlowCapabilityDeclaration,
  type FlowNodeInstance,
  isCanvasFile,
  isClassFile,
  isLutFile,
  isMarkdownFile,
  isPictureFile,
  isTableFile,
  notALut,
  notARasterImage,
  notAudio,
  notAVideo,
  notReadableFromLibrary,
  rasterImageMediaTypeForPath,
  type TableFile,
  videoMediaTypeForPath,
} from "./types.ts";

export interface FlowDependencyProblem {
  nodeId: string;
  message: string;
}

export interface FlowDependency {
  node: FlowNodeInstance;
  wired: ReadonlySet<string>;
  capability: FlowCapabilityDeclaration;
  // A folder picker grants the folder and inspects just its selected child.
  file?: {
    kind: "table" | "class" | "canvas" | "note" | "newNote" | "image" | "video" | "audio" | "lut" | "folder";
    target: RootedPath;
  };
  declared: string;
}

type FileDependency = NonNullable<FlowDependency["file"]>;

function fileFor(
  source: FlowNodeTypeDefinition["dependency"],
  node: FlowNodeInstance,
  capability: FlowCapabilityDeclaration,
  flowPath: string,
  declared: string,
): FileDependency | undefined {
  if (!source || !("path" in capability)) return undefined;
  const target = parseRootedPath(capability.path);
  const space = target.root === "space";
  const writable = capability.type === "writeDocument";
  switch (source) {
    case "folderNote":
    case "folderImage": {
      const path = node.config[source === "folderNote" ? "notePath" : "imagePath"];
      if (typeof path !== "string" || !path) throw new Error(`No image selected for node "${node.id}"`);
      const child = resolveDeclaredPath(dirnameOf(flowPath), path);
      if (!child.path || formatDeclaredPath({ root: child.root, path: dirnameOf(child.path) }) !== capability.path) {
        throw new Error(`"${path}" isn't in "${declared}"`);
      }
      if (source === "folderImage") {
        if (!rasterImageMediaTypeForPath(child.path)) throw new Error(notARasterImage(path));
        return { kind: "image", target: child };
      }
      if (child.root !== "space") throw new Error(notReadableFromLibrary(path));
      if (!isMarkdownFile(child.path)) throw new Error(`"${path}" is no longer a markdown note`);
      return { kind: "note", target: child };
    }
    case "references":
    case "class":
    case "folder":
      if (capability.type === "readClass") {
        if (!space || !isClassFile(target.path)) throw new Error(`"${declared}" isn't a Class of the space`);
        return { kind: "class", target };
      }
      if (capability.type === "readDocuments" && !space) throw new Error(`"${declared}" isn't a folder of the space`);
      return { kind: "folder", target };
    case "table":
      if ((!space && !writable) || !isTableFile(target.path)) throw new Error(`"${declared}" isn't a table`);
      return { kind: source, target };
    case "note":
    case "newNote":
      if (!space && !writable) throw new Error(notReadableFromLibrary(declared));
      if (!isMarkdownFile(target.path)) throw new Error(`"${declared}" is no longer a markdown note`);
      return { kind: source, target };
    case "canvas":
      if (!space || !isCanvasFile(target.path)) throw new Error(`"${declared}" isn't a canvas of the space`);
      return { kind: source, target };
    case "video":
      if (!videoMediaTypeForPath(target.path)) throw new Error(notAVideo(declared));
      return { kind: source, target };
    case "audio":
      if (!audioMediaTypeForPath(target.path)) throw new Error(notAudio(declared));
      return { kind: source, target };
    case "lut":
      if (!isLutFile(target.path)) throw new Error(notALut(declared));
      return { kind: source, target };
    case "picture":
    case "prompt":
      if (source === "picture" ? !isPictureFile(target) : !rasterImageMediaTypeForPath(target.path)) {
        throw new Error(notARasterImage(declared));
      }
      return { kind: isCanvasFile(target.path) ? "canvas" : "image", target };
  }
}

export interface FlowDependencies {
  checks: readonly FlowDependency[];
  problems: readonly FlowDependencyProblem[];
}

function missingChoice(definition: FlowNodeTypeDefinition, node: FlowNodeInstance, wired: ReadonlySet<string>) {
  const source = definition.dependency;
  if (!source) return;
  const pin = definition.pathInput;
  if (pin && wired.has(pin.portId)) return;
  if (source === "canvas" && !node.config.canvasPath) return "Drag a canvas from the tree onto this node";
  if (source === "folderImage" && (!node.config.folderPath || !node.config.imagePath))
    return `No image selected for node "${node.id}"`;
  if (!pin || node.config[pin.configKey]) return;
  if (node.config.optional !== "true") {
    if (source === "video") return "Drag a clip from the tree onto this node";
    if (source === "audio") return "Drag an audio file from the tree onto this node";
  }
  if (source === "folder") return `Choose a folder for ${definition.label}`;
  if (pin.access === "write") return `Choose a ${source === "table" ? "Table" : "note"} for ${definition.label}`;
}

/** A wire may require a grant of its own, but its eventual path is never
 * guessed. Reuse the declarations that produced the permission prompt. */
export function compileFlowDependencies(
  run: Pick<PreparedRun, "nodesById" | "incoming" | "registry" | "given">,
  flowPath: string,
  requirements: ReturnType<typeof runRequirements>,
): FlowDependencies {
  const { requests, leftOut, wired: outputs } = requirements;
  const checks: FlowDependency[] = [];
  const problems: FlowDependencyProblem[] = [];
  const inputs = new Map<string, Set<string>>();
  for (const node of run.nodesById.values()) {
    if (run.given.has(node.id) || leftOut.has(node.id)) continue;
    const definition = definitionOf(node.type, run.registry);
    if (!definition?.capabilityFor) continue;
    if (definition.dependency === "prompt" && !outputs.get(node.id)?.has("prompt")) continue;
    if (definition.dependency === "folderNote" && !node.config.notePath) continue;
    const wired = new Set(run.incoming.get(node.id)?.map((edge) => edge.targetPort));
    inputs.set(node.id, wired);
    const message = missingChoice(definition, node, wired);
    if (message) problems.push({ nodeId: node.id, message });
  }
  for (const problem of requirements.problems) if (inputs.has(problem.nodeId)) problems.push(problem);
  for (const { nodeId, declared, capability, indirect } of requests) {
    const node = run.nodesById.get(nodeId);
    const wired = inputs.get(nodeId);
    if (!node || !wired) continue;
    try {
      const source = definitionOf(node.type, run.registry)?.dependency;
      const file = indirect ? undefined : fileFor(source, node, capability, flowPath, declared);
      checks.push({ node, wired, capability, declared, file });
    } catch (error) {
      problems.push({ nodeId, message: error instanceof Error ? error.message : String(error) });
    }
  }
  return { checks, problems };
}

export type FlowDependencySnapshot =
  { kind: "canvas"; canvas: CanvasFile } | { kind: "table"; table: TableFile } | { kind: "class"; file: ClassFile };

/** A host supplies only a snapshot it is allowed to read, never rows from
 * a Class query or the rendered pixels of a Canvas. */
export function flowDependencyProblem(check: FlowDependency, snapshot: FlowDependencySnapshot): string | undefined {
  const { node, wired } = check;
  if (!check.file || snapshot.kind !== check.file.kind) return `Unexpected ${snapshot.kind} for "${check.declared}"`;
  switch (snapshot.kind) {
    case "canvas":
      return canvasDependencyProblem(node, wired, snapshot.canvas);
    case "table":
      return tableDependencyProblem(node, wired, snapshot.table);
    case "class":
      return classDependencyProblem(node, wired, snapshot.file);
  }
}
