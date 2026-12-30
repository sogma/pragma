import { convertsOlderFiles, findSpaceId, loadGlobalConfig } from "../../config/loadConfig.ts";
import type { MigrationReport } from "../../protocol/api.ts";
import { contentFiles } from "../contentFiles.ts";
import { writeMigratedDocument } from "../history.ts";
import { migrationStore } from "../migrationStore.ts";
import { resolveWithinSpace } from "../rootedFiles.ts";
import { withFileLock } from "../spaceFiles.ts";
import { walkSpace } from "../spaceWalk.ts";

export type MigrationResult =
  { kind: "unchanged" } | { kind: "updated"; content: string } | { kind: "unsupported"; reason: string };

/** The id names a fixed transformation. A retry sees the files already
 * written by a partial pass, so migrating its own output must do nothing. */
export interface FileMigration {
  id: string;
  display?: Pick<MigrationReport, "label" | "singular" | "plural">;
  matches(path: string): boolean;
  migrate(content: string): MigrationResult;
}

async function applyToFile(root: string, path: string, migration: FileMigration, report: MigrationReport) {
  try {
    const file = resolveWithinSpace(root, path);
    await withFileLock(file, async () => {
      const content = await contentFiles.readText(file);
      const result = migration.migrate(content);
      if (result.kind === "unsupported") {
        report.left.push({ path, reason: result.reason });
        return;
      }
      if (result.kind === "unchanged" || result.content === content) return;
      const kept = await writeMigratedDocument(root, file, result.content);
      report.converted.push(path);
      if (kept === undefined) report.unkept.push(path);
    });
  } catch {
    report.left.push({ path, reason: "Pragma couldn't process this file." });
  }
}

export async function runMigrations(root: string, migrations: readonly FileMigration[]): Promise<MigrationReport[]> {
  const reports: MigrationReport[] = [];
  if (!migrations.length) return reports;
  try {
    const config = loadGlobalConfig();
    if (!convertsOlderFiles(config)) return reports;
    const spaceId = findSpaceId(config, root);
    let files: string[] | undefined;
    for (const migration of migrations) {
      let blocked = false;
      const run = async () => {
        // Another window may have disabled migration while we waited for the lock.
        if (!convertsOlderFiles(loadGlobalConfig())) {
          blocked = true;
          return false;
        }
        // Only pending work needs a listing. Share names across steps, but
        // read each file again since the previous step may have changed it.
        files ??= (await walkSpace(root, "fail")).files.sort();
        const report: MigrationReport = {
          id: migration.id,
          ...(migration.display ?? { label: "Migration", singular: "file", plural: "files" }),
          converted: [],
          unkept: [],
          left: [],
        };
        for (const path of files) {
          if (migration.matches(path)) await applyToFile(root, path, migration, report);
        }
        if (report.converted.length || report.left.length) reports.push(report);
        // A later step may need the output of this one.
        blocked = report.left.length > 0;
        return !blocked;
      };
      if (spaceId === undefined) await run();
      else await migrationStore().runIfPending(spaceId, migration.id, run);
      if (blocked) break;
    }
  } catch (error) {
    // Preserve reports of writes even if recording completion failed.
    console.warn("Couldn't finish file migrations", error);
  }
  return reports;
}
