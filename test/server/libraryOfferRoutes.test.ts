import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { loadGlobalConfig, registerSpace, saveGlobalConfig } from "../../src/config/loadConfig.ts";
import type { LibraryEntry, LibraryOffer } from "../../src/protocol/api.ts";
import { listLibraryFolder } from "../../src/server/libraryFolders.ts";
import { spaceRoutes } from "../../src/server/routes.ts";
import { createServedSpace } from "../../src/server/servedSpace.ts";
import { addSpaceLibrary } from "../../src/server/spaceLibraries.ts";
import { isolateConfig, tempDir } from "../support/isolation.ts";

// The space served, another space with a library of its own, and a folder on
// this computer's list.
let served: string;
let other: string;
let listed: string;
let otherOwn: string;

beforeEach(async () => {
  isolateConfig();
  served = tempDir("pragma-offers-served-");
  other = tempDir("pragma-offers-other-");
  listed = tempDir("pragma-offers-listed-");
  otherOwn = tempDir("pragma-offers-own-");
  saveGlobalConfig(registerSpace(registerSpace(loadGlobalConfig(), served), other));
  await addSpaceLibrary(other, otherOwn, { id: "own", label: "Own" });
  listLibraryFolder(listed, "Listed");
});

function routesFor(ownMachine: boolean) {
  const routes = spaceRoutes(createServedSpace(served), { ownMachine });
  const offers = async () => (await (await routes().request("/api/space/library-offers")).json()) as LibraryOffer[];
  const add = (body: unknown) =>
    routes().request("/api/space/libraries", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  return { offers, add };
}

const otherId = () => Object.entries(loadGlobalConfig().spaces ?? {}).find(([, record]) => record.path === other)?.[0];

describe("library offers on this computer", () => {
  it("offers the listed folders and other spaces' own", async () => {
    expect(await routesFor(true).offers()).toEqual([
      { id: "listed", label: "Listed", path: listed },
      { space: otherId(), id: "own", label: "Own", path: otherOwn },
    ]);
  });

  it("adds an offer named by its space and id, then offers it no more", async () => {
    const { offers, add } = routesFor(true);
    const res = await add({ space: otherId(), id: "own" });
    expect(res.status).toBe(201);
    expect((await res.json()) as LibraryEntry).toEqual({
      id: "own",
      label: "Own",
      path: otherOwn,
      access: "read-only",
      assistant: "none",
    });
    expect((await offers()).map((offer) => offer.id)).toEqual(["listed"]);
  });
});

// Serving other devices, the host offers only what its user listed for every
// space: another space's folder never reaches the space served.
describe("library offers on the remote-access target", () => {
  it("offers only the listed folders", async () => {
    expect(await routesFor(false).offers()).toEqual([{ id: "listed", label: "Listed", path: listed }]);
  });

  it("adds a listed folder, and refuses another space's", async () => {
    const { add } = routesFor(false);
    expect((await add({ id: "listed" })).status).toBe(201);
    const refused = await add({ space: otherId(), id: "own" });
    expect(refused.status).toBe(404);
    expect(await refused.text()).toBe("This computer has no such library to add");
  });
});

describe("adding a library by route", () => {
  it("takes an offer's names, never a folder", async () => {
    const { add } = routesFor(true);
    for (const body of [{}, { id: 3 }, { id: "listed", space: 3 }]) {
      expect((await add(body)).status, JSON.stringify(body)).toBe(400);
    }
    expect((await add({ id: "nope", path: listed })).status).toBe(404);
    const servedRecord = Object.values(loadGlobalConfig().spaces ?? {}).find((record) => record.path === served);
    expect(servedRecord?.libraries).toBeUndefined();
  });

  it("refuses every method but GET on the offers", async () => {
    const routes = spaceRoutes(createServedSpace(served), { ownMachine: true });
    for (const method of ["POST", "PUT", "DELETE"]) {
      expect((await routes().request("/api/space/library-offers", { method })).status, method).toBe(405);
    }
  });
});

it("keeps folders apart by path, a listed one once though another space has it", async () => {
  await addSpaceLibrary(other, listed, { id: "again", label: "Again" });
  expect((await routesFor(true).offers()).map((offer) => [offer.label, path.basename(offer.path)])).toEqual([
    ["Listed", path.basename(listed)],
    ["Own", path.basename(otherOwn)],
  ]);
});
