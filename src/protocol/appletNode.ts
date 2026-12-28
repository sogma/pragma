// An Applet as a Flow node: what its config holds, whether a run calls it,
// and how what it reports or returns becomes the values a run hands on.
import {
  type AppletPorts,
  type FlowGraph,
  type FlowNodeInstance,
  type FlowPort,
  type FlowPortType,
  isBase64,
  isInlineImageMediaType,
} from "./types.ts";
import type { WholeValue } from "./wholeValue.ts";

export const APPLET_NODE_TYPE = "applet";

// What one node may keep of what its frame reports, as JSON characters. A
// frame grab is the large case: a 768×432 JPEG is about 100 KB.
const MAX_SAVED_LENGTH = 2_000_000;

/** A value an Applet reports or returns. Its image is bytes, in the node's
 * config too. */
export type AppletValue = Exclude<WholeValue, { type: "video" | "audio" | "prompt" }>;

export const isAppletPortType = (type: FlowPortType): type is AppletValue["type"] =>
  type !== "video" && type !== "audio" && type !== "prompt";

/** An Applet node's config, all of it written by the host. `appletHash` and
 * `ports` are what the editor last read from the file, kept so a run and the
 * graph type edges without reading it; `state` is what the Applet last
 * handed back to be restored, and `outputs` the values it last reported. */
export interface AppletNodeConfig {
  appletPath?: string;
  appletHash?: string;
  ports?: AppletPorts;
  state?: unknown;
  outputs?: Record<string, AppletValue>;
}

/** One call of the function an Applet with inputs and outputs names, for a
 * node of a run: the file and the hash the node recorded of it, the values
 * its wires bring, and the state it last handed back. */
export interface AppletCall {
  nodeId: string;
  appletPath: string;
  appletHash?: string;
  inputs: Record<string, WholeValue>;
  state: unknown;
}

/** Whether a run works a node's outputs out by calling its Applet, rather
 * than reading what the Applet last reported: only one with inputs has
 * anything to work them out from. */
export function appletComputes(ports: AppletPorts | undefined): boolean {
  return ports !== undefined && ports.inputs.length > 0 && ports.outputs.length > 0;
}

/** The node without what its Applet's frame wrote into its config, `state`
 * and `outputs`: those are the Applet's own, which no Undo step and no
 * change from outside the graph takes back or sets. */
