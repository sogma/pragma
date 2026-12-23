import type { IncomingMessage, RequestListener, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import { isInlineImage } from "../../protocol/types.ts";
import { readRequestBody } from "../requestBody.ts";

export const CLAUDE_GATEWAY_PORT = 45678;

const origin = "https://api.anthropic.com";
const version = "2023-06-01";
// As much as the provider takes. A turn that looks at pictures sends them
// again with each later step.
const maxBytes = 32 * 1024 * 1024;
const routes = new Set([
  "/v1/messages",
  "/v1/messages?beta=true",
  "/v1/messages/count_tokens",
  "/v1/messages/count_tokens?beta=true",
]);

function headers(key: string, beta?: string) {
  return {
    "x-api-key": key,
    "anthropic-version": version,
    ...(beta && { "anthropic-beta": beta }),
  };
}

/** Check the credential without creating a message or sharing account details. */
export async function checkClaudeKey(apiKey: string, signal: AbortSignal, send: typeof fetch = fetch): Promise<void> {
  try {
    if (!apiKey.trim() || signal.aborted) throw new Error();
    const result = await send(`${origin}/v1/models?limit=1`, {
      method: "GET",
      headers: headers(apiKey),
      redirect: "error",
      credentials: "omit",
      signal,
    });
    await result.body?.cancel();
    if (!result.ok || signal.aborted) throw new Error();
  } catch {
    if (signal.aborted) throw new DOMException("Claude key check cancelled.", "AbortError");
    throw new Error("Could not verify the Anthropic API key.");
  }
}

function checkRequest(req: IncomingMessage) {
  const h = req.headersDistinct;
  if (
    h.host?.length !== 1 ||
    h.host[0] !== `127.0.0.1:${CLAUDE_GATEWAY_PORT}` ||
    h.origin ||
    h["sec-fetch-site"] ||
    h.cookie ||
    h.authorization ||
    h["proxy-authorization"]
  )
    return 403;
  if (h["x-api-key"]?.length !== 1 || h["x-api-key"][0] !== "pragma-local") return 401;
  if (!req.url || !routes.has(req.url)) return 404;
  if (req.method !== "POST") return 405;
  const type = h["content-type"];
  if (type?.length !== 1 || !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(type[0]) || h["content-encoding"])
    return 415;
  const apiVersion = h["anthropic-version"];
  if (apiVersion && (apiVersion.length !== 1 || apiVersion[0] !== version)) return 400;
  const beta = h["anthropic-beta"];
  if (beta && (beta.length !== 1 || !/^[a-z0-9-]+(?:, *[a-z0-9-]+)*$/i.test(beta[0]))) return 400;
}

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

// Pictures travel as their bytes. The provider would fetch one given as a
// link, or open one given as a file it keeps.
function picture(value: Record<string, unknown>) {
  const { source } = value;
  return object(source) && source.type === "base64" && isInlineImage(source.media_type, source.data);
}

function block(value: unknown) {
  if (!object(value)) return false;
  if (value.type === "tool_result") {
    return (
      typeof value.content === "string" ||
      (Array.isArray(value.content) &&
        value.content.every(
          (item) =>
            object(item) &&
            (item.type === "text" || item.type === "tool_reference" || (item.type === "image" && picture(item))),
        ))
    );
  }
  return (
    value.type === "text" ||
    value.type === "thinking" ||
    value.type === "redacted_thinking" ||
    value.type === "tool_use"
  );
}

// Server tools and files can reach resources outside the isolated process.
// Relay only conversations with client tools and omit account metadata.
const fields = new Set([
  "model",
  "messages",
  "max_tokens",
  "system",
  "stream",
  "tools",
  "tool_choice",
  "thinking",
  "temperature",
  "stop_sequences",
  "top_k",
  "top_p",
  "output_config",
  "context_management",
  "service_tier",
  "speed",
  "cache_control",
  "inference_geo",
  "safeguards",
]);
const toolNames = new Set([
  "mcp__pragma__list_space_files",
  "mcp__pragma__read_space_file",
  "mcp__pragma__search_space_passages",
  "mcp__pragma__look_at_image",
  "mcp__pragma__look_at_gallery",
  "mcp__pragma__read_pragma_spec",
  "mcp__pragma__propose_edits",
  "mcp__pragma__propose_edit_file",
  "mcp__pragma__propose_create_document",
]);

function message(bytes: Buffer, count: boolean) {
  try {
    const body: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    if (!object(body)) return;
    delete body.metadata;
    if (
      Object.keys(body).some((field) => !fields.has(field)) ||
      typeof body.model !== "string" ||
      !body.model.trim() ||
      !Array.isArray(body.messages) ||
      !body.messages.length ||
      !body.messages.every(
        (m) =>
          (m?.role === "user" || m?.role === "assistant" || m?.role === "system") &&
          (typeof m.content === "string" || (Array.isArray(m.content) && m.content.every(block))),
      ) ||
      (!count &&
        (typeof body.max_tokens !== "number" || !Number.isSafeInteger(body.max_tokens) || body.max_tokens < 1)) ||
      (body.stream !== undefined && (count || typeof body.stream !== "boolean")) ||
      (!count && (!Array.isArray(body.tools) || !body.tools.length)) ||
      (body.tools !== undefined &&
        (!Array.isArray(body.tools) ||
          !body.tools.every(
            (tool) =>
              toolNames.has(tool?.name) &&
              (tool.type === undefined || tool.type === "custom") &&
              object(tool.input_schema),
          )))
    )
      return;
    return JSON.stringify(body);
  } catch {
    return;
  }
}

function fail(response: ServerResponse, status: number) {
  if (response.destroyed || response.headersSent) return response.destroy();
  response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", connection: "close" });
  response.end('{"type":"error","error":{"type":"api_error","message":"Claude request unavailable."}}');
}

/** The host mounts a private socket for one isolated turn. No credential
 * from the client, or provider error body or response headers, crosses it. */
export function claudeGateway(
  apiKey: () => string | undefined,
  signal: AbortSignal,
  send: typeof fetch = fetch,
): RequestListener {
  return async (req, res) => {
    if (signal.aborted) return res.destroy();
    const disconnected = new AbortController();
    const active = AbortSignal.any([signal, disconnected.signal]);
    const close = () => res.destroy();
    const cancel = () => {
      if (!res.writableFinished) disconnected.abort();
    };
    signal.addEventListener("abort", close, { once: true });
    res.once("close", cancel);
    try {
      const denied = checkRequest(req);
      if (denied) return fail(res, denied);
      const bytes = await readRequestBody(req, maxBytes);
      if (!bytes) return fail(res, 413);
      const body = message(bytes, req.url?.startsWith("/v1/messages/count_tokens") ?? false);
      if (!body) return fail(res, 400);
      if (active.aborted || res.destroyed) return;
      const key = apiKey();
      if (!key) return fail(res, 401);
      const upstream = await send(`${origin}${req.url}`, {
        method: "POST",
        body,
        headers: { ...headers(key, req.headersDistinct["anthropic-beta"]?.[0]), "content-type": "application/json" },
        redirect: "error",
        credentials: "omit",
        signal: active,
      });
      const type = upstream.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
      if (!upstream.ok || !upstream.body || (type !== "application/json" && type !== "text/event-stream")) {
        await upstream.body?.cancel();
        return fail(res, upstream.status >= 400 && upstream.status < 600 ? upstream.status : 502);
      }
      res.writeHead(200, { "content-type": type, "cache-control": "no-store" });
      // A pending async iterator read can outlive a closed client. Destroying
      // a Node stream also cancels the upstream reader between events.
      await pipeline(Readable.fromWeb(upstream.body as unknown as NodeReadableStream), res, { signal: active });
    } catch {
      fail(res, 502);
    } finally {
      signal.removeEventListener("abort", close);
      res.off("close", cancel);
    }
  };
}
