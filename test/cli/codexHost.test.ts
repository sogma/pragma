import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, assert, describe, expect, it, vi } from "vitest";
import * as runtime from "../../src/cli/acpRuntime.ts";
import * as tunnel from "../../src/cli/acpTunnel.ts";
import { createCodexHost } from "../../src/cli/codexHost.ts";
import * as identity from "../../src/cli/codexIdentity.ts";
import * as login from "../../src/cli/codexProfile.ts";
import { globalThreadsDir, loadGlobalConfig, saveGlobalConfig } from "../../src/config/loadConfig.ts";
import { createSpaceApiRoutes } from "../../src/server/routes.ts";
import { threadStore } from "../../src/server/threadStore.ts";
import * as acp from "../../src/server/workArea/acpAdapter.ts";
import { createEditorSandbox } from "../../src/server/workArea/editorSandbox.ts";
import { verifyInterruptedReview } from "../support/interruptedReview.ts";
import { isolateConfig, tempDir, tempSpace } from "../support/isolation.ts";

const input = { thread: "a".repeat(32), scope: "", message: "First", mode: "viewing" } as const;
const active = new AbortController().signal;

function fixture() {
  isolateConfig();
  vi.stubEnv("HOME", tempDir());
  vi.stubEnv("CODEX_HOME", tempDir());
  const root = tempSpace();
  const sandbox = createEditorSandbox(root);
  assert(sandbox);
  const profile = tempDir();
  writeFileSync(join(profile, "auth.json"), "opaque fixture", { mode: 0o600 });
  const check = vi.spyOn(login, "checkCodexLogin").mockResolvedValue();
  const identify = vi.spyOn(identity, "codexIdentity").mockResolvedValue("1".repeat(64));
  const close = vi.fn(async () => {});
  const open = vi.spyOn(tunnel, "openAcpTunnel").mockResolvedValue({ close });
  const launch = vi.fn((_sessions: string, sockets: string) => ({
    cwd: sockets,
    sessionCwd: "/work",
    executable: process.execPath,
    args: [join(import.meta.dirname, "../support/acpStandIn.ts"), "codex", "/work"],
    env: {},
    mcpSocket: join(sockets, "mcp.sock"),
  }));
  const bundles: string[] = [];
  vi.spyOn(runtime, "acpRuntime").mockImplementation((_prefix, _cli, _env, _port, mounts) => {
    const ca = mounts?.find(([, dest]) => dest === "/roots.pem")?.[0];
    assert(ca && readFileSync(ca, "utf8") === "fixture");
    bundles.push(ca);
    return {
      executable: process.execPath,
      binary: process.execPath,
      args: [],
      sources: [ca],
      verify: () => [root],
      preflight: vi.fn(),
      launch,
    };
  });
  const transport = { certificates: ["fixture"], dial: vi.fn() };
  const start = () => createCodexHost(root, "adapter", profile, transport);
  return { root, sandbox, profile, start, check, identify, open, close, launch, transport, bundles };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe.skipIf(process.platform !== "linux")("Codex dev host", () => {
  it("checks locally at startup, keeps only the thread sessions and removes each private runtime", async () => {
    const { root, sandbox, start, check, identify, open, close, launch, transport, bundles } = fixture();
    const host = await start();
    expect(check).toHaveBeenCalledOnce();
    expect(identify).toHaveBeenCalledOnce();
    expect(open).not.toHaveBeenCalled();
    expect(existsSync(bundles[0])).toBe(false);
    for (const message of ["First", "Second"]) {
      expect(await host.run(root, sandbox, { ...input, message }, active)).toEqual({ reply: message });
      const [sessions, sockets] = launch.mock.calls.at(-1) ?? [];
      assert(sockets);
      expect(sessions).toBe(join(globalThreadsDir(sandbox.spaceId), input.thread, ".codex-home"));
      expect(open).toHaveBeenLastCalledWith("codex", join(sockets, "messages.sock"), active, transport.dial);
      expect(existsSync(sockets)).toBe(false);
    }
    expect(close).toHaveBeenCalledTimes(2);
    expect(launch.mock.calls[0][1]).not.toBe(launch.mock.calls[1][1]);
    expect(check).toHaveBeenCalledTimes(3);
    expect(bundles.some((path) => existsSync(path))).toBe(false);
  });

  it("blocks an in-flight second edit on withdrawal or Stop and reopens the first edit without replay", async () => {
    const { root, start } = fixture();
    let paths: readonly string[] = [];
    const adapter = vi.spyOn(acp, "createAcpAdapter").mockImplementation((_kind, launch, remember) => ({
      async run(turn) {
        if (!turn.sessionId) await remember?.("test-session");
        launch.activity?.working();
        for (const path of paths) {
          const read = () => turn.invoke({ name: "read_space_file", arguments: { path } });
          const note = await read();
          assert(note.kind === "read");
          launch.activity?.tool(note);
          if (!turn.writable) continue;
          const newContent = note.content.replaceAll("Mara", "Mira");
          const edit = await turn.invoke({ name: "propose_edit_file", arguments: { path, newContent } });
          if (turn.signal.aborted) return { status: "cancelled" };
          if (edit.kind === "refused") {
            expect(await read()).toEqual({ kind: "refused", code: "unavailable" });
            turn.progress("Access withdrawn.");
            return { status: "completed" };
          }
          launch.activity?.tool(edit);
        }
        turn.progress("Confirmed.");
        return { status: "completed" };
      },
    }));
    for (const initial of [true, false]) {
      await verifyInterruptedReview(root, initial, "codex", await start(), (files) => {
        paths = files;
      });
    }
    expect(adapter).toHaveBeenCalledTimes(5);
  });

  it("refuses a switched account or workspace even on a new thread, before access or recording", async () => {
    const { root, sandbox, start, identify, open, launch, bundles } = fixture();
    const host = await start();
    identify.mockResolvedValue("2".repeat(64));
    await expect(host.run(root, sandbox, input, active)).rejects.toMatchObject({ code: "conflict" });
    expect(await threadStore().read(sandbox.spaceId, input.thread)).toBeUndefined();
    expect(launch).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
    expect(bundles.some((path) => existsSync(path))).toBe(false);
  });

  it("returns a busy login as an unsent draft and releases it for a later send", async () => {
    const { root, sandbox, profile, start, launch } = fixture();
    const codex = await start();
    const app = createSpaceApiRoutes(root, undefined, { ownMachine: true, editorSandbox: true, codex });
    const send = () =>
      app.request("/api/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...input, agent: "codex" }),
      });
    await login.withCodexProfile(profile, [root], active, async () => {
      const rejected = await send();
      expect(rejected.status).toBe(409);
      expect(await rejected.json()).toMatchObject({ threadBusy: true });
      expect(launch).not.toHaveBeenCalled();
      expect(await threadStore().read(sandbox.spaceId, input.thread)).toBeUndefined();
    });
    expect((await send()).status).toBe(200);
    expect(launch).toHaveBeenCalledOnce();
  });

  it("releases the tunnel and login after a failed launch without exposing private errors", async () => {
    const { root, sandbox, start, check, close, launch, bundles } = fixture();
    const host = await start();
    launch.mockImplementationOnce(() => {
      throw new Error("private installation details");
    });
    const failed = host.run(root, sandbox, input, active);
    await expect(failed).rejects.toMatchObject({ code: "unavailable" });
    await expect(failed).rejects.not.toThrow("private installation details");
    expect(close).toHaveBeenCalledOnce();
    expect(bundles.some((path) => existsSync(path))).toBe(false);
    await expect(host.run(root, sandbox, input, AbortSignal.abort())).rejects.toMatchObject({ name: "AbortError" });
    await start();
    expect(check).toHaveBeenCalledTimes(3);
  });

  it("disables the host after a space switch, registration change or root replacement", async () => {
    const { root, sandbox, start, check } = fixture();
    const host = await start();
    const other = tempSpace();
    const another = createEditorSandbox(other);
    assert(another);
    expect(host.available(other, another)).toBe(false);
    expect(host.available(root, another)).toBe(false);
    await expect(host.run(other, another, input, active)).rejects.toMatchObject({ code: "denied" });
    const config = loadGlobalConfig();
    saveGlobalConfig({});
    expect(host.available(root, sandbox)).toBe(false);
    saveGlobalConfig(config);
    expect(host.available(root, sandbox)).toBe(true);
    renameSync(root, join(tempDir(), "old"));
    mkdirSync(root);
    expect(host.available(root, sandbox)).toBe(false);
    expect(check).toHaveBeenCalledOnce();
  });
});
