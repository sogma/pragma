import { rm } from "node:fs/promises";
import path from "node:path";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { SetupError } from "../../src/protocol/setupNeed.ts";
import { EntryListFileError } from "../../src/server/entryListFile.ts";
import { PathAccessError } from "../../src/server/rootedFiles.ts";
import { answerError } from "../../src/server/routes/shared.ts";
import { DiskError } from "../../src/server/workArea/spaceFS.ts";
import { isolateConfig, tempDir, tempSpace } from "../support/isolation.ts";
import { giveSpaceLibraries } from "../support/libraries.ts";

const missing = Object.assign(new Error("ENOENT: no such file or directory, open '/home/x/space/gone.md'"), {
  code: "ENOENT",
});

// What any route answers for what it throws, as the app's one handler
// answers it, so a route that catches nothing still says which thing to fix.
async function answerFor(
  thrown: unknown,
  query = "",
  root = tempDir(),
): Promise<{ status: number; json: boolean; body: string }> {
  const app = new Hono();
  app.onError((error, c) => answerError(error, c, root));
  app.get("/route", () => {
    throw thrown;
  });
  const response = await app.request(`/route${query}`);
  const json = response.headers.get("content-type")?.startsWith("application/json") ?? false;
  return { status: response.status, json, body: await response.text() };
}

describe("what a route answers for what it throws", () => {
  it("answers a refused path with the status that says which thing to fix", async () => {
    expect(await answerFor(new PathAccessError(403, "This library is read-only"))).toEqual({
      status: 403,
      json: false,
      body: "This library is read-only",
    });
  });

  it("answers a file that isn't there as 404, never with the path the system names", async () => {
    expect(await answerFor(missing)).toEqual({ status: 404, json: false, body: "Not found" });
  });

  // An unplugged drive says nothing about the files on it.
  it("puts a miss or a failure down to the folder it was asked about being away, and lets a refusal stand", async () => {
    const config = isolateConfig();
    const root = tempSpace();
    const drive = path.join(tempDir(), "unplugged");
    giveSpaceLibraries(config, root, [{ id: "drive", label: "Drive", path: drive, access: "read-only" }]);
    const failures = [
      missing,
      new PathAccessError(404, "No such folder"),
      new DiskError(missing, "the folder where it keeps pending changes"),
      new Error("EIO: i/o error, read"),
    ];
    const said = async (query: string) =>
      new Set(await Promise.all(failures.map(async (each) => JSON.stringify(await answerFor(each, query, root)))));
    const away = (whose: string) =>
      new Set([JSON.stringify({ status: 503, json: false, body: `${whose} folder can't be reached right now.` })]);

    expect(await said("?path=lib:drive/a.png")).toEqual(away("This library's"));
    expect(await said("?path=a.png")).toHaveLength(failures.length);
    const refusal = new PathAccessError(403, "This library is read-only");
    expect(await answerFor(refusal, "?path=lib:drive/a.png", root)).toMatchObject({ status: 403 });

    // The space lists its libraries, so nothing is known of theirs without it.
    await rm(root, { recursive: true });
    for (const query of ["", "?path=a.png", "?path=lib:drive/a.png", "?address=.agents/skills/review/SKILL.md"]) {
      expect(await said(query)).toEqual(away("This space's"));
    }
  });

  it("answers a list file that doesn't parse as 409", async () => {
    expect((await answerFor(new EntryListFileError("_tags.json doesn't parse"))).status).toBe(409);
  });

  it("answers a refusal a setting fixes as JSON carrying what to set", async () => {
    const need = { kind: "providerKey", provider: "anthropic" } as const;
    const answer = await answerFor(new SetupError("No API key for Anthropic", need));
    expect({ ...answer, body: JSON.parse(answer.body) }).toEqual({
      status: 500,
      json: true,
      body: { message: "No API key for Anthropic", need },
    });
  });

  it("answers anything else as 500 with its message", async () => {
    expect(await answerFor(new Error("The disk is full"))).toEqual({
      status: 500,
      json: false,
      body: "The disk is full",
    });
  });
});
