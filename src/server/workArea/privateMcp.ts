import { randomBytes, timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import { illegalEntryNameReason } from "../../protocol/entryName.ts";
import { parseRootedPath } from "../../protocol/rootedPath.ts";
import { CANVAS_GUIDE } from "../canvasChange.ts";
import { RECORDED_GUIDE } from "../checkProposal.ts";
import { CHANGES_DESCRIPTION } from "../findReplace.ts";
import {
  loadProtocolSpec,
  noSuchSection,
  type ProtocolSpec,
  specSectionInput,
  specToolDescription,
} from "../protocolSpec.ts";
import { readRequestBody } from "../requestBody.ts";
import { LOOK_AT_GALLERY_DESCRIPTION, lookAtImageDescription } from "../shownPictures.ts";
import { pragmaVersion } from "../version.ts";
import {
  type AgentCommand,
  type AgentRequest,
  agentInputs,
  type CommandResult,
  changeOutcome,
  NEW_ENTRY_GUIDE,
  REFUSED_NEXT,
  RULES_NOT_IN_FORCE,
  workingPassages,
} from "./agentHost.ts";

type Turn = Pick<AgentRequest, "invoke" | "signal"> &
  Partial<Pick<AgentRequest, "shown" | "looks" | "direct">> & { scope?: string; prompting?(): boolean };
const loopback = "127.0.0.1";
export const PRIVATE_MCP_PORT = 45679;
const route = "/mcp";
const text = (value: string) => ({ content: [{ type: "text" as const, text: value }] });
const refuse = (value: string) => ({ ...text(value), isError: true });
const failed = () => refuse("The editor could not complete the request. Check the thread before retrying.");

function relative(name: string): boolean {
  try {
    const { root, path } = parseRootedPath(name);
    return root === "space" && (name === path || name === `${path}/`) && !path.split("/").some(illegalEntryNameReason);
  } catch {
    return false;
  }
}

// A receipt carries the host's operation and call IDs. The model only needs
// the logical paths and whether the change is waiting for review.
function answer(result: CommandResult, shown: readonly string[]) {
  switch (result.kind) {
    case "list":
      return result.paths.every(relative)
        ? text(JSON.stringify({ paths: result.paths, truncated: result.more }))
        : failed();
    case "read":
      return relative(result.path) || shown.includes(result.path)
        ? text(
            JSON.stringify({
              path: result.path,
              content: result.content,
              ...(result.waiting && { note: RULES_NOT_IN_FORCE }),
            }),
          )
        : failed();
    case "pictures":
      return {
        content: result.items.flatMap(({ text, image }) => [
          { type: "text" as const, text },
          ...(image
            ? [
                {
                  type: "image" as const,
                  mimeType: image.mediaType,
                  data: Buffer.from(image.data).toString("base64"),
                },
              ]
            : []),
        ]),
      };
    case "passages": {
      const { folders, matches, references } = result.data;
      const visible = [...matches, ...references].every(
        (hit) => relative(hit.path) && (hit.linksTo === undefined || relative(hit.linksTo)),
      );
      return visible && folders.every(relative) ? text(JSON.stringify(result.data)) : failed();
    }
    case "staged":
      return result.receipt.paths.every(relative) ? text(changeOutcome(result)) : failed();
    case "written":
      return relative(result.path) ? text(changeOutcome(result)) : failed();
    case "blocked":
      return [result.path, ...(result.needs ?? [])].every(relative) ? refuse(changeOutcome(result)) : failed();
    case "refused": {
      if (result.problems?.length) return refuse(result.problems.join("\n"));
      const next = REFUSED_NEXT[result.code];
      if (next) return refuse(next);
      if (result.code === "unavailable") return refuse("The requested entry is unavailable.");
      if (result.code === "storage") return failed();
      return refuse("The editor does not allow this action.");
    }
  }
}

const specInput = z.strictObject({ section: specSectionInput });

// Use the same offers for MCP registration and both adapters' permissions.
export function privateToolInputs(
  writable: boolean,
  hasSpec: boolean,
  looks: AgentRequest["looks"] = { image: false, gallery: false },
) {
  const { list_space_files, read_space_file, search_space_passages, look_at_image, look_at_gallery } = agentInputs;
  const { propose_create_document, propose_edits, propose_edit_file } = agentInputs;
  return {
    list_space_files,
    read_space_file,
    search_space_passages,
    ...(looks.image && { look_at_image }),
    ...(looks.gallery && { look_at_gallery }),
    ...(hasSpec && { read_pragma_spec: specInput }),
    ...(writable && { propose_create_document, propose_edits, propose_edit_file }),
  };
}

function tools(
  turn: Turn,
  inputs: ReturnType<typeof privateToolInputs>,
  spec: ProtocolSpec | undefined,
  closed: () => boolean,
) {
  const mcp = new McpServer({ name: "pragma", version: pragmaVersion });
  const active = (signal: AbortSignal) =>
    !closed() && !turn.signal.aborted && !signal.aborted && turn.prompting?.() !== false;
  const shown = turn.shown ?? [];
  // A library's file is named only while it is on screen, to read or look at.
  function named(command: AgentCommand) {
    switch (command.name) {
      case "look_at_gallery":
        return true;
      case "search_space_passages":
        return relative(command.arguments.folder ?? "");
      case "read_space_file":
      case "look_at_image":
        return relative(command.arguments.path) || shown.includes(command.arguments.path);
      default:
        return relative(command.arguments.path);
    }
  }
  async function run(command: AgentCommand, signal: AbortSignal) {
    if (!active(signal) || !named(command)) return refuse("This request is unavailable.");
    try {
      const result = await turn.invoke(command);
      return active(signal) ? answer(result, shown) : failed();
    } catch {
      return failed();
    }
  }
  mcp.registerTool(
    "list_space_files",
    {
      description:
        turn.scope && relative(turn.scope)
          ? `List documents and folders by space-relative path. The thread starts in ${JSON.stringify(turn.scope)}.`
          : 'List documents and folders in a working folder. Pass "" for the root.',
      inputSchema: inputs.list_space_files,
    },
    (args, { signal }) => run({ name: "list_space_files", arguments: args }, signal),
  );
  mcp.registerTool(
    "read_space_file",
    {
      description:
        "Read an entire working document by its exact space-relative path, or a file the user has on screen by the path it's named by.",
      inputSchema: inputs.read_space_file,
    },
    (args, { signal }) => run({ name: "read_space_file", arguments: args }, signal),
  );
  mcp.registerTool("search_space_passages", workingPassages, (args, { signal }) =>
    run({ name: "search_space_passages", arguments: args }, signal),
  );
  if (inputs.look_at_image) {
    mcp.registerTool(
      "look_at_image",
      { description: lookAtImageDescription(!!inputs.look_at_gallery), inputSchema: inputs.look_at_image },
      (args, { signal }) => run({ name: "look_at_image", arguments: args }, signal),
    );
  }
  if (inputs.look_at_gallery) {
    mcp.registerTool(
      "look_at_gallery",
      { description: LOOK_AT_GALLERY_DESCRIPTION, inputSchema: inputs.look_at_gallery },
      (args, { signal }) => run({ name: "look_at_gallery", arguments: args }, signal),
    );
  }
  if (spec && inputs.read_pragma_spec) {
    mcp.registerTool(
      "read_pragma_spec",
      { description: specToolDescription(spec), inputSchema: inputs.read_pragma_spec },
      ({ section }, { signal }) => {
        if (!active(signal)) return refuse("This request is unavailable.");
        const content = spec.read(section);
        return content === undefined ? refuse(noSuchSection(spec, section)) : text(content);
      },
    );
  }
  if (inputs.propose_create_document && inputs.propose_edits && inputs.propose_edit_file) {
    const place = turn.direct ? "in the space itself, right away" : "staged for thread review";
    const running = turn.direct ? "Only the user can run it." : "Only the user can Keep or run it.";
    mcp.registerTool(
      "propose_create_document",
      {
        description: `Create a new document at an unused space-relative path, ${place}. ${NEW_ENTRY_GUIDE} propose_edits says how a canvas is written.`,
        inputSchema: inputs.propose_create_document,
      },
      (args, { signal }) => run({ name: "propose_create_document", arguments: args }, signal),
    );
    mcp.registerTool(
      "propose_edits",
      {
        description: `Change parts of a document, ${place}. ${CHANGES_DESCRIPTION} Read the whole document in this turn first. When editing a Flow (.flow.html), preserve its title, metadata and version. ${RECORDED_GUIDE} ${CANVAS_GUIDE} ${running}`,
        inputSchema: inputs.propose_edits,
      },
      (args, { signal }) => run({ name: "propose_edits", arguments: args }, signal),
    );
    mcp.registerTool(
      "propose_edit_file",
      {
        description: `Replace a whole document, ${place}, to rewrite most of it; for less, use propose_edits. Read the whole document in this turn first. When editing a Flow (.flow.html), preserve its title, metadata and version. ${RECORDED_GUIDE} ${running}`,
        inputSchema: inputs.propose_edit_file,
      },
      (args, { signal }) => run({ name: "propose_edit_file", arguments: args }, signal),
    );
  }
  return mcp;
}

function check(req: IncomingMessage, authorization: Buffer, port: number | undefined) {
  const headers = req.headersDistinct;
  if (
    headers.origin ||
    headers["sec-fetch-site"] ||
    headers.host?.length !== 1 ||
    headers.host[0] !== `${loopback}:${port}`
  )
    return 403;
  if (req.url !== route) return 404;
  const token = Buffer.from(headers.authorization?.length === 1 ? headers.authorization[0] : "");
  if (token.length !== authorization.length || !timingSafeEqual(token, authorization)) return 401;
  if (req.method !== "POST") return 405;
}

/** Each turn owns a listener and a bearer credential. The caller revokes its
 * host grants on shutdown so even a call already waiting for a lock stops. */
export async function openPrivateMcp(request: Turn, writable: boolean, socket?: string) {
  request.signal.throwIfAborted();
  const spec = await loadProtocolSpec();
  request.signal.throwIfAborted();
  const inputs = privateToolInputs(writable, !!spec, request.looks);
  const value = `Bearer ${randomBytes(32).toString("base64url")}`;
  const authorization = Buffer.from(value);
  let closing: Promise<void> | undefined;
  const listener = createServer({ headersTimeout: 10_000, requestTimeout: 30_000 }, serve);
  async function serve(req: IncomingMessage, res: ServerResponse) {
    const denied = check(req, authorization, socket ? PRIVATE_MCP_PORT : req.socket.localPort);
    if (denied) {
      if (denied === 405) res.setHeader("allow", "POST");
      res.writeHead(denied).end();
      return;
    }
    try {
      const bytes = await readRequestBody(req, 4 * 1024 * 1024);
      if (!bytes) return res.writeHead(413).end();
      if (closing || request.signal.aborted || res.destroyed) return res.destroy();
      const body = JSON.parse(bytes.toString("utf8"));
      // The SDK strips unknown call parameters. Refuse supplied identity
      // fields before parsing instead of silently accepting a forged binding.
      if (
        Array.isArray(body) ||
        (body?.method === "tools/call" &&
          (Object.keys(body).some((key) => !["jsonrpc", "id", "method", "params"].includes(key)) ||
            Object.keys(body.params ?? {}).some((key) => !["name", "arguments", "_meta"].includes(key)) ||
            Object.hasOwn(body.params?.arguments ?? {}, "__proto__")))
      ) {
        return res.writeHead(400).end();
      }
      const mcp = tools(request, inputs, spec, () => !!closing || res.destroyed);
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      res.once("close", () => {
        void mcp.close();
      });
      await mcp.connect(transport);
      await transport.handleRequest(req, res, body);
    } catch (error) {
      if (res.headersSent) res.destroy();
      else res.writeHead(error instanceof SyntaxError ? 400 : 500).end();
    }
  }
  function close(): Promise<void> {
    request.signal.removeEventListener("abort", close);
    closing ??= new Promise<void>((resolve) => {
      listener.close(() => resolve());
      listener.closeAllConnections();
    });
    return closing;
  }
  if (socket) listener.listen(socket);
  else listener.listen(0, loopback);
  await once(listener, "listening");
  const binding = listener.address();
  if (!binding || request.signal.aborted) {
    await close();
    request.signal.throwIfAborted();
    throw new Error("The private tool connection could not start.");
  }
  request.signal.addEventListener("abort", close, { once: true });
  return {
    inputs,
    server: {
      type: "http" as const,
      name: "pragma",
      url: `http://${loopback}:${typeof binding === "string" ? PRIVATE_MCP_PORT : binding.port}${route}`,
      headers: [{ name: "Authorization", value }],
    },
    close,
  };
}
