import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import sharp from "sharp";
import { createClaudeCodeHost, runClaudeTrial } from "../src/cli/claudeCode.ts";
import { nativeAgent } from "../src/cli/nativeAgent.ts";
import { globalConfigDir, loadGlobalConfig, rememberSpace, saveGlobalConfig } from "../src/config/loadConfig.ts";
import type { ChatTurnProgress, SpaceChangesResponse } from "../src/protocol/api.ts";
import { parseSelectedRange } from "../src/protocol/selectedRange.ts";
import { createSpaceApiRoutes } from "../src/server/routes.ts";
import { completeAgentText } from "../src/server/workArea/acpAdapter.ts";
import { runAcpTurn } from "../src/server/workArea/acpTurn.ts";
import { agentSnapshots } from "../src/server/workArea/agentImages.ts";
import { createEditorSandbox } from "../src/server/workArea/editorSandbox.ts";
import { checkTrialConsent, exitHost, hostExit, isolatedAcpTest } from "./support/acpIsolation.ts";
import { expectedPragmaTools, file, hasTranscript, thread, verifyAcpReview } from "./support/acpReview.ts";
import { mockAnthropic, mockClaudeSubscription } from "./support/claudeModel.ts";
import { verifyHostExit, verifyInterruptedReview } from "./support/interruptedReview.ts";
import { verifyMultiFileReview } from "./support/multiFileReview.ts";

function snapshot(dir: string) {
  const files = new Map<string, string>();
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    const path = join(entry.parentPath, entry.name);
    files.set(path, entry.isFile() ? createHash("sha256").update(readFileSync(path)).digest("hex") : "directory");
  }
  return files;
}

type Subscription = Awaited<ReturnType<typeof mockClaudeSubscription>>;

function nativeLaunch(cwd: string, profile: string, account: Subscription) {
  mkdirSync(cwd, { mode: 0o700 });
  const agent = nativeAgent("claude", cwd);
  assert(agent);
  const launch = agent.launch(cwd, import.meta.resolve("@anthropic-ai/claude-agent-sdk"));
  Object.assign(launch.env, {
    CLAUDE_CONFIG_DIR: profile,
    ANTHROPIC_BASE_URL: account.url,
    NODE_EXTRA_CA_CERTS: account.ca,
  });
  return { ...launch, account: { id: "1".repeat(64), matches: async () => true } };
}

/** The CLI can open a file that a message only names, and Pragma's privacy rules
 * never see it. So check what leaves for the model, not the options sent. */
async function checkUnopened(
  model: Pick<Subscription, "requests" | "plain" | "prepare">,
  source: string,
  paths: string[],
  marker: string,
  turn: () => Promise<unknown>,
) {
  const seen = [model.requests.length, model.plain.length];
  model.prepare([]);
  await turn();
  const bodies = [...model.requests.slice(seen[0]), ...model.plain.slice(seen[1])].map(({ body }) => body);
  const reached = paths.every((path) => bodies.some((body) => body.includes(`@${path}`)));
  assert(reached, `The model never saw ${source}`);
  assert(!bodies.some((body) => body.includes(marker)), `The CLI opened a file named in ${source}`);
  return bodies;
}

async function fileMentions(root: string, profile: string, account: Subscription) {
  const launch = nativeLaunch(join(dirname(profile), "mentions"), profile, account);
  const host = createEditorSandbox(root);
  assert(host);
  const marker = "Unopened file marker";
  const hidden = join(root, "Hidden.md");
  const outside = join(dirname(profile), "mentioned.txt");
  writeFileSync(hidden, `---\nvisibility: private\n---\n${marker}`);
  writeFileSync(outside, marker);
  // Words must follow each path. Where one ends the selection, the CLI takes the
  // closing quote marks for part of its name and opens nothing.
  const line = `Compare @${hidden} with @${outside} in full.`;
  writeFileSync(join(root, "Mentions.md"), line);
  const selection = parseSelectedRange(`1:1-1:${line.length + 1}`);
  const cases = [
    { source: "a typed message", message: line },
    { source: "a selected line", message: "What does this say?", editor: { focused: "Mentions.md", selection } },
    { source: "a slash command", message: `/review ${line}` },
  ];
  for (const [i, { source, message, editor }] of cases.entries()) {
    const input = { thread: String(i + 1).repeat(32), scope: "", message, mode: "viewing" as const, editor };
    for (const session of ["new", "resumed"]) {
      const signal = AbortSignal.timeout(30_000);
      const bodies = await checkUnopened(account, `${source}, ${session} thread`, [hidden, outside], marker, () =>
        runAcpTurn(root, host, launch, input, signal, "claude-subscription"),
      );
      // A command that ran sends its own instructions in place of the typed line.
      const asText = bodies.some((body) => body.includes(JSON.stringify(message)));
      if (message.startsWith("/")) assert(!asText, "The slash command was sent as text");
    }
  }
  account.verify();
  console.log("Claude opened no file named in a message, a selection or a command, on new and resumed threads.");
}

