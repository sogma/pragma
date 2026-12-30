import path from "node:path";
import { parseArgs } from "node:util";
import { convertsOlderFiles, findSpaceId, keepsHistory, loadGlobalConfig } from "../../../src/config/loadConfig.ts";
import { contentFiles } from "../../../src/server/contentFiles.ts";
import { readCompletedMigrations } from "../../../src/server/migrationStore.ts";
import { migrations } from "../../../src/server/migrations/index.ts";
import { resolveWithinSpace } from "../../../src/server/rootedFiles.ts";
import { walkSpace } from "../../../src/server/spaceWalk.ts";

const { positionals, values } = parseArgs({ options: { "if-enabled": { type: "boolean" } }, allowPositionals: true });
if (positionals.length > 1) throw new Error("Expected at most one space path.");
const config = loadGlobalConfig();
const selected = positionals[0] ?? config.spacePath;
if (!selected) throw new Error("Pass a space path or select a space in Pragma.");
const root = path.resolve(selected);
const spaceId = findSpaceId(config, root);
const enabled = convertsOlderFiles(config);
const summary = {
  root,
  mode: values["if-enabled"] ? "if-enabled" : "next-open",
  registered: !!spaceId,
  automaticMigration: enabled,
  history: keepsHistory(config),
};

async function preview() {
  if (!migrations.length) return { skipped: "No active migrations" };
  if (!enabled && !values["if-enabled"]) return { skipped: "Automatic file migration is off" };
  const completed = spaceId ? readCompletedMigrations(spaceId) : [];
  const pending = migrations.filter(({ id }) => !completed.includes(id));
  if (!pending.length) return { skipped: "All active migrations completed" };

  const { files, folders } = await walkSpace(root, "fail");
  files.sort();
  // Later steps see earlier outputs, but the space and History stay untouched.
  const updates = new Map();
  const steps = [];
  for (const step of pending) {
    const report = { id: step.id, unchanged: 0, wouldUpdate: [], left: [] };
    steps.push(report);
    for (const name of files) {
      if (!step.matches(name)) continue;
      try {
        const text = updates.get(name) ?? (await contentFiles.readText(resolveWithinSpace(root, name)));
        const result = step.migrate(text);
        if (result.kind === "unsupported") report.left.push({ path: name, reason: result.reason });
        else if (result.kind === "updated" && result.content !== text) {
          updates.set(name, result.content);
          report.wouldUpdate.push(name);
        } else report.unchanged++;
      } catch {
        report.left.push({ path: name, reason: "Could not read or process this file." });
      }
    }
    if (report.left.length) break;
  }
  return {
    files: files.length,
    folders: folders.length,
    wouldUpdate: updates.size,
    steps,
    blocked: pending.slice(steps.length).map(({ id }) => id),
  };
}

const start = performance.now();
const result = await preview();
console.log(JSON.stringify({ ...summary, ...result, elapsedMs: Math.round(performance.now() - start) }, null, 2));
