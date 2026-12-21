import { once } from "node:events";
import { chmodSync, lstatSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { connect, type Socket } from "node:net";
import { dirname, isAbsolute } from "node:path";
import type { Duplex } from "node:stream";

export const ACP_TUNNEL_PORT = 45678;

type Cli = "claude" | "codex" | "codex-login";
const destinations = new Map<Cli, string[]>([
  ["claude", ["api.anthropic.com", "platform.claude.com"]],
  ["codex", ["chatgpt.com", "auth.openai.com"]],
  ["codex-login", ["auth.openai.com"]],
]);

function destination(cli: Cli, req: IncomingMessage) {
  const host = destinations.get(cli)?.find((name) => req.url === `${name}:443`);
  if (!host || req.method !== "CONNECT" || req.httpVersion !== "1.1" || req.headersDistinct.host?.[0] !== req.url)
    return;
  for (const [name, values] of Object.entries(req.headersDistinct)) {
    if (values?.length !== 1) return;
    if (["host", "user-agent", "accept", "accept-encoding"].includes(name)) continue;
    if (name !== "connection" && name !== "proxy-connection") return;
    if (!/^(keep-alive|close)$/i.test(values[0])) return;
  }
  return host;
}

function refuse(socket: Duplex, status: string) {
  socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

function rejectHttp(_req: IncomingMessage, res: ServerResponse) {
  res.writeHead(405, { connection: "close", allow: "CONNECT" }).end();
}

/** Only the CONNECT authority selects a destination. The CLI handles TLS,
 * certificate verification and authentication inside the opaque tunnel. */
export async function openAcpTunnel(
  cli: Cli,
  socketPath: string,
  signal: AbortSignal,
  dial: (host: string, port: number) => Socket = (host, port) => connect({ host, port }),
) {
  signal.throwIfAborted();
  const folder = lstatSync(dirname(socketPath));
  if (!isAbsolute(socketPath) || !folder.isDirectory() || folder.uid !== process.getuid?.() || folder.mode & 0o077)
    throw new Error("The ACP tunnel requires a private socket directory.");

  let closing: Promise<void> | undefined;
  const listener = createServer({ headersTimeout: 10_000, maxHeaderSize: 8192 }, rejectHttp);
  const sockets = new Set<Socket>();
  function track(socket: Socket) {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
    if (signal.aborted || closing) socket.destroy();
  }
  listener.on("connection", track);
  listener.on("checkContinue", rejectHttp);
  listener.on("clientError", (_error, client) => client.destroy());
  listener.on("connect", (req, client, head) => {
    client.on("error", () => client.destroy());
    const host = destination(cli, req);
    if (!host || head.length || signal.aborted || closing) return refuse(client, "403 Forbidden");
    let upstream: Socket;
    try {
      upstream = dial(host, 443);
    } catch {
      return refuse(client, "502 Bad Gateway");
    }
    track(upstream);
    let established = false;
    function failed() {
      if (!client.destroyed && !client.writableEnded) {
        if (established) client.destroy();
        else refuse(client, "502 Bad Gateway");
      }
      upstream.destroy();
    }
    // No payload is valid until the CONNECT has succeeded. Detach this
    // check before opening either direction of the encrypted stream.
    function premature() {
      refuse(client, "400 Bad Request");
      upstream.destroy();
    }
    client.once("data", premature);
    client.once("end", () => {
      if (!established && !client.writableEnded) client.destroy();
    });
    client.once("close", () => upstream.destroy());
    upstream.on("error", failed);
    upstream.once("close", failed);
    upstream.setTimeout(10_000, failed);
    upstream.once("connect", () => {
      if (client.destroyed || client.writableEnded || signal.aborted || closing) return upstream.destroy();
      upstream.setTimeout(0);
      client.off("data", premature);
      established = true;
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      client.pipe(upstream).pipe(client);
    });
  });

  function close() {
    signal.removeEventListener("abort", close);
    closing ??= new Promise<void>((resolve) => {
      listener.close(() => resolve());
      // Upgraded CONNECT sockets outlive the HTTP server's own cleanup.
      for (const socket of sockets) socket.destroy();
    });
    return closing;
  }

  listener.listen(socketPath);
  await once(listener, "listening");
  try {
    signal.throwIfAborted();
    chmodSync(socketPath, 0o600);
    signal.addEventListener("abort", close, { once: true });
    return { close };
  } catch (error) {
    await close();
    throw error;
  }
}