async function generation(root: string, profile: string, account: Subscription) {
  const cwd = join(dirname(profile), "generation");
  const launch = nativeLaunch(cwd, profile, account);
  const outside = join(dirname(profile), "outside.txt");
  const png = await sharp({ create: { width: 10, height: 10, channels: 3, background: "blue" } })
    .png()
    .toBuffer();
  const data = png.toString("base64");
  const marker = "Private file marker";
  for (const path of [
    outside,
    join(cwd, "local.txt"),
    join(cwd, "image_1"),
    join(cwd, "CLAUDE.md"),
    join(profile, "CLAUDE.md"),
  ])
    writeFileSync(path, marker);
  const reply = await completeAgentText(
    "claude-subscription",
    launch,
    `Return the following text verbatim. @local.txt @${outside}`,
    AbortSignal.timeout(30_000),
    [{ label: "@image_1", mediaType: "image/png", data }],
  );
  assert.equal(reply, "Draft revision");
  account.verify();
  assert.equal(account.requests.length, 0);
  assert.equal(account.plain.length, 1, "A disposable turn must not generate a title");
  const { tools, body } = account.plain[0];
  assert.deepEqual(tools, []);
  const content = JSON.parse(body).messages.flatMap((message: { content: unknown }) => message.content);
  assert.deepEqual(
    content.filter((block: { type: string }) => block.type === "image"),
    [{ type: "image", source: { type: "base64", media_type: "image/png", data } }],
  );
  assert(body.includes("@image_1"));
  assert(body.includes(`@local.txt @${outside}`));
  assert(!body.includes(marker), "The CLI expanded file mentions or added local instructions");
  assert(!hasTranscript(profile));
  console.log("Claude received one inline image in one request without tools, local attachments or a transcript.");

  const host = createEditorSandbox(root);
  assert(host);
  const signal = AbortSignal.timeout(30_000);
  const images = await agentSnapshots([{ name: "private.png", data }], signal);
  const result = await runAcpTurn(
    root,
    host,
    launch,
    {
      thread,
      scope: "",
      message: "Compare @image_1 to my selection.",
      images,
      mode: "viewing",
      editor: { focused: file },
    },
    signal,
    "claude-subscription",
  );
  account.verify();
  assert.equal(result.reply, "Confirmed.");
  const request = account.requests[0];
  assert.deepEqual(request.tools.toSorted(), expectedPragmaTools(false));
  const sent = JSON.stringify(request.messages);
  assert(sent.includes(data) && sent.includes("@image_1") && sent.includes(file));
  assert(!sent.includes("private.png") && !sent.includes(marker));
  console.log("Claude thread received the image with editor context and retained read-only tools.");
}

async function trial(root: string, prefix: string, profile: string, accessToken: string) {
  const account = await mockClaudeSubscription(join(dirname(root), "test-tls"), accessToken);
  try {
    const before = [snapshot(globalConfigDir()), snapshot(root)];
    checkTrialConsent("claude", prefix, profile);
    await runClaudeTrial(prefix, profile, AbortSignal.timeout(30_000), account.transport);
    account.verify();
    assert.deepEqual([snapshot(globalConfigDir()), snapshot(root)], before);
    assert.deepEqual(
      account.calls.map((call) => call.name),
      ["mcp__pragma__read_space_file", "mcp__pragma__propose_edit_file"],
    );
    assert.equal(account.results.length, 2);
    assert(account.results.every((result) => !result.is_error));
    const match = /Mara ([0-9a-f-]{36})/.exec(JSON.stringify(account.results[0].content));
    assert(match, "Expected the marked synthetic note");
    assert.deepEqual(account.calls[0].input, { path: file });
    assert.deepEqual(account.calls[1].input, { path: file, newContent: `Mira ${match[1]}` });
    assert.match(JSON.stringify(account.results[1].content), /Staged/);
    console.log("The one-turn Claude subscription trial staged the marked edit without touching the space.");
  } finally {
    await account.close();
  }
}

