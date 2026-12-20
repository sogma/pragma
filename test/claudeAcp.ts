import assert from "node:assert/strict";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createClaudeCodeHost } from "../src/cli/claudeCode.ts";
import { loadGlobalConfig, rememberSpace, saveGlobalConfig } from "../src/config/loadConfig.ts";
import type { ChatTurnProgress, SpaceChangesResponse } from "../src/protocol/api.ts";
import { chatStore } from "../src/server/chatStore.ts";
import { createSpaceApiRoutes } from "../src/server/routes.ts";
import { createEditorSandbox } from "../src/server/workArea/editorSandbox.ts";
import { isolatedClaudeTest } from "./support/claudeIsolation.ts";
import { mockAnthropic } from "./support/claudeModel.ts";

const chat = "a".repeat(32);
const file = "Draft.md";
await isolatedClaudeTest(async (root, start, prefix) => {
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
    if (start) {
      const profile = join(dirname(root), "profile");
      const login = join(profile, ".credentials.json");
      mkdirSync(profile, { mode: 0o700 });
      const claudeAiOauth = {
        accessToken: "offline-only",
        refreshToken: "offline-only",
        expiresAt: Date.now() + 3_600_000,
        scopes: ["user:profile", "user:inference"],
        subscriptionType: "max",
      };
      writeFileSync(login, JSON.stringify({ claudeAiOauth }), { mode: 0o600 });
      const account = await createClaudeCodeHost(root, prefix, { profile }, send);
      assert.equal(account.subscription, true);
      assert.equal(account.available(root, host), true);
      renameSync(login, `${login}.offline`);
      await assert.rejects(
        account.run(
          root,
          host,
          { chat: "b".repeat(32), scope: "", message: "Stop before sending." },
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
    const headers = { "content-type": "application/json" };
    const turn = (message: string) =>
      app.request("/api/chat", {
        method: "POST",
        headers,
        body: JSON.stringify({
          agent: "claude-code",
          chat,
          scope: "",
          message,
          mode: start ? "suggesting" : "viewing",
        }),
      });
    const response = await turn(
      start ? "Replace Mara with Mira in Draft.md through the Pragma tools." : "VERIFY_AGAIN",
    );
    assert.equal(response.status, 200);
    const { reply } = await response.json();
    assert.equal(reply, start ? "Ready for review." : "Confirmed.");
    const turnId = snapshots[0][0].turn;
    const progress = { chat, turn: turnId, phase: "working", listed: 0, read: 0, staged: 0 };
    const steps = [[progress], [{ ...progress, read: 1 }]];
    if (start) steps.push([{ ...progress, read: 1, staged: 1 }]);
    assert.deepEqual(snapshots, steps);
    assert.deepEqual(await turns(), []);
    const expected = ["list_space_files", "read_space_file"];
    if (start) expected.push("propose_create_document", "propose_edit_file");
    assert(model.requests.length);
    for (const request of model.requests)
      assert.deepEqual(request.tools.toSorted(), expected.map((key) => `mcp__pragma__${key}`).sort());
    assert.equal(model.results.length, start ? 2 : 1);
    assert.match(JSON.stringify(model.results[0].content), start ? /Mara/ : /Mira by hand/);
    const events = await chatStore().read(host.spaceId, chat);
    assert.equal(events?.filter((event) => event.type === "agentSession").length, 1);
    const review = await host.review(chat);
    assert.deepEqual(review.changes, [
      {
        path: file,
        kind: "edit",
        before: "Mara",
        after: start ? "Mira" : "Mira by hand",
        actors: start ? ["agent"] : ["agent", "user"],
      },
    ]);
    assert.equal(readFileSync(disk, "utf8"), "Mara");
    if (start) {
      const response = await app.request(`/api/file?path=${file}`);
      const { revision } = await response.json();
      const save = await app.request(`/api/file?path=${file}`, {
        method: "PUT",
        headers,
        body: JSON.stringify({ content: "Mira by hand", baseRevision: revision }),
      });
      assert.equal(save.status, 200);
      assert.equal(readFileSync(disk, "utf8"), "Mara");
      console.log("Claude Code staged an edit and the editor saved a manual revision.");
    } else {
      const received = model.requests.length;
      const home = await host.agentHome(chat);
      renameSync(home, `${home}.offline`);
      const missing = await turn("Do not replay.");
      assert.equal(missing.status, 409);
      assert.match(await missing.text(), /reload/);
      assert.equal(model.requests.length, received);
      assert.deepEqual(await turns(), []);
      assert.deepEqual(await host.review(chat), review);
      console.log("A missing Claude session stopped before the prompt and preserved the review.");
      const keep = await app.request("/api/chats/review", {
        method: "POST",
        headers,
        body: JSON.stringify({ id: chat, action: "keep", setId: review.setId, version: review.version }),
      });
      assert.equal(keep.status, 204);
      assert.equal(readFileSync(disk, "utf8"), "Mira by hand");
      assert.equal((await host.review(chat)).changes.length, 0);
      console.log("A fresh host and Claude process reopened the session read-only. Keep wrote the reviewed text.");
    }
  } finally {
    await model.close();
  }
});
