import type { MigrationReport } from "../../protocol/api.ts";
import { canvasMigration } from "./canvas-0.5.ts";
import { type FileMigration, runMigrations } from "./runner.ts";

export const migrations: readonly FileMigration[] = [
  canvasMigration, // TODO(0.7.3): remove with its import.
];

// A window can switch away before collecting its reports. Keep the writes
// for its return, but report only the latest scan's unresolved files.
const untold = new Map<string, MigrationReport[]>();

export async function startMigrations(root: string): Promise<void> {
  const reports = await runMigrations(root, migrations);
  const prior = untold.get(root);
  if (!reports.length && !prior) return;
  const pending: MigrationReport[] = [];
  for (const { id } of migrations) {
    const report = reports.find((item) => item.id === id);
    const previous = prior?.find((item) => item.id === id);
    if (!report) {
      if (previous?.converted.length) pending.push({ ...previous, left: [] });
      continue;
    }
    const count = report.converted.length;
    if (count) console.log(`Updated ${count} ${count === 1 ? report.singular : report.plural} to the new format`);
    if (previous?.converted.length) {
      report.converted = [...new Set([...previous.converted, ...report.converted])];
      report.unkept = [...new Set([...previous.unkept, ...report.unkept])];
    }
    pending.push(report);
  }
  if (pending.length) untold.set(root, pending);
  else untold.delete(root);
}

export function takeMigrationReports(root: string): MigrationReport[] {
  const reports = untold.get(root) ?? [];
  untold.delete(root);
  return reports;
}
