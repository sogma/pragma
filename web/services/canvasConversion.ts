// TODO(0.7.3): remove with src/server/canvasConversion.ts.
// Lists the canvases converted as the space opened in the Console, which opens
// for them: they are files the user didn't touch. Those left alone don't open
// it, or it would open at every start.
import type { CanvasConversionResponse } from "../../src/protocol/api.ts";
import type { SetupNeed } from "../../src/protocol/setupNeed.ts";
import { takeCanvasConversion } from "../core/apiClient.ts";
import type { ModelConsole } from "./modelConsole.ts";
import type { Setting } from "./settings.ts";

const count = (paths: readonly string[]) => `${paths.length} ${paths.length === 1 ? "canvas" : "canvases"}`;
const NONE: CanvasConversionResponse = { converted: [], unkept: [], left: [], waiting: [] };

export async function tell(
  showConsole: Pick<Setting<boolean>, "set">,
  modelConsole: Pick<ModelConsole, "logEntry">,
): Promise<void> {
  const { converted, unkept, left, waiting } = await takeCanvasConversion().catch(() => NONE);
  const log = (level: "info" | "warn", label: string, lines: readonly string[], need?: SetupNeed) =>
    modelConsole.logEntry(level, "Canvas", label, lines.join("\n"), need);
  // Opened first, since a hidden Console can't scroll to what is written.
  if (converted.length) showConsole.set(true);
  if (left.length) log("warn", `${count(left)} couldn't be updated to the new format`, left);
  if (waiting.length) {
    const label = `${count(waiting)} ${waiting.length === 1 ? "is" : "are"} in an older format`;
    const how = [
      "Older canvases open read-only. To update them, turn on Automatic file migration and reopen the space.",
      "Pragma 0.7.2 is the last version that can migrate these canvases.",
    ];
    log("info", label, [...how, ...waiting], { kind: "olderFiles" });
  }
  if (!converted.length) return;
  const kept = converted.filter((path) => !unkept.includes(path));
  log("info", `Updated ${count(converted)} to the new format`, [
    ...(kept.length ? ["History keeps the earlier versions for up to 7 days.", ...kept] : []),
    ...(unkept.length ? ["History has no earlier version of:", ...unkept] : []),
  ]);
}
