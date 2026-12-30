import type { MigrationReport } from "../../src/protocol/api.ts";
import type { SetupNeed } from "../../src/protocol/setupNeed.ts";
import { takeMigrations } from "../core/apiClient.ts";
import type { ModelConsole } from "./modelConsole.ts";
import type { Setting } from "./settings.ts";

export async function tell(
  showConsole: Pick<Setting<boolean>, "set">,
  modelConsole: Pick<ModelConsole, "logEntry">,
): Promise<void> {
  const { reports } = await takeMigrations().catch(() => ({ reports: [] }));
  // Open before logging so the Console can scroll. Pending files alone
  // would reopen it at every start.
  if (reports.some(({ converted }) => converted.length)) showConsole.set(true);
  for (const report of reports) logReport(modelConsole, report);
}

function logReport(modelConsole: Pick<ModelConsole, "logEntry">, report: MigrationReport): void {
  const { singular, plural, lastVersion, converted, unkept, left, waiting } = report;
  const count = (n: number) => `${n} ${n === 1 ? singular : plural}`;
  const log = (level: "info" | "warn", label: string, lines: readonly string[], need?: SetupNeed) =>
    modelConsole.logEntry(level, report.label, label, lines.join("\n"), need);
  if (left.length) {
    const problems = left.map(({ path, reason }) => `${path} — ${reason}`);
    log("warn", `${count(left.length)} couldn't be updated to the new format`, problems);
  }
  if (waiting.length) {
    const label = `${count(waiting.length)} ${waiting.length === 1 ? "is" : "are"} in an older format`;
    const how = [
      `Older ${plural} open read-only. To update them, turn on Automatic file migration and reopen the space.`,
    ];
    if (lastVersion) how.push(`Pragma ${lastVersion} is the last version that can migrate these ${plural}.`);
    log("info", label, [...how, ...waiting], { kind: "olderFiles" });
  }
  if (!converted.length) return;
  const missing = new Set(unkept);
  const kept = converted.filter((path) => !missing.has(path));
  log("info", `Updated ${count(converted.length)} to the new format`, [
    ...(kept.length ? ["History keeps the earlier versions for up to 7 days.", ...kept] : []),
    ...(unkept.length ? ["History has no earlier version of:", ...unkept] : []),
  ]);
}
