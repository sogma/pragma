import { existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { agentSdkVersion, ensureAgentSdk, installedAgentSdk } from "../../src/cli/agentSdk.ts";
import * as registry from "../../src/server/fetchPublic.ts";
import { isolateConfig, tempDir, tempSpace } from "../support/isolation.ts";

const signal = new AbortController().signal;

function fixture(inSpace = false) {
  isolateConfig();
  const home = realpathSync.native(inSpace ? tempSpace() : tempDir("pragma sdk "));
  vi.stubEnv("HOME", home);
  vi.stubEnv("USERPROFILE", home);
  const base = join(home, ".pragma-agents");
  const file = join(base, `claude-sdk-${agentSdkVersion}`, "sdk.mjs");
  const fetch = vi.spyOn(registry, "fetchPublic").mockResolvedValue({
    bytes: Buffer.from("untrusted"),
    mediaType: "application/gzip",
    url: "https://registry.npmjs.org",
  });
  return { base, file, fetch };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("Claude Agent SDK", () => {
  it("leaves a passive check and a cancelled connection offline and read-only", async () => {
    const { base, fetch } = fixture();
    expect(installedAgentSdk()).toBeUndefined();
    await expect(ensureAgentSdk(AbortSignal.abort())).rejects.toThrow();
    expect(existsSync(base)).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("uses the pinned registry package and refuses an unverified archive", async () => {
    const { file, fetch } = fixture();
    const lock = JSON.parse(readFileSync("package-lock.json", "utf8"));
    const pkg = lock.packages["node_modules/@anthropic-ai/claude-agent-sdk"];
    await expect(ensureAgentSdk(signal)).rejects.toThrow(/verify/);
    expect(agentSdkVersion).toBe(pkg.version);
    expect(fetch.mock.calls[0]?.[0]).toBe(pkg.resolved);
    expect(existsSync(file)).toBe(false);
  });

  it("reuses a verified module offline and detects same-size tampering before launch", async () => {
    const { file, fetch } = fixture();
    mkdirSync(dirname(file), { mode: 0o700, recursive: true });
    const bytes = readFileSync("node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs");
    writeFileSync(file, bytes, { mode: 0o600 });
    const url = pathToFileURL(file).href;
    expect(installedAgentSdk()).toBe(url);
    expect(await ensureAgentSdk(signal)).toBe(url);
    bytes[0] ^= 1;
    writeFileSync(file, bytes);
    expect(installedAgentSdk()).toBeUndefined();
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each(["registered space", "redirected directory"])("refuses a %s before any download", async (kind) => {
    const { base, fetch } = fixture(kind === "registered space");
    if (kind === "redirected directory") symlinkSync(tempDir(), base, "junction");
    await expect(ensureAgentSdk(signal)).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
  });
});
