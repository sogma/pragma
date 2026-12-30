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
      ...result,
    }),
  );
  const fetch = vi.fn(async () => Response.json({ reports }));
  vi.stubGlobal("fetch", fetch);
  const [set, logEntry] = [vi.fn(), vi.fn()];
  await tell({ set }, { logEntry });
  expect(fetch).toHaveBeenCalledExactlyOnceWith("/api/space/migrations", expect.objectContaining({ method: "POST" }));
  const logged = logEntry.mock.calls.map(([level, kind, label, content, ...rest]) => [
    level,
    kind,
    label,
    content.split("\n"),
    ...rest,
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
      ["info", "Notes", "Updated 2 notes to the new format", [KEPT, A, B]],
      ["info", "Stories", "Updated 1 story to the new format", [KEPT, "draft.html"]],
    ],
  });
});

it("speaks of History only for the files it kept", async () => {
  const lines = async (unkept: string[]) => (await told({ converted: [A, B], unkept })).logged[0][3];
  expect(await lines([B])).toEqual([KEPT, A, UNKEPT, B]);
  expect(await lines([A, B])).toEqual([UNKEPT, A, B]);
});

it("shows each reason without opening the Console when no file changed", async () => {
  const left = [
    { path: A, reason: "Missing title." },
    { path: B, reason: "Unknown format." },
  ];
  expect(await told({ left })).toEqual({
    opened: [],
    logged: [
      [
        "warn",
        "Notes",
        "2 notes couldn't be updated to the new format",
        [`${A} — Missing title.`, `${B} — Unknown format.`],
      ],
    ],
  });
});