async function exercise(root: string, start: boolean, prefix: string, _sockets: string, variant: string) {
  if (variant === "generation" && !start) return;
  const disk = join(root, file);
  if (start) {
    saveGlobalConfig(
      rememberSpace({ ...loadGlobalConfig(), modelProviders: [{ id: "test", kind: "anthropic" }] }, root),
    );
    writeFileSync(disk, "Mara");
  }
  const host = createEditorSandbox(root);
  assert(host);
  const model = await mockAnthropic();
  try {
    let probes = 0;
    const snapshots: ChatTurnProgress[][] = [];
    const send: typeof fetch = async (url, init) => {
      const endpoint = new URL(String(url));
      assert.equal(endpoint.origin, "https://api.anthropic.com");
      assert.equal(init?.redirect, "error");
      assert.equal(new Headers(init.headers).get("x-api-key"), "host-only-test-key");
      if (init.method === "GET") {
        assert.equal(endpoint.pathname + endpoint.search, "/v1/models?limit=1");
        probes++;
        return Response.json({ data: [] });
      }
      assert.equal(init.method, "POST");
      assert.equal(String(init.body).includes("host-only-test-key"), false);
      if (endpoint.pathname === "/v1/messages") snapshots.push(await turns());
      return fetch(model.url + endpoint.pathname, init);
    };
    const config = loadGlobalConfig();
    if (start && variant !== hostExit) {
      const profile = join(dirname(root), "profile");
      const login = join(profile, ".credentials.json");
      mkdirSync(profile, { mode: 0o700 });
      const claudeAiOauth = {
        accessToken: "offline-only",
        refreshToken: "offline-refresh",
        expiresAt: Date.now() + 3_600_000,
        scopes: ["user:profile", "user:inference"],
        subscriptionType: "max",
      };
      writeFileSync(login, JSON.stringify({ claudeAiOauth }), { mode: 0o600 });
      if (variant === "generation") {
        const subscription = await mockClaudeSubscription(join(dirname(root), "test-tls"), claudeAiOauth.accessToken);
        try {
          await generation(root, profile, subscription);
          await fileMentions(root, profile, subscription);
        } finally {
          await subscription.close();
        }
        return;
      }
      const account = await createClaudeCodeHost(root, prefix, { profile }, send);
      assert.equal(account.subscription, true);
      assert.equal(account.available(root, host), true);
      await trial(root, prefix, profile, claudeAiOauth.accessToken);
      renameSync(login, `${login}.offline`);
      await assert.rejects(runClaudeTrial(prefix, profile, AbortSignal.timeout(10_000)), /Sign in/);
      await assert.rejects(
        account.run(
          root,
          host,
          { thread: "b".repeat(32), scope: "", message: "Stop before sending." },
          new AbortController().signal,
        ),
        /Sign in/,
      );
      assert.equal(probes, 0);
      assert.equal(model.requests.length, 0);
      console.log("Claude recognized a synthetic subscription. Removing it stopped the turn without API fallback.");
    }
    saveGlobalConfig({
      ...config,
      modelProviders: [{ id: "test", kind: "anthropic", baseURL: "https://elsewhere.invalid" }],
    });
    await assert.rejects(createClaudeCodeHost(root, prefix, "test", send), /direct Anthropic/);
    assert.equal(probes, 0);
    saveGlobalConfig(config);
    const claudeCode = await createClaudeCodeHost(root, prefix, "test", send);
    assert.equal(probes, 1);
    assert.equal(claudeCode.available(root, host), true);
    assert.equal(claudeCode.available(join(root, "other"), host), false);
    saveGlobalConfig({ ...config, modelProviders: [] });
    assert.equal(claudeCode.available(root, host), false);
    saveGlobalConfig(config);
    const app = createSpaceApiRoutes(root, undefined, { editorSandbox: true, ownMachine: true, claudeCode });
    async function turns() {
      const response = await app.request("/api/space/changes");
      const body: SpaceChangesResponse = await response.json();
      assert(body.turns);
      return body.turns;
    }
    if (variant === hostExit) {
      await verifyHostExit(root, "claude-code", claudeCode, model, start ? exitHost : undefined);
      assert.equal(model.requests.length, 2);
      for (const request of model.requests) assert.deepEqual(request.tools.toSorted(), expectedPragmaTools(false));
      assert.match(JSON.stringify(model.results.at(-1)?.content), /Mira/);
      console.log("Claude reopened the original session after host exit. Keep saved only the first edit.");
      return;
    }
    const headers = { "content-type": "application/json" };
    const turn = (message: string) =>
      app.request("/api/chat", {
        method: "POST",
        headers,
        body: JSON.stringify({
          agent: "claude-code",
          thread,
          scope: "",
          message,
          editor: { focused: file, selection: start ? "1:1-1:5" : "1:1-1:13" },
          mode: start ? "suggesting" : "viewing",
        }),
      });
    const response = await turn(
      start ? "Replace my selection with Mira through the Pragma tools." : "Read this again.",
    );
    assert.equal(response.status, 200);
    const { reply } = await response.json();
    assert.equal(reply, start ? "Ready for review." : "Confirmed.");
    const turnId = snapshots[0][0].turn;
    const progress = { thread, turn: turnId, phase: "working", listed: 0, read: 0, staged: 0, written: 0 };
    const steps = [[progress], [{ ...progress, read: 1 }]];
    if (start) steps.push([{ ...progress, read: 1, staged: 1 }]);
    assert.deepEqual(snapshots, steps);
    assert.deepEqual(await turns(), []);
    const expected = expectedPragmaTools(start);
    assert(model.requests.length);
    const input = JSON.stringify(model.requests[0].messages);
    assert(input.includes(start ? "Draft.md:1:1-1:5" : "Draft.md:1:1-1:13"));
    assert(input.includes(start ? "Mara" : "Mira by hand"));
    for (const request of model.requests) assert.deepEqual(request.tools.toSorted(), expected);
    assert.equal(model.results.length, start ? 2 : 1);
    assert.match(JSON.stringify(model.results[0].content), start ? /Mara/ : /Mira by hand/);

    // This launch's sandbox holds none of the user's files. Name one of its own.
    const bridge = "/bridge.mjs";
    const named = {
      thread: "c".repeat(32),
      scope: "",
      message: `/review @${bridge} in full.`,
      mode: "viewing" as const,
    };
    await checkUnopened(model, "a sandboxed slash command", [bridge], "PRAGMA_MODEL_PORT", () =>
      claudeCode.run(root, host, named, AbortSignal.timeout(30_000)),
    );

    await verifyMultiFileReview(root, start, app, thread, async (paths, viewing, submit) => {
      const first = model.results.length;
      const before = model.requests.length;
      model.prepare(paths);
      await submit("claude-code");
      const results = model.results.slice(first);
      const calls = paths.flatMap((path) => {
        const read = [path, "mcp__pragma__read_space_file"];
        return viewing ? [read] : [read, [path, "mcp__pragma__propose_edit_file"]];
      });
      assert.deepEqual(
        results.map(({ path, name }) => [path, name]),
        calls,
      );
      assert(results.every((result) => !result.is_error));
      const requests = model.requests.slice(before);
      assert.equal(requests.length, calls.length + 1);
      for (const request of requests) assert.deepEqual(request.tools.toSorted(), expectedPragmaTools(!viewing));
      if (viewing) {
        const scene = results.find((result) => result.path === "Scene.fountain");
        assert.match(JSON.stringify(scene?.content), /Mira leaves first\./);
      }
      assert.deepEqual(await turns(), []);
    });
    console.log(
      start ? "Claude staged the three linked documents." : "Claude passed the multi-file review after restart.",
    );

    await verifyAcpReview("claude", root, start, host, app, async () => {
      const received = model.requests.length;
      const missing = await turn("Do not replay.");
      assert.equal(missing.status, 409);
      assert.match(await missing.text(), /reload/);
      assert.equal(model.requests.length, received);
      assert.deepEqual(await turns(), []);
    });
    const before = model.requests.length;
    await verifyInterruptedReview(root, start, "claude-code", claudeCode, model.prepare);
    if (!start) {
      const resumed = model.requests.slice(before);
      assert.equal(resumed.length, 4);
      for (const request of resumed) assert.deepEqual(request.tools.toSorted(), expectedPragmaTools(false));
      assert.match(JSON.stringify(model.results.at(-1)?.content), /Mira/);
    }
    console.log(start ? "Claude stopped both second writes." : "Claude resumed both interrupted reviews read-only.");
  } finally {
    await model.close();
  }
}

const variants = process.argv[2] === "--generation" ? ["generation"] : ["generation", "default", hostExit];
await isolatedAcpTest("claude", exercise, variants);
