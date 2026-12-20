import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadGlobalConfig, rememberSpace, saveGlobalConfig } from "../src/config/loadConfig.ts";
import { chatStore } from "../src/server/chatStore.ts";
import { createSpaceApiRoutes } from "../src/server/routes.ts";
import { runClaudeTurn } from "../src/server/workArea/claudeTurn.ts";
import { createEditorSandbox } from "../src/server/workArea/editorSandbox.ts";
import { isolatedClaudeTest } from "./support/claudeIsolation.ts";
import { mockAnthropic } from "./support/claudeModel.ts";

const chat = "a".repeat(32);
const file = "Draft.md";
await isolatedClaudeTest(async (root, start, launch) => {
  const disk = join(root, file);
  if (start) {
    saveGlobalConfig(rememberSpace(loadGlobalConfig(), root));
    writeFileSync(disk, "Mara");
  }
  const host = createEditorSandbox(root);
  assert(host);
  const model = await mockAnthropic();
  try {
    const { reply } = await runClaudeTurn(
      root,
      host,
      launch(model.url),
      {
        chat,
        scope: "",
        message: start ? "Replace Mara with Mira in Draft.md through the Pragma tools." : "VERIFY_AGAIN",
        mode: start ? "suggesting" : "viewing",
      },
      new AbortController().signal,
    );
    assert.equal(reply, start ? "Ready for review." : "Confirmed.");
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
    const app = createSpaceApiRoutes(root, undefined, { editorSandbox: true, ownMachine: true });
    const headers = { "content-type": "application/json" };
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
      await assert.rejects(
        runClaudeTurn(
          root,
          host,
          launch(model.url, true),
          { chat, scope: "", message: "Do not replay." },
          new AbortController().signal,
        ),
        /reload/,
      );
      assert.equal(model.requests.length, received);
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
