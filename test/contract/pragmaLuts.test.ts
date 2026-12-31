import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { bundled } from "../../src/config/bundled.ts";
import {
  type CopyLutResponse,
  type PragmaLutsResponse,
  readWrittenPaths,
  type SpacePresetsResponse,
  WRITTEN_HEADER,
} from "../../src/protocol/api.ts";
import { readLutFile } from "../../src/protocol/lutFile.ts";
import { isPragmaLut, lutsIn, PRAGMA_LUTS } from "../../src/protocol/presets.ts";
import { giveSpaceLibraries } from "../support/libraries.ts";
import { startTestServer } from "../support/testServer.ts";

// The LUT files Pragma ships over real HTTP: listed, read as they are for a
// viewer, and copied into a space for a canvas or a Flow to link. Each test
// has a server on its own copy of the template space, which lists no LUTs.
async function start() {
  const server = await startTestServer();
  onTestFinished(() => server.close());
  const { baseUrl, spaceRoot, configDir } = server;
  const inSpace = (relative: string) => path.join(spaceRoot, ...relative.split("/"));
  const get = (route: string) => fetch(`${baseUrl}${route}`);
  const luts = lutsIn(((await (await get("/api/luts")).json()) as PragmaLutsResponse).luts);
  const photo = luts.find((lut) => lut.path.startsWith(`${PRAGMA_LUTS}Photo/`));
  if (!photo) throw new Error("Pragma ships no LUT in Photo");
  return {
    ...{ baseUrl, spaceRoot, configDir, inSpace, get, luts, photo },
    bytes: () => readFile(path.join(bundled.presets.luts, "Photo", photo.name)),
    copy: (lut: unknown = photo.path) =>
      fetch(`${baseUrl}/api/space/copy-lut`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ lut }),
      }),
    listLuts: (...folders: string[]) => writeFile(inSpace("_presets.json"), JSON.stringify({ luts: folders })),
    // A library the space may write to, declared as `lib:film/`; where it is.
    async library() {
      const at = path.join(configDir, "film");
      await mkdir(at);
      giveSpaceLibraries(configDir, spaceRoot, [{ id: "film", label: "Film", path: at, access: "read-write" }]);
      return at;
    },
    presetsFile: async () => JSON.parse(await readFile(inSpace("_presets.json"), "utf8")) as Record<string, unknown>,
    async place(relative: string, content: string | Buffer) {
      await mkdir(path.dirname(inSpace(relative)), { recursive: true });
      await writeFile(inSpace(relative), content);
    },
  };
}

const copied = async (response: Response) => {
  expect(response.status).toBe(200);
  return ((await response.json()) as CopyLutResponse).path;
};
const written = (response: Response) => readWrittenPaths(response.headers.get(WRITTEN_HEADER));

