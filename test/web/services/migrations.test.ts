import { afterEach, expect, it, vi } from "vitest";
import type { MigrationReport } from "../../../src/protocol/api.ts";
import { tell } from "../../../web/services/migrations.ts";

afterEach(() => vi.unstubAllGlobals());

async function told(...results: Partial<MigrationReport>[]) {
  const reports = results.map(
    (result): MigrationReport => ({
      id: "notes",
      label: "Notes",
      singular: "note",
      plural: "notes",
      converted: [],
      unkept: [],
      left: [],
      waiting: [],
      ...result,
    }),
  );
  const fetch = vi.fn(async () => Response.json({ reports }));
  vi.stubGlobal("fetch", fetch);
  const [set, logEntry] = [vi.fn(), vi.fn()];
  await tell({ set }, { logEntry });
  expect(fetch).toHaveBeenCalledExactlyOnceWith("/api/space/migrations", expect.objectContaining({ method: "POST" }));
  const logged = logEntry.mock.calls.map(([level, kind, label, content, need]) => [
    level,
    kind,
    label,
    content.split("\n"),
    need,
  ]);
  return { opened: set.mock.calls.flat(), logged };
}

const [A, B] = ["a.md", "art/b.md"];
const KEPT = "History keeps the earlier versions for up to 7 days.";
const UNKEPT = "History has no earlier version of:";

it("opens the Console once for all updates and names each migration's files", async () => {
  expect(await told()).toEqual({ opened: [], logged: [] });
  expect(
    await told(
      { converted: [A, B] },
      { id: "stories", label: "Stories", singular: "story", plural: "stories", converted: ["draft.html"] },
    ),
  ).toEqual({
    opened: [true],
    logged: [
      ["info", "Notes", "Updated 2 notes to the new format", [KEPT, A, B], undefined],
      ["info", "Stories", "Updated 1 story to the new format", [KEPT, "draft.html"], undefined],
    ],
  });
});

it("speaks of History only for the files it kept", async () => {
  const lines = async (unkept: string[]) => (await told({ converted: [A, B], unkept })).logged[0][3];
  expect(await lines([B])).toEqual([KEPT, A, UNKEPT, B]);
  expect(await lines([A, B])).toEqual([UNKEPT, A, B]);
});

it("shows each reason and links waiting files to Settings without opening the Console", async () => {
  const reason = "Missing title.";
  const lastVersion = "1.2.3";
  const how = "Older notes open read-only. To update them, turn on Automatic file migration and reopen the space.";
  expect(await told({ left: [{ path: A, reason }], waiting: [B] })).toEqual({
    opened: [],
    logged: [
      ["warn", "Notes", "1 note couldn't be updated to the new format", [`${A} — ${reason}`], undefined],
      ["info", "Notes", "1 note is in an older format", [how, B], { kind: "olderFiles" }],
    ],
  });
  expect((await told({ waiting: [A, B], lastVersion })).logged).toEqual([
    [
      "info",
      "Notes",
      "2 notes are in an older format",
      [how, `Pragma ${lastVersion} is the last version that can migrate these notes.`, A, B],
      { kind: "olderFiles" },
    ],
  ]);
});
