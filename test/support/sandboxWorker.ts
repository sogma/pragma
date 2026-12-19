import { once } from "node:events";
import { openSandboxBackend } from "../../src/server/workArea/sandboxBackend.ts";
import { type PendingSet, WorkAreaError } from "../../src/server/workArea/spaceFS.ts";
import type { Mutation, Review, ToolCall } from "../../src/server/workArea/stagingBackend.ts";

export type SandboxTask =
  | { action: "stage"; boundary: string; call: ToolCall; edits: readonly Mutation[] }
  | { action: "keep"; boundary: string; step: number; review: Review }
  | { action: "discard"; boundary: "decided"; review: Review }
  | { action: "race"; set: PendingSet; path: string; writer: string };

const task: SandboxTask = JSON.parse(process.argv[3]);
let armed = false;
let hits = 0;
const area = await openSandboxBackend({
  ...JSON.parse(process.argv[2]),
  onBoundary(name: string) {
    if (!armed || task.action === "race" || task.boundary !== name) return;
    // Bypass finally blocks and pending writes, leaving only durable state.
    if (++hits === (task.action === "keep" ? task.step : 1)) process.exit(0);
  },
});
armed = true;
const allow = () => undefined;

if (task.action === "stage" || task.action === "race") {
  const set = task.action === "stage" ? task.call.set : task.set;
  const resumed = area.begin(area.thread(set.threadId, set.sandboxId));
  if (resumed.setId !== set.setId) throw new Error("Lost the pending set");
}

if (task.action === "stage") {
  await area.stage(task.call, task.edits, allow);
} else if (task.action === "race") {
  const { writer, path, set } = task;
  const target = area.working(set.sandboxId).stat(path);
  if (!target) throw new Error("Missing test file");
  const start = once(process, "message");
  process.send?.(target.revision);
  await start;
  try {
    await area.stage(
      { set, turnId: "race", callId: writer },
      [{ kind: "replace", path, expected: target.revision, content: writer }],
      allow,
    );
  } catch (error) {
    if (!(error instanceof WorkAreaError && error.code === "conflict")) throw error;
    process.exitCode = 2;
  }
} else {
  await area.decide(task.review, task.action, allow);
}

if (task.action !== "race") throw new Error(`Never reached ${task.boundary}`);
