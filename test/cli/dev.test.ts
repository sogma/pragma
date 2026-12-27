import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { afterEach, assert, beforeEach, describe, expect, it, vi } from "vitest";
import { createClaudeCodeHost } from "../../src/cli/claudeCode.ts";
import { createCodexHost } from "../../src/cli/codexHost.ts";
import * as host from "../../src/cli/hostSpace.ts";
import { createProgram } from "../../src/cli/index.ts";
import { setCredentialHost } from "../../src/config/credentials.ts";
import { createEditorServer } from "../../src/server/createServer.ts";
import * as jobs from "../../src/server/jobRunner.ts";
import * as tasks from "../../src/server/scheduledTasks.ts";
import { isolateConfig, tempDir } from "../support/isolation.ts";

vi.mock("../../src/cli/claudeCode.ts", () => ({ createClaudeCodeHost: vi.fn() }));
vi.mock("../../src/cli/codexHost.ts", () => ({ createCodexHost: vi.fn() }));
vi.mock("../../src/server/createServer.ts", () => ({
  createEditorServer: vi.fn(async () => ({ listen: vi.fn(), printUrls: vi.fn() })),
}));

const endpoint = { apply: vi.fn(), port: vi.fn(), close: vi.fn(), dropToken: vi.fn() };
const claudeCode = { available: vi.fn(), run: vi.fn() };
const codex = { available: vi.fn(), run: vi.fn() };
const flags = ["--claude-code", "adapter", "--claude-provider", "personal"];
const codexFlags = ["--codex", "codex-adapter", "--codex-profile", "chatgpt"];

// A login folder is taken only by its real path, and macOS reaches its temp
// folder through a link.
const loginFolder = () => realpathSync.native(tempDir());

async function dev(...args: string[]) {
  await createProgram()
    .exitOverride()
    .parseAsync(["node", "pragma", "dev", ...args]);
}

function agentSetup(root: string, port = host.EDITOR_PORT) {
  expect(createEditorServer).toHaveBeenCalledWith(expect.anything(), {
    port,
    agentEndpoint: endpoint,
    agents: expect.any(Function),
  });
  const setup = vi.mocked(createEditorServer).mock.calls[0][1].agents?.(root, vi.fn());
  assert(setup);
  return setup;
}

