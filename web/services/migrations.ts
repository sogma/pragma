import type { MigrationReport } from "../../src/protocol/api.ts";
import { takeMigrations } from "../core/apiClient.ts";
import type { ModelConsole } from "./modelConsole.ts";
import type { Setting } from "./settings.ts";

export async function tell(
  showConsole: Pick<Setting<boolean>, "set">,
  modelConsole: Pick<ModelConsole, "logEntry">,
): Promise<void> {
  const { reports } = await takeMigrations().catch(() => ({ reports: [] }));
  // Open before logging so the Console can scroll. Unresolved files alone
  // would reopen it at every start.
  if (reports.some(({ converted }) => converted.length)) showConsole.set(true);
  for (const report of reports) logReport(modelConsole, report);
}

function logReport(modelConsole: Pick<ModelConsole, "logEntry">, report: MigrationReport): void {
  const { singular, plural, converted, unkept, left } = report;
  const count = (n: number) => `${n} ${n === 1 ? singular : plural}`;
  const log = (level: "success" | "warn", label: string, lines: readonly string[]) =>
    modelConsole.logEntry(level, report.label, label, lines.join("\n"));
  if (left.length) {
    const problems = left.map(({ path, reason }) => `${path} — ${reason}`);
    log("warn", `Couldn't migrate ${count(left.length)}`, problems);
  }
  if (!converted.length) return;
  const missing = new Set(unkept);
  const kept = converted.filter((path) => !missing.has(path));
  log("success", `Migrated ${count(converted.length)}`, [
    ...kept,
    ...(kept.length ? ["", "History keeps the earlier versions for up to 7 days."] : []),
    ...(kept.length && unkept.length ? [""] : []),
    ...(unkept.length ? ["History has no earlier version of:", ...unkept] : []),
  ]);
}
