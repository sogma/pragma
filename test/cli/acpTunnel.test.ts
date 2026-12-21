import { once } from "node:events";
import { chmodSync, existsSync, statSync } from "node:fs";
import { connect, createServer, Socket } from "node:net";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { openAcpTunnel } from "../../src/cli/acpTunnel.ts";
import { tempDir } from "../support/isolation.ts";

const endpoints = [
  ["claude", "api.anthropic.com"],
  ["claude", "platform.claude.com"],
  ["codex", "chatgpt.com"],
  ["codex", "auth.openai.com"],
] as const;
const request = (target = "api.anthropic.com:443", host = target, extra = "") =>
  `CONNECT ${target} HTTP/1.1\r\nHost: ${host}\r\n${extra}\r\n`;

async function fixture(cli: "claude" | "codex" | "codex-login" = "claude", connector?: () => Socket) {
  const folder = tempDir("pragma-tunnel-");
  const path = join(folder, "tunnel.sock");
  const upstream = join(folder, "echo.sock");
  const echo = createServer((peer) => peer.pipe(peer));
  echo.listen(upstream);
  await once(echo, "listening");
  const dial = vi.fn(connector ?? (() => connect(upstream)));
  const controller = new AbortController();
  const tunnel = await openAcpTunnel(cli, path, controller.signal, dial);
  onTestFinished(async () => {
    await tunnel.close();
    await echo[Symbol.asyncDispose]();
  });
  const open = async () => {
    const client = connect(path);
    await once(client, "connect");
    return client;
  };
  return { path, open, dial, controller, close: tunnel.close };
}

async function exchange(client: Socket, bytes: string | Buffer) {
  const response = once(client, "data");
  client.write(bytes);
  const [chunk] = await response;
  return chunk as Buffer;
}

