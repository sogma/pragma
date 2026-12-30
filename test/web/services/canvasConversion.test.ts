// TODO(0.7.3): remove with src/server/canvasConversion.ts.
import { expect, it, vi } from "vitest";
import { tell } from "../../../web/services/canvasConversion.ts";

const take = vi.hoisted(() => vi.fn());
vi.mock("../../../web/core/apiClient.ts", () => ({ takeCanvasConversion: take }));

async function told(outcome: Partial<Record<"converted" | "unkept" | "left" | "waiting", string[]>>) {
  take.mockResolvedValue({ converted: [], unkept: [], left: [], waiting: [], ...outcome });
  const [set, logEntry] = [vi.fn(), vi.fn()];
  await tell({ set }, { logEntry });
  const logged = logEntry.mock.calls.map(([level, , label, content, need]) => [
    level,
    label,
    content.split("\n"),
    need,
  ]);
  return { opened: set.mock.calls.flat(), logged };
}
const [A, B] = ["a.canvas.html", "art/b.canvas.html"];
const KEPT = "History keeps the earlier versions for up to 7 days.";
const UNKEPT = "History has no earlier version of:";

it("lists the canvases it updated in the Console and opens it", async () => {
  expect(await told({})).toEqual({ opened: [], logged: [] });
  expect(await told({ converted: [A, B] })).toEqual({
    opened: [true],
    logged: [["info", "Updated 2 canvases to the new format", [KEPT, A, B], undefined]],
  });
});

it("speaks of History only for the canvases it kept", async () => {
  const lines = async (unkept: string[]) => (await told({ converted: [A, B], unkept })).logged[0][2];
  expect(await lines([B])).toEqual([KEPT, A, UNKEPT, B]);
  expect(await lines([A, B])).toEqual([UNKEPT, A, B]);
});

it("names the canvases left as they are without opening the Console", async () => {
  expect(await told({ left: [A] })).toEqual({
    opened: [],
    logged: [["warn", "1 canvas couldn't be updated to the new format", [A], undefined]],
  });
  const { opened, logged } = await told({ waiting: [A, B] });
  expect(opened).toEqual([]);
  expect(logged).toEqual([
    [
      "info",
      "2 canvases are in an older format",
      [expect.stringContaining("turn on Automatic file migration and reopen the space"), expect.any(String), A, B],
      { kind: "olderFiles" },
    ],
  ]);
});
