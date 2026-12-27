import assert from "node:assert/strict";
import { type Dirent, readdirSync, readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import type { ThreadReviewResponse } from "../../src/protocol/api.ts";
import type { SpaceApp } from "../../src/server/routes.ts";
import { threadStore } from "../../src/server/threadStore.ts";
import type { EditorSandbox } from "../../src/server/workArea/editorSandbox.ts";

export const thread = "a".repeat(32);
export const file = "Draft.md";

export function expectedPragmaTools(writable: boolean) {
  const tools = ["list_space_files", "read_space_file", "search_space_passages", "read_pragma_spec"];
  if (writable) tools.push("propose_create_document", "propose_edits", "propose_edit_file");
  return tools.map((key) => `mcp__pragma__${key}`).sort();
}

/** Whether a CLI's profile holds a session's transcript. A CLI on its way out
 * may still be removing its lock folders, so one of those can be gone by the
 * time it is read. Any other folder that vanishes is an error. */
export function hasTranscript(dir: string): boolean {
  let entries: Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT" && dir.endsWith(".lock")) return false;
    throw error;
  }
  return entries.some((entry) =>
    entry.isDirectory() ? hasTranscript(join(dir, entry.name)) : entry.name.endsWith(".jsonl"),
  );
}

// Both agents must leave the editor in the same state. The second process
// checks the user's revision, then loses the agent session before Keep.
export async function verifyAcpReview(
  cli: "claude" | "codex" | "codex-account",
  root: string,
  start: boolean,
  host: EditorSandbox,
  app: SpaceApp,
  missingSession: () => Promise<void>,
) {
  const disk = join(root, file);
  const events = await threadStore().read(host.spaceId, thread);
  const agent = events?.find((event) => event.type === "created")?.agent;
  if (cli === "codex-account") assert.match(agent ?? "", /^codex-account:[0-9a-f]{64}$/);
  else assert.equal(agent, cli === "claude" ? "claude-code" : "codex");
  assert.equal(events?.filter((event) => event.type === "agentSession").length, 1);
  const response = await app.request(`/api/threads/review?id=${thread}`);
  assert.equal(response.status, 200);
  const review: ThreadReviewResponse = await response.json();
  assert.deepEqual(review.changes, [
    {
      path: file,
      kind: "edit",
      before: "Mara",
      after: start ? "Mira" : "Mira by hand",
      actors: start ? ["assistant"] : ["assistant", "user"],
    },
  ]);
  assert.equal(readFileSync(disk, "utf8"), "Mara");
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
    console.log("The agent staged an edit and the editor saved a manual revision.");
    return;
  }
  const home = await host.agentHome(thread, cli === "claude" ? "claude" : "codex");
  renameSync(home, `${home}.offline`);
  await missingSession();
  assert.deepEqual(await host.review(thread), review);
  console.log("A missing session stopped the next prompt and preserved the review.");
  const keep = await app.request("/api/threads/review", {
    method: "POST",
    headers,
    body: JSON.stringify({ id: thread, action: "keep", setId: review.setId, version: review.version, outside: [] }),
  });
  assert.equal(keep.status, 204);
  assert.equal(readFileSync(disk, "utf8"), "Mira by hand");
  assert.equal((await host.review(thread)).changes.length, 0);
  console.log("A fresh host and agent reopened the session read-only. Keep wrote the reviewed text.");
}
