import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:https";
import { connect } from "node:net";
import { join, resolve } from "node:path";
import { buffer, text } from "node:stream/consumers";
import { zstdDecompressSync } from "node:zlib";
import { WebSocketServer } from "ws";
import { mockCodexDevice } from "./codexDevice.ts";
import { codexModel } from "./codexModel.ts";

function certificates(dir: string) {
  mkdirSync(dir, { mode: 0o700 });
  const openssl = (...args: string[]) => execFileSync("openssl", args, { cwd: dir, stdio: "ignore" });
  const key = ["-newkey", "rsa:2048", "-nodes", "-subj"];
  openssl("req", "-x509", ...key, "/CN=Pragma test CA", "-days", "1", "-keyout", "root.key", "-out", "root.crt");
  openssl("req", ...key, "/CN=chatgpt.com", "-keyout", "test.key", "-out", "test.csr");
  writeFileSync(
    join(dir, "extensions"),
    "basicConstraints=CA:FALSE\nextendedKeyUsage=serverAuth\nsubjectAltName=DNS:chatgpt.com,DNS:auth.openai.com\n",
  );
  openssl(
    "x509",
    "-req",
    "-in",
    "test.csr",
    "-CA",
    "root.crt",
    "-CAkey",
    "root.key",
    "-CAcreateserial",
    "-days",
    "1",
    "-extfile",
    "extensions",
    "-out",
    "test.crt",
  );
}

function tokens(expired: boolean, user = "offline", workspace = "fixture") {
  const exp = Math.floor(Date.now() / 1000) + (expired ? -600 : 3600);
  const auth = { chatgpt_plan_type: "plus", chatgpt_account_id: workspace, chatgpt_user_id: user };
  const claims = { sub: user, email: "test@example.invalid", exp, "https://api.openai.com/auth": auth };
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  return {
    id_token: `test.${payload}.invalid`,
    access_token: `access.${payload}.invalid`,
    refresh_token: expired ? "fixture-expired" : "fixture-rotated",
    account_id: workspace,
  };
}

/** The isolated CLI must rotate its own login and reuse it after restart.
 * The fixture never writes the replacement to the profile. */
