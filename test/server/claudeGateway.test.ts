import { once } from "node:events";
import { createServer, type IncomingMessage, type RequestOptions, request } from "node:http";
import { text } from "node:stream/consumers";
import { assert, describe, expect, it, onTestFinished, vi } from "vitest";
import { CLAUDE_GATEWAY_PORT, checkClaudeKey, claudeGateway } from "../../src/server/workArea/claudeGateway.ts";
import { privateToolInputs } from "../../src/server/workArea/privateMcp.ts";

const secret = "host-test-secret";
const model = "claude-test";
const messages = [
  { role: "user", content: "please read a note" },
  { role: "system", content: [{ type: "text", text: "use the supplied tools" }] },
];
const tools = Object.keys(privateToolInputs(true, true)).map((name) => ({
  name: `mcp__pragma__${name}`,
  input_schema: { type: "object" },
}));
const body = { model, messages, tools, max_tokens: 200 };

async function fixture(send: typeof fetch, key: () => string | undefined = () => secret) {
  const turn = new AbortController();
  const listener = createServer(claudeGateway(key, turn.signal, send));
  onTestFinished(() => {
    turn.abort();
    listener.closeAllConnections();
    listener.close();
  });
  listener.listen(0, "127.0.0.1");
  await once(listener, "listening");
  const address = listener.address();
  assert(address && typeof address === "object");
  const { port } = address;
  function post(options: RequestOptions = {}, value: unknown = body) {
    return new Promise<IncomingMessage>((resolve, reject) => {
      const req = request(
        {
          host: "127.0.0.1",
          port,
          path: "/v1/messages",
          method: "POST",
          ...options,
          headers: {
            host: `127.0.0.1:${CLAUDE_GATEWAY_PORT}`,
            "x-api-key": "pragma-local",
            "content-type": "application/json",
            "anthropic-version": "2023-06-01",
            ...options.headers,
          },
        },
        resolve,
      );
      req.on("error", reject);
      req.end(typeof value === "string" ? value : JSON.stringify(value));
    });
  }
  async function status(options: RequestOptions = {}, value?: unknown) {
    const res = await post(options, value);
    await text(res);
    return res.statusCode;
  }
  return { turn, post, status };
}

