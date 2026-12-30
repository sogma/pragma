import { afterEach, describe, expect, it, vi } from "vitest";
import { SPACE_HEADER } from "../../../src/protocol/api.ts";
import { fetchSpaceInfo, postCanvasImport, putFile } from "../../../web/core/apiClient.ts";
import type { SaveQueueState } from "../../../web/services/saveQueue.ts";
import { createSpaceSwitch } from "../../../web/services/spaceSwitch.ts";

afterEach(() => vi.unstubAllGlobals());

function setup(hash = "") {
  const saved = Promise.withResolvers<SaveQueueState | undefined>();
  const switchSpace = createSpaceSwitch(() => saved.promise);
  const request = vi.fn(async () => new Response(null, { status: 204 }));
  const reload = vi.fn();
  const replaceState = vi.fn();
  const alert = vi.fn();
  const body = { inert: false };
  vi.stubGlobal("window", { location: { hash, reload }, history: { replaceState }, alert });
  vi.stubGlobal("document", { body });
  vi.stubGlobal("fetch", request);
  return { saved, switchSpace, request, reload, replaceState, alert, body };
}

describe("changing spaces", () => {
  it("blocks input until the last save lands and ignores overlapping switches", async () => {
    const { saved, switchSpace, request, reload, body } = setup();
    const switching = switchSpace("/first");
    expect(body.inert).toBe(true);
    await switchSpace("/second");
    expect(request).not.toHaveBeenCalled();
    saved.resolve(undefined);
    await switching;
    expect(request).toHaveBeenCalledExactlyOnceWith(
      "/api/space/switch",
      expect.objectContaining({
        body: JSON.stringify({ path: "/first" }),
      }),
    );
    expect(reload).toHaveBeenCalledOnce();
  });

  it("clears a shared address before reloading in a different space", async () => {
    const { saved, switchSpace, replaceState, reload } = setup("#/First/Plan.md");
    saved.resolve(undefined);
    await switchSpace("/second");
    expect(replaceState).toHaveBeenCalledWith(null, "", "/");
    expect(replaceState).toHaveBeenCalledBefore(reload);
  });

  it("keeps the editor usable in its original space on a failed flush", async () => {
    const { saved, switchSpace, request, reload, replaceState, alert, body } = setup("#/First/Plan.md");
    const switching = switchSpace("/second");
    saved.resolve({ failedPaths: [], conflictPaths: ["chapter.md"] });
    await switching;
    expect(request).not.toHaveBeenCalled();
    expect(replaceState).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
    expect(alert).toHaveBeenCalledWith(expect.stringContaining("chapter.md"));
    expect(body.inert).toBe(false);
  });

  it("keeps the first space for JSON and binary writes even when startup reads race a switch", async () => {
    const late = Promise.withResolvers<Response>();
    const request = vi
      .fn<typeof fetch>()
      .mockReturnValueOnce(late.promise)
      .mockResolvedValueOnce(Response.json({ name: "first" }, { headers: { [SPACE_HEADER]: "first" } }))
      .mockResolvedValueOnce(Response.json({ revision: "r" }))
      .mockResolvedValueOnce(Response.json({}));
    vi.stubGlobal("fetch", request);
    const startup = fetchSpaceInfo();
    await fetchSpaceInfo();
    late.resolve(Response.json({ name: "second" }, { headers: { [SPACE_HEADER]: "second" } }));
    await expect(startup).rejects.toMatchObject({ status: 412 });
    await putFile("a.md", "mine", "r0");
    await postCanvasImport("a.canvas.html", new File(["image"], "a.png"), "r0");
    for (const [, init] of request.mock.calls.slice(2)) {
      expect(new Headers(init?.headers).get(SPACE_HEADER)).toBe("first");
    }
  });
});