beforeEach(() => {
  isolateConfig();
  vi.clearAllMocks();
  vi.mocked(createClaudeCodeHost).mockResolvedValue(claudeCode);
  vi.mocked(createCodexHost).mockResolvedValue(codex);
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(host, "openHostSpace");
  vi.spyOn(host, "openAgentEndpoint").mockResolvedValue(endpoint);
  vi.spyOn(jobs, "resumeJobs").mockImplementation(() => {});
  vi.spyOn(tasks, "startScheduledTasks").mockReturnValue(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  setCredentialHost("terminal");
  process.exitCode = undefined;
});

describe("pragma dev", () => {
  it("describes the sandbox and API billing only on the dev command", () => {
    const commands = createProgram().commands;
    const help = commands.find((command) => command.name() === "dev")?.helpInformation();
    expect(help).toContain("sandbox");
    expect(help).toMatch(/API\s+billing/);
    expect(help).toContain("--claude-profile");
    expect(help).toContain("--codex-profile");
    expect(help).toContain("quota");
    expect(commands.find((command) => command.name() === "start")?.helpInformation()).not.toMatch(/--claude|--codex/);
  });

  it("offers local setup without starting an agent or sandbox by default", async () => {
    const space = tempDir();
    await dev(space);
    expect(createClaudeCodeHost).not.toHaveBeenCalled();
    expect(createCodexHost).not.toHaveBeenCalled();
    expect(agentSetup(space).hosts().editorSandbox).toBe(false);
  });

  it.each([
    ["--codex", "adapter"],
    ["--codex-profile", "account"],
    ["--codex", " ", "--codex-profile", "account"],
    ["--codex", "adapter", "--codex-profile", ""],
    [...flags, "--codex", "adapter"],
  ])("requires both Codex options before opening a space (%s %s)", async (...args) => {
    await dev(tempDir(), ...args);
    expect(process.exitCode).toBe(1);
    expect(console.error).toHaveBeenCalledWith(expect.stringMatching(/--codex .*--codex-profile/));
    expect(host.openHostSpace).not.toHaveBeenCalled();
    expect(createClaudeCodeHost).not.toHaveBeenCalled();
    expect(createCodexHost).not.toHaveBeenCalled();
    expect(host.openAgentEndpoint).not.toHaveBeenCalled();
  });

  it("verifies the dedicated Codex login before listening and enables only the selected agent", async () => {
    const space = tempDir();
    await dev(space, ...codexFlags);
    expect(createCodexHost).toHaveBeenCalledExactlyOnceWith(space, "codex-adapter", "chatgpt");
    expect(createCodexHost).toHaveBeenCalledBefore(vi.mocked(host.openAgentEndpoint));
    expect(createClaudeCodeHost).not.toHaveBeenCalled();
    const setup = agentSetup(space);
    expect(setup.hosts()).toStrictEqual({ editorSandbox: true, claudeCode: undefined, codex });
    const settings = await setup.settings();
    expect(settings.agents).toMatchObject({ claude: { state: "managed" }, codex: { state: "managed" } });
    await expect(
      setup.run({ space: settings.space, action: "connect", agent: "claude", approval: crypto.randomUUID() }),
    ).rejects.toMatchObject({
      code: "conflict",
    });
  });

  it("keeps the Codex and Claude login choices independent on a shared sandbox", async () => {
    const space = tempDir();
    const chatgpt = loginFolder();
    const profile = loginFolder();
    await dev(
      space,
      "--codex",
      "codex-adapter",
      "--codex-profile",
      chatgpt,
      "--claude-code",
      "adapter",
      "--claude-profile",
      profile,
    );
    expect(createCodexHost).toHaveBeenCalledExactlyOnceWith(space, "codex-adapter", chatgpt);
    expect(createClaudeCodeHost).toHaveBeenCalledExactlyOnceWith(space, "adapter", { profile });
    expect(agentSetup(space).hosts()).toStrictEqual({ editorSandbox: true, claudeCode, codex });
  });

  it.each(["Codex", "Claude"])("rejects a %s login inside the other adapter before either probe", async (agent) => {
    const codex = tempDir();
    const claude = tempDir();
    const nested = join(agent === "Codex" ? claude : codex, "node_modules", "profile");
    mkdirSync(nested, { recursive: true, mode: 0o700 });
    const chatgpt = agent === "Codex" ? nested : tempDir();
    const profile = agent === "Claude" ? nested : tempDir();
    await dev(
      tempDir(),
      "--codex",
      codex,
      "--codex-profile",
      chatgpt,
      "--claude-code",
      claude,
      "--claude-profile",
      profile,
    );
    expect(process.exitCode).toBe(1);
    expect(createCodexHost).not.toHaveBeenCalled();
    expect(createClaudeCodeHost).not.toHaveBeenCalled();
    expect(host.openAgentEndpoint).not.toHaveBeenCalled();
  });

  it("opens neither listener if Codex rejects the selected login", async () => {
    vi.mocked(createCodexHost).mockRejectedValueOnce(new Error("Sign in to Codex"));
    await dev(tempDir(), ...flags, "--codex", "adapter", "--codex-profile", loginFolder());
    expect(process.exitCode).toBe(1);
    expect(console.error).toHaveBeenCalledWith("Sign in to Codex");
    expect(host.openAgentEndpoint).not.toHaveBeenCalled();
    expect(createEditorServer).not.toHaveBeenCalled();
  });

  it.each([
    ["--claude-code", "adapter"],
    ["--claude-provider", "personal"],
    ["--claude-code", "  ", "--claude-provider", "personal"],
    ["--claude-code", "adapter", "--claude-provider", ""],
    ["--claude-profile", "profile"],
    ["--claude-code", "adapter", "--claude-profile", " "],
    [...flags, "--claude-profile", "profile"],
    [...flags, "--claude-profile", ""],
  ])("requires a complete pair before opening a space (%s %s)", async (...args) => {
    await dev(tempDir(), ...args);
    expect(process.exitCode).toBe(1);
    expect(console.error).toHaveBeenCalledWith(expect.stringMatching(/--claude-code.*--claude-provider/));
    expect(host.openHostSpace).not.toHaveBeenCalled();
    expect(createClaudeCodeHost).not.toHaveBeenCalled();
    expect(host.openAgentEndpoint).not.toHaveBeenCalled();
  });

  it("checks the chosen provider and install before opening a listener", async () => {
    const space = tempDir();
    await dev(space, ...flags, "--port", "4567");
    expect(createClaudeCodeHost).toHaveBeenCalledWith(space, "adapter", "personal");
    expect(createClaudeCodeHost).toHaveBeenCalledBefore(vi.mocked(host.openAgentEndpoint));
    expect(agentSetup(space, 4567).hosts()).toStrictEqual({ editorSandbox: true, claudeCode, codex: undefined });
  });

  it("uses only the selected Claude profile even when an API key is available", async () => {
    const space = tempDir();
    const profile = tempDir();
    await dev(space, "--claude-code", "adapter", "--claude-profile", profile);
    expect(createClaudeCodeHost).toHaveBeenCalledExactlyOnceWith(space, "adapter", { profile });
    expect(createClaudeCodeHost).toHaveBeenCalledBefore(vi.mocked(host.openAgentEndpoint));
    expect(agentSetup(space).hosts()).toStrictEqual({ editorSandbox: true, claudeCode, codex: undefined });
  });

  it("stops before listening if the CLI login cannot be verified", async () => {
    vi.mocked(createClaudeCodeHost).mockRejectedValueOnce(new Error("Sign in to Claude"));
    await dev(tempDir(), "--claude-code", "adapter", "--claude-profile", tempDir());
    expect(createClaudeCodeHost).toHaveBeenCalledOnce();
    expect(process.exitCode).toBe(1);
    expect(host.openAgentEndpoint).not.toHaveBeenCalled();
    expect(createEditorServer).not.toHaveBeenCalled();
  });

  it("opens neither listener if the host rejects the configuration", async () => {
    vi.mocked(createClaudeCodeHost).mockRejectedValueOnce(new Error("Missing adapter"));
    await dev(tempDir(), ...flags);
    expect(console.error).toHaveBeenCalledWith("Missing adapter");
    expect(process.exitCode).toBe(1);
    expect(host.openAgentEndpoint).not.toHaveBeenCalled();
    expect(createEditorServer).not.toHaveBeenCalled();
  });
});