export async function mockCodexAccount(base: string, start: boolean, websocket: boolean) {
  const dir = resolve(base, "test-tls");
  const profile = resolve(base, "login");
  const file = join(profile, "auth.json");
  const expired = tokens(true);
  const device = start ? mockCodexDevice(expired) : undefined;
  if (start) {
    certificates(dir);
    mkdirSync(profile, { mode: 0o700 });
  }
  function stored(): ReturnType<typeof tokens> {
    const stat = lstatSync(file);
    assert(stat.isFile() && (stat.mode & 0o777) === 0o600, "Expected a private test login");
    return JSON.parse(readFileSync(file, "utf8")).tokens;
  }
  const fresh = start ? tokens(false) : stored();
  assert(fresh.refresh_token === "fixture-rotated" && fresh.account_id === "fixture", "Missing refreshed test login");
  const model = codexModel();
  const wss = new WebSocketServer({ noServer: true, perMessageDeflate: true });
  let generations = 0;
  let upgrades = 0;
  let connections = 0;
  let refreshes = 0;
  let checks = 0;
  let failure: string | undefined;
  function requestPath(url?: string) {
    const path = url?.split("?")[0] ?? "";
    const blocked = /\/(?:ps\/(?:mcp|plugins)|analytics-events)(?=\/|$)/.exec(path);
    if (blocked) failure ??= `Unexpected Codex request to ${blocked[0]}`;
    return path;
  }
  const tls = { key: readFileSync(join(dir, "test.key")), cert: readFileSync(join(dir, "test.crt")) };
  const server = createServer(tls, async (req, res) => {
    const path = requestPath(req.url);
    const host = req.headers.host?.replace(/:443$/, "");
    try {
      res.setHeader("content-type", "application/json");
      if (host === "auth.openai.com" && req.method === "POST" && (await device?.handle(req, res, path))) return;
      if (host === "auth.openai.com" && req.method === "POST" && path === "/oauth/token") {
        refreshes++;
        const body = JSON.parse(await text(req));
        assert(start && refreshes === 1, "Unexpected test login refresh");
        assert(
          body.grant_type === "refresh_token" && body.refresh_token === expired.refresh_token,
          "Invalid test refresh grant",
        );
        return res.end(JSON.stringify({ ...fresh, expires_in: 3600, token_type: "bearer" }));
      }
      if (host !== "chatgpt.com") return res.writeHead(404).end();
      const authorized = req.headers.authorization === `Bearer ${fresh.access_token}`;
      if (req.method === "GET" && path.endsWith("/accounts/check")) {
        assert(authorized, "Unexpected test account credential");
        checks++;
        const account = {
          id: "fixture",
          workspace_backend_origin: "https://chatgpt.com",
          account_routing_override: "NO_CONSTRAINT",
        };
        return res.end(JSON.stringify({ accounts: [account] }));
      }
      if (req.method === "POST" && path.endsWith("/responses")) {
        assert(
          authorized && stored().access_token === fresh.access_token,
          "Model request missed the rotated credential",
        );
        const raw = await buffer(req);
        const body = req.headers["content-encoding"] === "zstd" ? zstdDecompressSync(raw) : raw;
        return model.respond(body.toString("utf8"), res);
      }
      res.writeHead(404).end();
    } catch (error) {
      failure ??= error instanceof assert.AssertionError ? error.message : "Invalid test account request";
      res.writeHead(400).end();
    }
  });
  server.on("upgrade", (req, socket, head) => {
    const path = requestPath(req.url);
    if (
      req.headers.host?.replace(/:443$/, "") !== "chatgpt.com" ||
      path !== "/backend-api/codex/responses" ||
      req.headers.authorization !== `Bearer ${fresh.access_token}` ||
      req.headers["chatgpt-account-id"] !== "fixture" ||
      stored().access_token !== fresh.access_token
    ) {
      failure ??= "Unexpected Codex WebSocket destination or credential";
      return socket.destroy();
    }
    upgrades++;
    if (!websocket) {
      return socket.end("HTTP/1.1 426 Upgrade Required\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
    }
    wss.handleUpgrade(req, socket, head, (client) => {
      const ids = new Set<string>();
      client.on("error", () => client.terminate());
      client.on("message", (data, binary) => {
        try {
          assert(!binary);
          const request = JSON.parse(data.toString());
          if (request.type === "response.processed") return;
          if (request.previous_response_id) assert(ids.has(request.previous_response_id));
          if (request.generate !== false) generations++;
          model.websocket(request, (event) => {
            const reply = JSON.parse(event);
            if (reply.type === "response.completed") ids.add(reply.response.id);
            client.send(event);
          });
        } catch {
          failure ??= "Invalid Codex WebSocket exchange";
          client.terminate();
        }
      });
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  return {
    profile,
    ca: join(dir, "root.crt"),
    model,
    verifyLogin() {
      if (failure) throw new Error(failure);
      assert(device);
      device.verify();
      assert(stored().refresh_token === expired.refresh_token, "Device sign-in did not save its login");
      assert.deepEqual(readdirSync(profile), ["auth.json"]);
      assert.equal(model.requests.length, 0);
    },
    dial(host: string, port: number) {
      assert(port === 443 && (host === "chatgpt.com" || host === "auth.openai.com"), "Unexpected test destination");
      connections++;
      return connect(address.port, "127.0.0.1");
    },
    async checkSwitches(attempt: () => Promise<void>) {
      const original = readFileSync(file);
      const before = connections;
      try {
        for (const changed of [tokens(false, "other"), tokens(false, "offline", "other")]) {
          writeFileSync(file, JSON.stringify({ ...JSON.parse(original.toString()), tokens: changed }));
          await attempt();
          assert.equal(connections, before, "A changed login reached the network tunnel");
        }
      } finally {
        writeFileSync(file, original);
      }
    },
    verify() {
      if (failure) throw new Error(failure);
      assert.equal(refreshes, start ? 1 : 0, "Unexpected number of credential refreshes");
      assert(checks > 0 && model.requests.length > 0, "Expected a test account check and model request");
      assert(upgrades > 0, "Codex never requested a WebSocket upgrade");
      assert.equal(generations, websocket ? model.requests.length : 0, "Unexpected model transport");
      const saved = stored();
      assert(
        saved.access_token === fresh.access_token && saved.refresh_token === fresh.refresh_token,
        "Refresh was not saved",
      );
      const secrets = [
        expired.refresh_token,
        fresh.refresh_token,
        fresh.access_token,
        fresh.id_token,
        "host-only-test-key",
      ];
      for (const dir of ["config", "space"]) {
        for (const entry of readdirSync(join(base, dir), { recursive: true, withFileTypes: true })) {
          if (!entry.isFile()) continue;
          const content = readFileSync(join(entry.parentPath, entry.name));
          assert(
            entry.name !== "auth.json" && !secrets.some((value) => content.includes(value)),
            "Login leaked into Pragma storage",
          );
        }
      }
    },
    async close() {
      for (const client of wss.clients) client.terminate();
      wss.close();
      if (!server.listening) return;
      const closed = once(server, "close");
      server.close();
      server.closeAllConnections();
      await closed;
    },
  };
}
