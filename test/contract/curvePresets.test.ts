import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { bundled } from "../../src/config/bundled.ts";
import type { CurvePresetsResponse } from "../../src/protocol/api.ts";
import { parseCurves } from "../../src/protocol/curves.ts";
import { startTestServer } from "../support/testServer.ts";

async function start() {
  const server = await startTestServer();
  onTestFinished(() => server.close());
  const url = `${server.baseUrl}/api/presets/curves`;
  const get = async () => (await (await fetch(url)).json()) as CurvePresetsResponse;
  const save = (body: unknown) =>
    fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const file = path.join(server.configDir, "presets/curves.presets.json");
  return { url, get, save, file, spaceRoot: server.spaceRoot };
}

const faded = { name: "Faded blacks", settings: "rgb(0 24, 64 60, 192 200, 255 244)" };
const warm = { name: "Warm", settings: "r(0 20, 255 250)" };

describe("Curves presets", () => {
  it("offers the bundled collection before any personal file exists", async () => {
    const { url, get, file } = await start();
    const { personal, pragma, personalError } = await get();
    expect(personal).toEqual([]);
    expect(personalError).toBeUndefined();
    expect(pragma[0]).toEqual(faded);
    expect(pragma).toHaveLength(9);
    for (const preset of pragma) expect(parseCurves(preset.settings)).toBeDefined();
    const blue = pragma.find(({ name }) => name === "Blue hour");
    expect.assert(blue);
    expect(parseCurves(blue.settings)?.b).toBeDefined();
    expect((await fetch(url, { method: "DELETE" })).status).toBe(405);
    expect(existsSync(path.dirname(file))).toBe(false);
  });

  it("saves to Personal only, even when the name also exists in Pragma", async () => {
    const { file, get, save, spaceRoot } = await start();
    const original = await readFile(bundled.presets.curves, "utf8");
    const response = await save({ name: "  Faded blacks  ", settings: "r(0 20,255 250) rgb(0 0,255 255)" });
    expect(response.status).toBe(200);
    const personal = [{ name: faded.name, settings: warm.settings }];
    const listed = await get();
    expect(await response.json()).toEqual(listed);
    expect(listed.personal).toEqual(personal);
    expect(listed.pragma[0]).toEqual(faded);
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual({ version: "0.1", presets: personal });
    expect(await readFile(bundled.presets.curves, "utf8")).toBe(original);
    expect(existsSync(path.join(spaceRoot, "presets/curves.presets.json"))).toBe(false);
  });

  it("updates a Personal preset in place only with explicit replacement", async () => {
    const { save, get } = await start();
    expect((await save(warm)).status).toBe(200);
    expect((await save(faded)).status).toBe(200);
    const next = { name: "warm", settings: faded.settings };
    expect((await save(next)).status).toBe(409);
    expect((await get()).personal).toEqual([warm, faded]);
    expect((await save({ ...next, replace: true })).status).toBe(200);
    expect((await get()).personal).toEqual([next, faded]);
  });

  it("keeps concurrent saves and checks for a collision under the same lock", async () => {
    const { save, get } = await start();
    const results = await Promise.all([save(warm), save(faded), save(warm)]);
    expect(results.map((response) => response.status).sort()).toEqual([200, 200, 409]);
    expect((await get()).personal).toEqual(expect.arrayContaining([warm, faded]));
  });

  it("rejects invalid requests before creating a Personal collection", async () => {
    const { file, save } = await start();
    for (const body of [
      null,
      {},
      { ...warm, name: "  " },
      { ...warm, name: "Two\nlines" },
      { ...warm, settings: "r(0 4, 0 20)" },
      { ...warm, settings: "rgb(0 0, 255 256)" },
      { ...warm, settings: "curves(rgb(0 0, 255 255))" },
      { ...warm, replace: "true" },
      { ...warm, source: "pragma" },
    ]) {
      expect((await save(body)).status).toBe(400);
    }
    expect(existsSync(path.dirname(file))).toBe(false);
  });

  it("leaves a broken or unsupported file intact and keeps Pragma available", async () => {
    const { file, save, get } = await start();
    await mkdir(path.dirname(file), { recursive: true });
    for (const original of [
      "{",
      JSON.stringify({ version: "9.0", presets: [warm] }),
      JSON.stringify({ version: "0.1", presets: [warm], extra: true }),
      JSON.stringify({ version: "0.1", presets: [warm, { name: "Bad" }] }),
      JSON.stringify({ version: "0.1", presets: [warm, { ...warm, name: "WARM" }] }),
      JSON.stringify({ version: "0.1", presets: [{ ...warm, extra: true }] }),
    ]) {
      await writeFile(file, original);
      const listed = await get();
      expect(listed.personalError).toBeTruthy();
      expect(listed.personal).toEqual([]);
      expect(listed.pragma[0]).toEqual(faded);
      expect((await save({ ...warm, replace: true })).status).toBe(409);
      expect(await readFile(file, "utf8")).toBe(original);
    }
  });
});
