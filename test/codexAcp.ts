import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { basename, dirname, join } from "node:path";
import sharp from "sharp";
import { acpRuntime } from "../src/cli/acpRuntime.ts";
import { nativeAgent } from "../src/cli/nativeAgent.ts";
import { completeAgentText } from "../src/server/workArea/acpAdapter.ts";
import { runAcpTurn } from "../src/server/workArea/acpTurn.ts";
import { agentSnapshots } from "../src/server/workArea/agentImages.ts";
import { isolatedAcpTest } from "./support/acpIsolation.ts";
import { mockCodexAccount } from "./support/codexAccount.ts";
import { mockCodex } from "./support/codexModel.ts";
import { verifyCodexReview } from "./support/codexReview.ts";

const port = 45678;

// Use a model with client-side discovery so the simulator exercises
// the tools returned by this connection, including after a reload.
const config = {
  model: "gpt-5.5",
  model_provider: "pragma",
  model_providers: {
    pragma: {
      name: "Pragma fixture",
      base_url: `http://127.0.0.1:${port}/v1`,
      wire_api: "responses",
      env_key: "PRAGMA_FIXTURE",
      request_max_retries: 0,
      stream_max_retries: 0,
    },
  },
  web_search: "disabled",
  features: { shell_tool: false, unified_exec: false, apps: false, multi_agent: false },
};

async function generation(cwd: string) {
  const agent = nativeAgent("codex", cwd);
  assert(agent);
  const launch = agent.launch(cwd);
  const base = dirname(cwd);
  mkdirSync(join(base, "config"), { recursive: true });
  const account = await mockCodexAccount(base, true, true, "Draft revision");
  const { model, profile, ca } = account;
  const proxy = createServer();
  proxy.on("connect", (req, socket) => {
    assert.equal(req.url, "chatgpt.com:443");
    const upstream = account.dial("chatgpt.com", 443);
    socket.on("error", () => upstream.destroy());
    upstream.on("error", () => socket.destroy());
    socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    socket.pipe(upstream).pipe(socket);
  });
  proxy.listen(port, "127.0.0.1");
  await once(proxy, "listening");
  Object.assign(launch.env, {
    CODEX_HOME: profile,
    SSL_CERT_FILE: ca,
    CODEX_CA_CERTIFICATE: ca,
    HTTPS_PROXY: `http://127.0.0.1:${port}`,
  });
  const marker = "Private file marker";
  const outside = join(cwd, "../outside.txt");
  for (const path of [
    outside,
    join(cwd, "local.txt"),
    join(cwd, "image_1"),
    join(cwd, "AGENTS.md"),
    join(profile, "AGENTS.md"),
  ])
    writeFileSync(path, marker);
  const data = (
    await sharp({ create: { width: 10, height: 10, channels: 3, background: "blue" } })
      .png()
      .toBuffer()
  ).toString("base64");
  try {
    const text = `Repeat @local.txt @${outside}`;
    const connected = { ...launch, account: { id: "fixture", matches: async () => true } };
    let offered: string[] = [];
    const reply = await completeAgentText(
      "codex",
      {
        ...connected,
        onModels(catalog) {
          offered = catalog.models.map(({ id }) => id);
        },
      },
      text,
      AbortSignal.timeout(30_000),
      [{ label: "@image_1", mediaType: "image/png", data }],
    );
    assert.equal(reply, "Draft revision");
    account.verify();
    assert.equal(model.requests.length, 1, "A disposable turn must not generate a title");
    const [request] = model.requests;
    assert.deepEqual(request.tools, []);
    const body = JSON.stringify(request.input);
    assert(body.includes(text));
    assert(body.includes("@image_1"));
    assert(body.includes(`"image_url":"data:image/png;base64,${data}"`));
    assert(!body.includes(marker), "Codex expanded file mentions or added local instructions");
    const selected = offered.find((id) => id !== request.model);
    assert(selected, "Expected a second model in the Codex catalog");
    const next = await completeAgentText(
      "codex",
      { ...connected, model: selected },
      "Second prompt",
      AbortSignal.timeout(30_000),
    );
    assert.equal(next, "Draft revision");
    account.verify();
    assert.equal(model.requests.length, 2);
    const second = model.requests[1];
    assert.deepEqual(second.tools, []);
    assert.notEqual(second.model, request.model);
    const nextBody = JSON.stringify(second.input);
    assert(nextBody.includes("Second prompt") && !nextBody.includes("local.txt") && !nextBody.includes(data));
    assert(!readdirSync(profile, { recursive: true, encoding: "utf8" }).some((path) => path.endsWith(".jsonl")));
    console.log(
      "Codex generated from image and text on separate models with one request each and no tools or transcript.",
    );
  } finally {
    proxy.close();
    await account.close();
  }
}

async function images(root: string, cwd: string) {
  const agent = nativeAgent("codex", cwd);
  assert(agent);
  const launch = agent.launch(cwd);
  launch.env.PRAGMA_FIXTURE = "pragma-test";
  launch.env.CODEX_CONFIG = JSON.stringify({ ...config, ...JSON.parse(launch.env.CODEX_CONFIG) });
  const png = await sharp({ create: { width: 10, height: 10, channels: 3, background: "blue" } })
    .png()
    .toBuffer();
  const data = png.toString("base64");
  const model = await mockCodex(port);
  try {
    await verifyCodexReview("codex", root, true, model, async (host, input, signal) => {
      const images = await agentSnapshots([{ name: "private.png", data }], signal);
      return runAcpTurn(root, host, launch, { ...input, images }, signal, "codex");
    });
    const body = JSON.stringify(model.requests[0].input);
    assert(body.includes("@image_1"));
    assert(body.includes(`"image_url":"data:image/png;base64,${data}"`));
    assert(!body.includes("private.png"));
    console.log("Codex received an inline PNG and editor context without an attachment path.");
  } finally {
    await model.close();
  }
}

await isolatedAcpTest("codex", async (root, start, prefix, sockets) => {
  if (basename(prefix) === "--generation") {
    if (start) await generation(sockets);
    return;
  }
  if (basename(prefix) === "--images") {
    if (start) await images(root, sockets);
    return;
  }
  const runtime = acpRuntime(
    prefix,
    "codex",
    {
      CODEX_PATH: "/bin/codex",
      CODEX_HOME: "/home/agent",
      CODEX_CONFIG: JSON.stringify(config),
      PRAGMA_FIXTURE: "pragma-test",
      INITIAL_AGENT_MODE: "read-only",
      NO_BROWSER: "1",
    },
    port,
  );
  runtime.preflight(root);
  const model = await mockCodex(join(sockets, "messages.sock"));
  try {
    await verifyCodexReview("codex", root, start, model, (host, input, signal) =>
      runAcpTurn(
        root,
        host,
        async () => runtime.launch(await host.agentHome(input.thread, "codex"), sockets),
        input,
        signal,
        "codex",
      ),
    );
  } finally {
    await model.close();
  }
});
