import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type {
  BacklinksResponse,
  SpaceSearchResponse,
  TextFileResponse,
  ThreadReviewResponse,
  ThreadSummary,
} from "../../src/protocol/api.ts";
import { serializeTableFile } from "../../src/protocol/tableHtml.ts";
import { createSpaceApiRoutes, type SpaceApp } from "../../src/server/routes.ts";

export const multiFileThread = "c".repeat(32);
const table = "Cast.table.html";
const scene = "Scene.fountain";
const note = "Outline.md";
const paths = [table, scene, note];
const manual = "Mira leaves first.";
const outside = "\nRevision from another editor.";

function documents(name: string, suffix = ""): Record<string, string> {
  return {
    [table]: serializeTableFile({
      version: "1.0",
      columns: [{ id: "person", label: "Name", type: "text" }],
      rows: [{ id: "lead", values: { person: name } }],
    }),
    [scene]: `INT. ROOM - NIGHT\n\n${name} leaves.`,
    [note]: `[[${name}]] walks home.${suffix}`,
  };
}

async function get<T>(app: SpaceApp, path: string): Promise<T> {
  const response = await app.request(`/api/${path}`);
  assert.equal(response.status, 200, path);
  return response.json();
}

async function checkIndex(app: SpaceApp, name: string) {
  for (const query of ["Mara", "Mira"]) {
    const search = await get<SpaceSearchResponse>(app, `space/search?q=${query}`);
    // The two link targets match by filename. The other thread's note
    // also contains the name, independently of this review.
    const hits = search.files.filter((entry) => entry.matches.length && paths.includes(entry.path));
    assert.deepEqual(hits.map((entry) => entry.path).sort(), query === name ? paths.toSorted() : []);
    if (query === name)
      assert.deepEqual(hits.find((entry) => entry.path === table)?.matches, [{ label: "Name", text: name }]);
    const links = await get<BacklinksResponse>(app, `file/backlinks?path=${query}.md`);
    assert.deepEqual(
      links.backlinks.map((link) => link.path),
      query === name ? [note] : [],
    );
  }
}

// The ACP tests run each phase in a fresh process. A separate thread's
// pending note must survive both decisions in this thread.
export async function verifyMultiFileReview(
  root: string,
  start: boolean,
  app: SpaceApp,
  otherId: string,
  run: (
    paths: readonly string[],
    viewing: boolean,
    submit: (agent?: ThreadSummary["agent"]) => Promise<void>,
  ) => Promise<void>,
) {
  const kept = createSpaceApiRoutes(root, undefined, { ownMachine: true });
  const review = (id = multiFileThread) => get<ThreadReviewResponse>(app, `threads/review?id=${id}`);
  const other = await review(otherId);
  assert.equal(other.changes.length, 1);
  const [{ path: file }] = other.changes;
  const disk = (path: string) => readFileSync(join(root, path), "utf8");
  const write = (path: string, content: string) => writeFileSync(join(root, path), content);
  const send = (path: string, body: object, method = "POST") =>
    app.request(`/api/${path}`, {
      method,
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(45_000),
    });
  async function save(path: string, content: string) {
    const url = `file?path=${path}`;
    const { revision } = await get<TextFileResponse>(app, url);
    assert.equal((await send(url, { content, baseRevision: revision }, "PUT")).status, 200);
  }
  async function turn(mode: "suggesting" | "viewing") {
    const viewing = mode === "viewing";
    const message = viewing
      ? "Read the three working files again."
      : "Rename Mara to Mira in the cast, scene and outline.";
    await run(paths, viewing, async (agent) => {
      const response = await send("chat", { agent, thread: multiFileThread, scope: "", message, mode });
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { reply: viewing ? "Confirmed." : "Ready for review." });
    });
  }
  async function decide({ id, setId, version }: ThreadReviewResponse, action: "keep" | "discard", status = 204) {
    const response = await send("threads/review", { id, setId, version, action, outside: [] });
    assert.equal(response.status, status);
  }
  function checkDisk(expected: Record<string, string>) {
    for (const path of paths) assert.equal(disk(path), expected[path], path);
    assert.equal(disk(file), "Mara");
    assert.equal(disk("Budget.md"), "20");
  }
  async function checkReview(suffix: string, edited: boolean) {
    const current = await review();
    const before = documents("Mara", suffix);
    const after = documents("Mira", suffix);
    assert.deepEqual(current.changes.map((change) => change.path).toSorted(), paths.toSorted());
    for (const path of paths) {
      const changed = edited && path === scene;
      assert.deepEqual(
        current.changes.find((item) => item.path === path),
        {
          path,
          kind: "edit",
          before: before[path],
          after: changed ? manual : after[path],
          actors: changed ? ["assistant", "user"] : ["assistant"],
        },
      );
    }
    return current;
  }

  if (start) {
    for (const [path, content] of Object.entries(documents("Mara"))) write(path, content);
    for (const target of ["Mara.md", "Mira.md"]) write(target, "Cast notes");
    write("Budget.md", "10");
    await checkIndex(app, "Mara");
    await turn("suggesting");
    const stale = await checkReview("", false);
    await save(scene, manual);
    await save("Budget.md", "20");
    await decide(stale, "keep", 409);
  }
  const pending = await checkReview("", true);
  checkDisk(documents("Mara"));
  await checkIndex(app, "Mira");
  await checkIndex(kept, "Mara");
  assert.deepEqual(await review(otherId), other);
  if (start) return;

  await turn("viewing");
  assert.deepEqual(await review(), pending);
  const external = documents("Mara", outside);
  write(note, external[note]);
  await decide(pending, "keep", 409);
  checkDisk(external);
  await decide(pending, "discard");
  checkDisk(external);
  await checkIndex(app, "Mara");
  const discarded = await review();
  assert.deepEqual(discarded.changes, []);
  assert.equal(discarded.recovered.length, 1);
  const [{ revision, path, text }] = discarded.recovered;
  assert.equal(path, scene);
  assert.equal(text, manual);
  const download = (id: string) => app.request(`/api/threads/recovery?id=${id}&revision=${revision}`);
  assert.equal((await download(otherId)).status, 404);
  assert.equal(await (await download(multiFileThread)).text(), manual);
  assert.deepEqual(await review(otherId), other);

  await turn("suggesting");
  const fresh = await checkReview(outside, false);
  assert.notEqual(fresh.setId, pending.setId);
  await decide(fresh, "keep");
  checkDisk(documents("Mira", outside));
  await checkIndex(kept, "Mira");
  await checkIndex(app, "Mira");
  assert.deepEqual(await review(), discarded);
  assert.deepEqual(await review(otherId), other);
}
