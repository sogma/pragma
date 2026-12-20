import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createClaudeCodeHost } from "../../src/cli/claudeCode.ts";
import * as host from "../../src/cli/hostSpace.ts";
import { createProgram } from "../../src/cli/index.ts";
import { setCredentialHost } from "../../src/config/credentials.ts";
import { createEditorServer } from "../../src/server/createServer.ts";
import * as jobs from "../../src/server/jobRunner.ts";
import * as tasks from "../../src/server/scheduledTasks.ts";
import { isolateConfig, tempDir } from "../support/isolation.ts";

vi.mock("../../src/cli/claudeCode.ts", () => ({ createClaudeCodeHost: vi.fn() }));
vi.mock("../../src/server/createServer.ts", () => ({
  createEditorServer: vi.fn(async () => ({ listen: vi.fn(), printUrls: vi.fn() })),
}));

const endpoint = { apply: vi.fn(), port: vi.fn(), close: vi.fn(), dropToken: vi.fn() };
const claudeCode = { available: vi.fn(), run: vi.fn() };
const flags = ["--claude-code", "adapter", "--claude-provider", "personal"];

async function dev(...args: string[]) {
  await createProgram()
    .exitOverride()
    .parseAsync(["node", "pragma", "dev", ...args]);
}

beforeEach(() => {
  isolateConfig();
  vi.clearAllMocks();
  vi.mocked(createClaudeCodeHost).mockResolvedValue(claudeCode);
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
    expect(commands.find((command) => command.name() === "start")?.helpInformation()).not.toContain("--claude");
  });

  it("starts the ordinary editor without an agent or sandbox by default", async () => {
    await dev(tempDir());
    expect(createClaudeCodeHost).not.toHaveBeenCalled();
    expect(createEditorServer).toHaveBeenCalledWith(expect.anything(), {
      port: host.EDITOR_PORT,
      agentEndpoint: endpoint,
    });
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
    expect(createEditorServer).toHaveBeenCalledWith(expect.anything(), {
      port: 4567,
      agentEndpoint: endpoint,
      editorSandbox: true,
      claudeCode,
    });
  });

  it("uses only the selected Claude profile even when an API key is available", async () => {
    const space = tempDir();
    const profile = tempDir();
    await dev(space, "--claude-code", "adapter", "--claude-profile", profile);
    expect(createClaudeCodeHost).toHaveBeenCalledExactlyOnceWith(space, "adapter", { profile });
    expect(createClaudeCodeHost).toHaveBeenCalledBefore(vi.mocked(host.openAgentEndpoint));
    expect(createEditorServer).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ editorSandbox: true, claudeCode }),
    );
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
