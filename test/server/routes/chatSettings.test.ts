import { beforeEach, describe, expect, it } from "vitest";
import { loadGlobalConfig, saveGlobalConfig } from "../../../src/config/loadConfig.ts";
import { createSpaceApiRoutes } from "../../../src/server/routes.ts";
import { isolateConfig, tempSpace } from "../../support/isolation.ts";

const route = "/api/chats/settings";
const space = () => createSpaceApiRoutes(tempSpace(), undefined, { ownMachine: true });
const post = (body: string) => ({ method: "POST", headers: { "content-type": "application/json" }, body });

describe("chat settings", () => {
  beforeEach(() => {
    isolateConfig();
  });

  it("suggests prompts by default and keeps only an explicit opt-out across spaces", async () => {
    const first = space();
    const second = space();
    saveGlobalConfig({ ...loadGlobalConfig(), keepGenerationLog: false });
    expect(await (await first.request(route)).json()).toEqual({ promptSuggestions: true });

    expect((await first.request(route, post('{"promptSuggestions":false}'))).status).toBe(204);
    expect(await (await second.request(route)).json()).toEqual({ promptSuggestions: false });
    expect(loadGlobalConfig().promptSuggestions).toBe(false);

    expect((await second.request(route, post('{"promptSuggestions":true}'))).status).toBe(204);
    expect(await (await first.request(route)).json()).toEqual({ promptSuggestions: true });
    expect(loadGlobalConfig()).not.toHaveProperty("promptSuggestions");
    expect(loadGlobalConfig().keepGenerationLog).toBe(false);
  });

  it("rejects a malformed setting without turning suggestions back on", async () => {
    const app = space();
    saveGlobalConfig({ ...loadGlobalConfig(), promptSuggestions: false });
    for (const body of ["{", "null", "{}", '{"promptSuggestions":"true"}']) {
      expect((await app.request(route, post(body))).status).toBe(400);
    }
    expect((await app.request(route, { method: "PUT" })).status).toBe(405);
    expect(loadGlobalConfig().promptSuggestions).toBe(false);
  });
});