export function withoutFrame(node: FlowNodeInstance): FlowNodeInstance {
  if (node.type !== APPLET_NODE_TYPE) return node;
  const { state, outputs, ...config } = node.config;
  return { ...node, config };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Named by id, whatever `label` the saved copy carries: the graph draws a
// node from this copy before it re-reads the Applet. A description that
// isn't text is dropped, since the card shows it as one.
function readSavedPorts(value: unknown): AppletPorts | undefined {
  if (!isRecord(value)) return undefined;
  const list = (ports: unknown): FlowPort[] =>
    Array.isArray(ports)
      ? ports
          .filter(
            (port): port is FlowPort => isRecord(port) && typeof port.id === "string" && typeof port.type === "string",
          )
          .map(({ description, ...port }) => ({
            ...port,
            label: port.id,
            ...(typeof description === "string" && description.trim() ? { description } : {}),
          }))
      : [];
  return { inputs: list(value.inputs), outputs: list(value.outputs) };
}

export function appletNodeConfig(config: Record<string, unknown>): AppletNodeConfig {
  const text = (key: string) => (typeof config[key] === "string" ? (config[key] as string) : undefined);
  return {
    appletPath: text("appletPath"),
    appletHash: text("appletHash"),
    ports: readSavedPorts(config.ports),
    state: config.state,
    outputs: isRecord(config.outputs) ? (config.outputs as Record<string, AppletValue>) : undefined,
  };
}

const DATA_URL = /^data:([^;,]+);base64,([A-Za-z0-9+/]*={0,2})$/;

function portValue(port: FlowPort, raw: unknown): AppletValue | string {
  switch (port.type) {
    case "text":
      return typeof raw === "string" ? { type: "text", value: raw } : `"${port.id}" takes text`;
    case "number":
      return typeof raw === "number" && Number.isFinite(raw)
        ? { type: "number", value: raw }
        : `"${port.id}" takes a number`;
    case "boolean":
      return typeof raw === "boolean" ? { type: "boolean", value: raw } : `"${port.id}" takes true or false`;
    case "object":
      return raw === undefined ? `"${port.id}" takes a value` : { type: "object", value: raw };
    case "video":
      return `"${port.id}" can't carry a clip: an Applet port is never a video`;
    case "audio":
      return `"${port.id}" can't carry a sound: an Applet port is never audio`;
    case "prompt":
      return `"${port.id}" can't carry a prompt: an Applet port is never a prompt`;
    case "image": {
      // A data URL, which is what a canvas gives, or the port value itself.
      const match = typeof raw === "string" ? DATA_URL.exec(raw) : undefined;
      const image = match
        ? { mediaType: match[1], data: match[2] }
        : isRecord(raw) && typeof raw.mediaType === "string" && typeof raw.data === "string" && isBase64(raw.data)
          ? { mediaType: raw.mediaType, data: raw.data }
          : undefined;
      if (!image) return `"${port.id}" takes an image as a base64 data URL`;
      if (!isInlineImageMediaType(image.mediaType)) {
        return `"${port.id}" takes JPEG, PNG, GIF or WebP, not ${image.mediaType}`;
      }
      return { type: "image", ...image };
    }
  }
}

type AppletOutputs = { outputs: Record<string, AppletValue> } | { error: string };

function portValues(ports: AppletPorts, raw: unknown): AppletOutputs {
  if (!isRecord(raw)) return { error: "Outputs must be an object keyed by output port" };
  const outputs: Record<string, AppletValue> = {};
  for (const [id, value] of Object.entries(raw)) {
    const port = ports.outputs.find((candidate) => candidate.id === id);
    if (!port) {
      const known = ports.outputs.map((candidate) => candidate.id);
      return { error: `No output port "${id}"${known.length > 0 ? ` (it has ${known.join(", ")})` : ""}` };
    }
    const converted = portValue(port, value);
    if (typeof converted === "string") return { error: converted };
    outputs[id] = converted;
  }
  return { outputs };
}

/** The outputs a frame reported, checked against the node's declared output
 * ports: a port it doesn't declare, or a value of the wrong type, refuses the
 * whole report rather than saving part of it. */
export function appletOutputsFrom(ports: AppletPorts, raw: unknown): AppletOutputs {
  const result = portValues(ports, raw);
  if ("error" in result || JSON.stringify(result.outputs).length <= MAX_SAVED_LENGTH) return result;
  return { error: "Outputs are too large to save" };
}

/** The outputs an Applet's function returned, checked as a report is. Put
 * through JSON first, so what a run hands on is what a file could hold,
 * though none of it is saved. */
export function appletResultFrom(ports: AppletPorts, raw: unknown): AppletOutputs {
  let json: string | undefined;
  try {
    json = JSON.stringify(raw);
  } catch {
    return { error: "Outputs must be plain data" };
  }
  return portValues(ports, json === undefined ? undefined : JSON.parse(json));
}

/** The state a frame handed back, kept only if it survives a round trip
 * through JSON at a size the Flow file can carry. */
export function appletStateFrom(raw: unknown): { state: unknown } | { error: string } {
  let json: string | undefined;
  try {
    json = JSON.stringify(raw);
  } catch {
    return { error: "State must be plain data" };
  }
  if (json === undefined) return { error: "State must be plain data" };
  if (json.length > MAX_SAVED_LENGTH) return { error: "State is too large to save" };
  return { state: JSON.parse(json) };
}

/** Whether an Applet node in both graphs now records a different hash for its
 * file: its code changed, so what it reports can no longer be vouched for by
 * the approval the Flow's grants record. A node first added is the user's
 * own drag, and doesn't count. */
export function appletCodeChanged(before: FlowGraph, after: FlowGraph): boolean {
  const hashes = new Map(
    before.nodes
      .filter((node) => node.type === APPLET_NODE_TYPE)
      .map((node) => [node.id, appletNodeConfig(node.config).appletHash]),
  );
  return after.nodes.some((node) => {
    if (node.type !== APPLET_NODE_TYPE || !hashes.has(node.id)) return false;
    const was = hashes.get(node.id);
    return was !== undefined && was !== appletNodeConfig(node.config).appletHash;
  });
}