describe.skipIf(process.platform === "win32")("private ACP CONNECT tunnel", () => {
  it("only lets device sign-in reach the login service", async () => {
    const { open, dial } = await fixture("codex-login");
    for (const name of ["api.openai.com", "chatgpt.com", "api.anthropic.com"]) {
      const denied = await open();
      denied.write(request(`${name}:443`));
      expect(await text(denied)).toContain("403 Forbidden");
    }
    const allowed = await open();
    expect((await exchange(allowed, request("auth.openai.com:443"))).toString()).toContain("200 Connection");
    expect(dial).toHaveBeenCalledExactlyOnceWith("auth.openai.com", 443);
    allowed.destroy();
  });

  it.each(endpoints)("%s pipes opaque bytes to %s on port 443", async (cli, host) => {
    const { open, dial, path } = await fixture(cli);
    expect(statSync(path).isSocket()).toBe(true);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    const client = await open();
    const authority = `${host}:443`;
    const hello = request(authority, authority, "Proxy-Connection: Keep-Alive\r\nUser-Agent: CLI\r\n");
    expect((await exchange(client, hello)).toString()).toBe("HTTP/1.1 200 Connection Established\r\n\r\n");
    expect(dial).toHaveBeenCalledExactlyOnceWith(host, 443);
    const bytes = Buffer.from([22, 3, 3, 0, 8, 0, 10, 13, 255, 254, 1, 2, 0]);
    expect(await exchange(client, bytes)).toEqual(bytes);
    client.destroy();
  });

  it.each(["claude", "codex"] as const)(
    "%s rejects every destination reserved for the other CLI and the OpenAI API",
    async (cli) => {
      const { open, dial } = await fixture(cli);
      const others = endpoints.filter(([owner]) => owner !== cli).map(([, host]) => host);
      for (const host of [...others, "api.openai.com"]) {
        const client = await open();
        client.write(request(`${host}:443`));
        expect(await text(client)).toContain("403 Forbidden");
        expect(dial).not.toHaveBeenCalled();
      }
    },
  );

  it.each(endpoints)("%s rejects malformed requests for %s before dialing", async (cli, host) => {
    const { open, dial } = await fixture(cli);
    const api = `${host}:443`;
    for (const wire of [
      `GET https://${api}/ HTTP/1.1\r\nHost: ${api}\r\n\r\n`,
      `CONNECT ${api} HTTP/1.0\r\nHost: ${api}\r\n\r\n`,
      `CONNECT ${api} HTTP/1.1\r\n\r\n`,
      ...[
        "other.example:443",
        "127.0.0.1:443",
        `${host}:80`,
        `${host}:0443`,
        host,
        `${host}.evil:443`,
        `${host}.:443`,
        `user@${api}`,
        `${api}/`,
        `${api}?x`,
        `https://${api}`,
      ].map((name) => request(name)),
      ...endpoints.filter(([, name]) => name !== host).map(([, name]) => request(api, `${name}:443`)),
      request(api, api, `Host: ${api}\r\n`),
      ...[
        "Origin: null",
        "Cookie: denied",
        "Proxy-Authorization: denied",
        "Authorization: denied",
        "X-Forwarded-Host: other.example",
        "Connection: upgrade",
        "Expect: 100-continue",
        "Content-Length: 1",
        "Transfer-Encoding: chunked",
      ].map((line) => request(api, api, `${line}\r\n`)),
      `${request(api)}unexpected`,
    ]) {
      const client = await open();
      client.write(wire);
      expect(await text(client), wire).not.toContain("200 Connection Established");
      expect(dial, wire).not.toHaveBeenCalled();
    }
  });

  it.each(["abort", "close"])("tears down partial requests, pending dials and open tunnels on %s", async (action) => {
    const { open, controller, close, dial, path } = await fixture();
    const partial = await open();
    partial.write("CONNECT ");
    const active = await open();
    await exchange(active, request());
    const live = dial.mock.results[0].value as Socket;
    const connecting = new Socket();
    const started = Promise.withResolvers<void>();
    dial.mockImplementationOnce(() => {
      started.resolve();
      return connecting;
    });
    const pending = await open();
    const closed = Promise.all([partial, active, pending].map((client) => once(client, "close")));
    pending.write(request());
    await started.promise;
    if (action === "abort") controller.abort();
    else await close();
    await closed;
    await close();
    await close();
    expect(connecting.destroyed && live.destroyed).toBe(true);
    expect(existsSync(path)).toBe(false);
  });

  it("rejects a delayed body while the upstream connection is pending", async () => {
    const started = Promise.withResolvers<void>();
    const pending = new Socket();
    const { open } = await fixture("claude", () => {
      started.resolve();
      return pending;
    });
    const client = await open();
    client.write(request());
    await started.promise;
    client.write("payload");
    expect(await text(client)).toContain("400 Bad Request");
    expect(pending.destroyed).toBe(true);
  });

  it("cancels an unfinished connection when its client leaves", async () => {
    const started = Promise.withResolvers<void>();
    const pending = new Socket();
    const { open } = await fixture("claude", () => {
      started.resolve();
      return pending;
    });
    const client = await open();
    client.write(request());
    await started.promise;
    const closed = once(pending, "close");
    client.destroy();
    await closed;
  });

  it("returns a fixed refusal when dialing fails without returning network details", async () => {
    const { open } = await fixture("claude", () => {
      const socket = new Socket();
      queueMicrotask(() => socket.destroy(new Error("private dial detail")));
      return socket;
    });
    const client = await open();
    client.write(request());
    const response = await text(client);
    expect(response).toContain("502 Bad Gateway");
    expect(response).not.toContain("private");
  });

  it("does not create a socket in a shared folder or for a cancelled turn", async () => {
    const folder = tempDir();
    const path = join(folder, "tunnel.sock");
    await expect(openAcpTunnel("claude", path, AbortSignal.abort(), vi.fn())).rejects.toMatchObject({
      name: "AbortError",
    });
    const controller = new AbortController();
    const opening = openAcpTunnel("claude", path, controller.signal, vi.fn());
    controller.abort();
    await expect(opening).rejects.toMatchObject({ name: "AbortError" });
    expect(existsSync(path)).toBe(false);
    chmodSync(folder, 0o755);
    await expect(openAcpTunnel("claude", path, new AbortController().signal, vi.fn())).rejects.toThrow("private");
    expect(existsSync(path)).toBe(false);
  });

  it("does not replace a live socket owned by a different turn", async () => {
    const { path, open } = await fixture();
    await expect(openAcpTunnel("codex", path, new AbortController().signal, vi.fn())).rejects.toMatchObject({
      code: "EADDRINUSE",
    });
    const client = await open();
    expect((await exchange(client, request())).toString()).toContain("200 Connection Established");
    client.destroy();
  });
});