describe("isolated Claude model traffic", () => {
  it("probes credentials only through the model list and hides upstream errors", async () => {
    const signal = new AbortController().signal;
    const send = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ data: [] }));
    await checkClaudeKey(secret, signal, send);
    expect(send).toHaveBeenCalledExactlyOnceWith("https://api.anthropic.com/v1/models?limit=1", {
      method: "GET",
      signal,
      redirect: "error",
      credentials: "omit",
      headers: { "anthropic-version": "2023-06-01", "x-api-key": secret },
    });
    send.mockResolvedValueOnce(new Response(secret, { status: 401 })).mockRejectedValueOnce(new Error(secret));
    for (let i = 0; i < 2; i++) {
      await expect(checkClaudeKey(secret, signal, send)).rejects.toThrow(/^Could not verify the Anthropic API key\.$/);
    }
    await expect(checkClaudeKey(secret, AbortSignal.abort(secret), send)).rejects.toMatchObject({ name: "AbortError" });
    expect(send).toHaveBeenCalledTimes(3);
  });

  it("forwards only the host key, API headers and text tools, omitting session and account metadata", async () => {
    const send = vi
      .fn<typeof fetch>()
      .mockImplementation(async () =>
        Response.json({ ok: true }, { headers: { "set-cookie": secret, "anthropic-organization-id": "account" } }),
      );
    const { post, status } = await fixture(send);
    const beta = "claude-code-20250219,context-management-2025-06-27";
    const res = await post(
      {
        path: "/v1/messages?beta=true",
        headers: {
          "anthropic-beta": beta,
          "x-claude-code-session-id": "session",
          "anthropic-dangerous-direct-browser-access": "true",
          "x-forwarded-host": "elsewhere.example",
        },
      },
      { ...body, metadata: { user_id: "private" } },
    );
    expect(res.statusCode).toBe(200);
    expect(JSON.stringify(res.headers)).not.toMatch(/account|secret|cookie/);
    expect(JSON.parse(await text(res))).toEqual({ ok: true });
    expect(send).toHaveBeenCalledExactlyOnceWith("https://api.anthropic.com/v1/messages?beta=true", {
      method: "POST",
      body: JSON.stringify(body),
      headers: {
        "x-api-key": secret,
        "anthropic-version": "2023-06-01",
        "anthropic-beta": beta,
        "content-type": "application/json",
      },
      signal: expect.any(AbortSignal),
      credentials: "omit",
      redirect: "error",
    });
    for (const path of ["/v1/messages/count_tokens", "/v1/messages/count_tokens?beta=true"]) {
      expect(await status({ path }, { model, messages })).toBe(200);
      expect(send).toHaveBeenLastCalledWith(`https://api.anthropic.com${path}`, expect.anything());
    }
  });

  it("refuses other origins, credentials, paths and malformed requests before reading the host secret", async () => {
    const key = vi.fn(() => secret);
    const send = vi.fn<typeof fetch>();
    const { status } = await fixture(send, key);
    for (const headers of [
      { origin: "null" },
      { "sec-fetch-site": "same-origin" },
      { cookie: "session" },
      { host: "localhost" },
      { authorization: "Bearer secret" },
      { "proxy-authorization": "secret" },
    ])
      expect(await status({ headers })).toBe(403);
    for (const value of ["wrong", ["pragma-local", "pragma-local"]]) {
      expect(await status({ headers: { "x-api-key": value } })).toBe(401);
    }
    for (const path of [
      "/v1/models",
      "/v1/messages?api_key=wrong",
      "/v1/messages/../models",
      "http://host/v1/messages",
    ]) {
      expect(await status({ path })).toBe(404);
    }
    expect(await status({ method: "PUT" })).toBe(405);
    expect(await status({ headers: { "content-type": "text/plain" } })).toBe(415);
    expect(await status({ headers: { "content-encoding": "gzip" } })).toBe(415);
    expect(await status({ headers: { "anthropic-beta": "invalid beta" } })).toBe(400);
    expect(await status({ headers: { "content-length": 100_000_000 } })).toBe(413);
    for (const bad of [
      "bad-json",
      null,
      [],
      {},
      { ...body, tools: [] },
      { ...body, tools: [{ name: "Bash" }] },
      { ...body, tools: [{ ...tools[0], type: "web_search_20250305" }] },
      { ...body, mcp_servers: [] },
      { ...body, max_tokens: -1 },
      { ...body, messages: [{ role: "user", content: [{ type: "document" }] }] },
    ])
      expect(await status({}, bad)).toBe(400);
    expect(key).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it("carries a picture a tool answered with, by its bytes alone", async () => {
    const send = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({ ok: true }));
    const { status } = await fixture(send);
    const looks = Object.keys(privateToolInputs(false, true, { image: true, gallery: true })).map((name) => ({
      name: `mcp__pragma__${name}`,
      input_schema: { type: "object" },
    }));
    const answered = (...content: unknown[]) => ({
      ...body,
      tools: looks,
      messages: [{ role: "user", content: [{ type: "tool_result", tool_use_id: "look", content }] }],
    });
    const image = (source: object) => ({ type: "image", source });
    const bytes = { type: "base64", media_type: "image/png", data: "iVBORw0KGgo=" };
    expect(await status({}, answered({ type: "text", text: "The canvas:" }, image(bytes)))).toBe(200);
    expect(send).toHaveBeenCalledOnce();
    for (const source of [
      { type: "url", url: "https://example.com/a.png" },
      { type: "file", file_id: "file_1" },
      { ...bytes, media_type: "image/svg+xml" },
      { ...bytes, data: "https://example.com/a.png" },
    ])
      expect(await status({}, answered(image(source)))).toBe(400);
    expect(await status({}, answered(null))).toBe(400);
    expect(send).toHaveBeenCalledOnce();
  });

  it("never forwards upstream redirects, credentials or failure details", async () => {
    const send = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(secret, { status: 302, headers: { location: "https://other.example" } }))
      .mockResolvedValueOnce(new Response(secret, { status: 429, headers: { "set-cookie": secret } }))
      .mockResolvedValueOnce(new Response(secret, { headers: { "content-type": "text/html" } }))
      .mockRejectedValueOnce(new Error(secret));
    let key: string | undefined = secret;
    const { post, status } = await fixture(send, () => key);
    for (const expected of [502, 429, 502, 502]) {
      const res = await post();
      expect(res.statusCode).toBe(expected);
      expect(JSON.stringify(res.headers) + (await text(res))).not.toMatch(/other\.example|secret/);
    }
    key = undefined;
    expect(await status()).toBe(401);
    expect(send).toHaveBeenCalledTimes(4);
  });

  it.each(["agent", "host"])("streams the first event and cancels upstream when the %s disconnects", async (side) => {
    const stopped = Promise.withResolvers<void>();
    const cancelled = Promise.withResolvers<void>();
    const send = vi.fn<typeof fetch>(async (_, options) => {
      options?.signal?.addEventListener("abort", () => stopped.resolve());
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("data: first\n\n"));
          },
          cancel: () => cancelled.resolve(),
        }),
        { headers: { "content-type": "text/event-stream; charset=utf-8" } },
      );
    });
    const { turn, post } = await fixture(send);
    const res = await post({}, { ...body, stream: true });
    expect(res.headers["content-type"]).toBe("text/event-stream");
    const [first] = await once(res, "data");
    expect(first.toString()).toBe("data: first\n\n");
    if (side === "agent") res.destroy();
    else turn.abort();
    await Promise.all([stopped.promise, cancelled.promise]);
  });
});