describe("API contract — the LUT files Pragma ships", () => {
  it("lists them in their folders, each by its address, and every one is a LUT Pragma can apply", async () => {
    const { get, baseUrl, luts } = await start();
    const { luts: entries } = (await (await get("/api/luts")).json()) as PragmaLutsResponse;
    expect(entries.map(({ kind, name, path }) => [kind, name, path])).toEqual([
      ["group", "Photo", `${PRAGMA_LUTS}Photo`],
    ]);
    for (const { path: address } of luts) {
      expect(isPragmaLut(address)).toBe(true);
      const text = await (await get(`/api/luts/raw?path=${encodeURIComponent(address)}`)).text();
      expect(readLutFile(text)).toHaveProperty("lut");
    }
    expect((await fetch(`${baseUrl}/api/luts`, { method: "POST" })).status).toBe(405);
  });

  it("serves one's bytes as they are, and nothing its listing doesn't name", async () => {
    const { get, baseUrl, photo, bytes } = await start();
    const served = await get(`/api/luts/raw?path=${encodeURIComponent(photo.path)}`);
    expect(Buffer.from(await served.arrayBuffer()).equals(await bytes())).toBe(true);
    for (const at of [
      "",
      `${PRAGMA_LUTS}Photo`,
      `${PRAGMA_LUTS}../sizes/Social media.table.html`,
      `${PRAGMA_LUTS}Photo/../Photo/${photo.name}`,
      photo.path.slice(PRAGMA_LUTS.length),
      "README.md",
    ]) {
      expect((await get(`/api/luts/raw?path=${encodeURIComponent(at)}`)).status, at).toBe(404);
    }
    expect((await fetch(`${baseUrl}/api/luts/raw`, { method: "POST" })).status).toBe(405);
  });

  it("copies one into a folder it makes and lists, once however often it is asked for", async () => {
    const { copy, photo, bytes, inSpace, presetsFile } = await start();
    const before = await presetsFile();
    const [first, second] = await Promise.all([copy(), copy()]);
    const at = `presets/luts/Photo/${photo.name}`;
    const answers = (await Promise.all([first.clone().json(), second.clone().json()])) as CopyLutResponse[];
    expect(answers.map(({ path }) => path)).toEqual([at, at]);
    expect(answers.filter(({ made }) => made)).toHaveLength(1);
    expect([...written(first), ...written(second)]).toContain("presets/luts");
    expect((await readFile(inSpace(at))).equals(await bytes())).toBe(true);
    expect(await presetsFile()).toEqual({ ...before, luts: ["presets/luts/"] });

    const again = await copy();
    expect(await again.clone().json()).toEqual({ path: at, made: false });
    expect(written(again)).toEqual([]);
    expect(await readdir(inSpace("presets/luts/Photo"))).toEqual([photo.name]);
  });

  it("answers the copy the space already holds, moved between its folders, and makes another once it is renamed", async () => {
    const { copy, photo, inSpace } = await start();
    const at = await copied(await copy());
    const moved = `presets/luts/Film/${photo.name}`;
    await mkdir(inSpace("presets/luts/Film"));
    await rename(inSpace(at), inSpace(moved));
    expect(await (await copy()).json()).toEqual({ path: moved, made: false });
    expect(await readdir(inSpace("presets/luts/Photo"))).toEqual([]);

    await rename(inSpace(moved), inSpace("presets/luts/Film/My look.cube"));
    expect(await (await copy()).json()).toEqual({ path: at, made: true });
  });

  it("tells the space's copies from its other LUTs by name and bytes, and never calls a library's one", async () => {
    const { get, listLuts, place, photo, bytes, library } = await start();
    await listLuts("looks/", "lib:film/");
    const lut = await bytes();
    // As long as the file is, one digit off.
    const changed = Buffer.from(lut);
    changed[changed.length - 2] ^= 1;
    const second = photo.name.replace(/\.cube$/, " 2.cube");
    await place(`looks/Photo/${photo.name}`, lut);
    await place(`looks/${second}`, lut);
    await place(`looks/Changed/${photo.name}`, changed);
    await place("looks/My look.cube", lut);
    await writeFile(path.join(await library(), photo.name), lut);

    const { folders } = (await (await get("/api/space/presets")).json()) as SpacePresetsResponse;
    const told = new Map(
      folders.flatMap((folder) => lutsIn(folder.luts ?? [])).map((each) => [each.path, each.copyOf]),
    );
    expect(told).toEqual(
      new Map([
        [`looks/Photo/${photo.name}`, photo.path],
        [`looks/${second}`, photo.path],
        [`looks/Changed/${photo.name}`, undefined],
        ["looks/My look.cube", undefined],
        [`lib:film/${photo.name}`, undefined],
      ]),
    );
  });

  it("steps around another LUT of the same name, and never writes over it", async () => {
    const { copy, listLuts, place, photo, bytes, inSpace } = await start();
    await listLuts("looks/");
    await place(`looks/photo/${photo.name}`, "LUT_3D_SIZE 2\n");
    const at = `looks/photo/${photo.name.replace(/\.cube$/, " 2.cube")}`;
    expect(await copied(await copy())).toBe(at);
    expect((await readFile(inSpace(at))).equals(await bytes())).toBe(true);
    expect(await readFile(inSpace(`looks/photo/${photo.name}`), "utf8")).toBe("LUT_3D_SIZE 2\n");
    expect(await (await copy()).json()).toEqual({ path: at, made: false });
  });

  it("uses the first LUT folder of the space's own, never a library's, and makes one listed but gone", async () => {
    const { copy, listLuts, place, photo, library, presetsFile } = await start();
    const film = await library();
    await place("looks/warm.cube", "LUT_3D_SIZE 2\n");
    await listLuts("lib:film/", "gone/", "looks/");
    expect(await copied(await copy())).toBe(`looks/Photo/${photo.name}`);
    expect(await readdir(film)).toEqual([]);

    await listLuts("lib:film/", "gone/");
    expect(await copied(await copy())).toBe(`gone/Photo/${photo.name}`);
    expect(await presetsFile()).toEqual({ luts: ["lib:film/", "gone/"] });
  });

  it("finds the folder it would make in whatever case the space spells it", async () => {
    const { copy, photo, inSpace, presetsFile } = await start();
    await rename(inSpace("presets"), inSpace("Presets-moving"));
    await rename(inSpace("Presets-moving"), inSpace("Presets"));
    await writeFile(inSpace("_presets.json"), "{}");
    expect(await copied(await copy())).toBe(`Presets/luts/Photo/${photo.name}`);
    expect(await presetsFile()).toEqual({ luts: ["Presets/luts/"] });
  });

  it("refuses, making nothing, where the space's preset folders don't read or leave no place for one", async () => {
    const { copy, inSpace, place, listLuts } = await start();
    await writeFile(inSpace("_presets.json"), "{ not json");
    const unread = await copy();
    expect(unread.status).toBe(409);
    expect(await unread.text()).toMatch(/^_presets\.json doesn't parse/);

    await writeFile(inSpace("_presets.json"), JSON.stringify({ templates: ["presets/"] }));
    const across = await copy();
    expect(across.status).toBe(409);
    expect(await across.text()).toBe("presets/ is already listed for templates");
    expect(existsSync(inSpace("presets/luts"))).toBe(false);

    await listLuts("looks/");
    await place("looks/Photo", "a file");
    const blocked = await copy();
    expect(blocked.status).toBe(409);
    expect(await blocked.text()).toBe(`"looks/Photo" is in the way of the LUT's folder`);
  });

  it("copies only a LUT Pragma ships", async () => {
    const { copy, baseUrl, inSpace } = await start();
    expect((await copy(`${PRAGMA_LUTS}Photo/none.cube`)).status).toBe(404);
    expect((await copy(`${PRAGMA_LUTS}../sizes/Social media.table.html`)).status).toBe(404);
    expect((await copy(3)).status).toBe(400);
    expect((await fetch(`${baseUrl}/api/space/copy-lut`)).status).toBe(405);
    expect(existsSync(inSpace("presets/luts"))).toBe(false);
  });
});
