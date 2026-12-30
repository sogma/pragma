import { setImmediate } from "node:timers/promises";
import { expect, it, vi } from "vitest";
import { loadGlobalConfig } from "../../../src/config/loadConfig.ts";
import { migrations } from "../../../src/server/migrations/index.ts";
import * as runner from "../../../src/server/migrations/runner.ts";
import { createSpaceApiRoutes, spaceRoutes } from "../../../src/server/routes.ts";
import { createServedSpace } from "../../../src/server/servedSpace.ts";
import { isolateConfig, tempSpace } from "../../support/isolation.ts";

it("registers each migration under its own nonempty id", () => {
  const ids = migrations.map(({ id }) => id);
  expect(ids.every((id) => id.trim().length > 0)).toBe(true);
  expect(new Set(ids).size).toBe(ids.length);
});

it("runs migrations on open and switch and reuses the result when rebuilding routes", async ({ onTestFinished }) => {
  isolateConfig();
  const run = vi.spyOn(runner, "runMigrations");
  onTestFinished(() => run.mockRestore());
  const served = createServedSpace(tempSpace());
  let rebuild!: () => void;
  const routes = spaceRoutes(served, { ownMachine: true }, (_, changed) => {
    rebuild = changed;
    return { hosts: () => ({ editorSandbox: false }), settings: vi.fn(), run: vi.fn(), close: vi.fn() };
  });
  onTestFinished(routes.close);
  const url = "/api/space/migrations";
  expect((await routes().request(url)).status).toBe(405);
  rebuild();
  const take = async () => (await routes().request(url, { method: "POST" })).json();
  expect(await take()).toEqual({ reports: [] });
  expect(run).toHaveBeenCalledExactlyOnceWith(served.root(), migrations);
  served.switchTo(tempSpace());
  expect(await take()).toEqual({ reports: [] });
  expect(run).toHaveBeenCalledTimes(2);
  expect(run).toHaveBeenLastCalledWith(served.root(), migrations);
});

it("finishes migrations before removing spaces that never received a request", ({ onTestFinished }) => {
  isolateConfig();
  const root = tempSpace();
  const served = createServedSpace(tempSpace());
  const next = tempSpace();
  const run = vi.spyOn(runner, "runMigrations").mockImplementation(() => setImmediate([]));
  onTestFinished(() => run.mockRestore());
  onTestFinished(() => {
    expect(run).toHaveResolvedTimes(3);
  });

  createSpaceApiRoutes(root, undefined, { ownMachine: true });
  const routes = spaceRoutes(served, { ownMachine: true });
  onTestFinished(routes.close);
  served.switchTo(next);
});

it("saves the host's automatic migration preference and omits its default", async () => {
  isolateConfig();
  const app = createSpaceApiRoutes(tempSpace(), undefined, { ownMachine: true });
  const url = "/api/older-files-settings";
  const set = (convertOlderFiles: unknown) =>
    app.request(url, { method: "POST", body: JSON.stringify({ convertOlderFiles }) });
  expect(await (await app.request(url)).json()).toEqual({ convertOlderFiles: true });
  expect((await set("no")).status).toBe(400);
  expect((await set(false)).status).toBe(204);
  expect(await (await app.request(url)).json()).toEqual({ convertOlderFiles: false });
  expect((await set(true)).status).toBe(204);
  expect(loadGlobalConfig()).not.toHaveProperty("convertOlderFiles");
});
