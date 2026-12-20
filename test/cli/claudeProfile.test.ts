import { chmodSync, linkSync, mkdirSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkClaudeProfile, hasClaudeSubscription, openClaudeProfile } from "../../src/cli/claudeProfile.ts";
import { isolateConfig, tempDir } from "../support/isolation.ts";

const account = { loggedIn: true, authMethod: "claude.ai", apiProvider: "firstParty", subscriptionType: "max" };

describe("Claude login confirmation", () => {
  it("requires a positive subscription result from the native CLI", () => {
    expect(hasClaudeSubscription(JSON.stringify(account))).toBe(true);
    expect(hasClaudeSubscription("unreadable")).toBe(false);
    expect(hasClaudeSubscription("null")).toBe(false);
    expect(hasClaudeSubscription("{}")).toBe(false);
  });

  it.each([
    { loggedIn: false },
    { loggedIn: "true" },
    { authMethod: "oauth_token" },
    { authMethod: "api_key" },
    { apiProvider: "bedrock" },
    { apiKeySource: "apiKeyHelper" },
    { apiKeySource: "ANTHROPIC_API_KEY" },
    { tokenSource: "inherited" },
    { subscriptionType: " " },
    { subscriptionType: null },
  ])("refuses ambiguous or mixed billing with %o", (override) => {
    expect(hasClaudeSubscription(JSON.stringify({ ...account, ...override }))).toBe(false);
  });
});

describe.skipIf(process.platform !== "linux")("isolated Claude login", () => {
  beforeEach(() => {
    isolateConfig();
    vi.stubEnv("HOME", tempDir());
    vi.stubEnv("CLAUDE_CONFIG_DIR", tempDir());
  });
  afterEach(() => vi.unstubAllEnvs());

  function fixture(profile = tempDir()) {
    const file = join(profile, ".credentials.json");
    writeFileSync(file, "fixture", { mode: 0o600 });
    return { profile, file };
  }

  it("pins the verified login across replacement without passing host environment variables", async () => {
    const { profile, file } = fixture();
    const handle = await openClaudeProfile(profile, []);
    try {
      renameSync(file, join(profile, "moved"));
      writeFileSync(file, "other");
      vi.stubEnv("ANTHROPIC_API_KEY", "host-only");
      const script = `
        if (process.env.ANTHROPIC_API_KEY || require("node:fs").readFileSync(3, "utf8") !== "fixture") process.exit(1);
        if (process.argv.slice(1).join(" ") !== "/bin/claude auth status --json") process.exit(1);
        console.log('${JSON.stringify(account)}');
      `;
      await checkClaudeProfile(process.execPath, ["-e", script], handle.fd, new AbortController().signal);
    } finally {
      await handle.close();
    }
  });

  it.each([
    'console.log("personal-id"); console.error("personal-id")',
    `console.log('${JSON.stringify({ ...account, email: "personal-id" })}'); process.exitCode = 1`,
    `console.log('${JSON.stringify(account)}');console.log(" ".repeat(20000))`,
  ])("suppresses CLI output on a failed or invalid probe", async (script) => {
    const handle = await openClaudeProfile(fixture().profile, []);
    try {
      const failed = checkClaudeProfile(process.execPath, ["-e", script], handle.fd, new AbortController().signal);
      await expect(failed).rejects.toThrow(/could not confirm a subscription/);
      await expect(failed).rejects.not.toThrow(/personal-id/);
    } finally {
      await handle.close();
    }
  });

  it("rejects the default, inherited and in-space profiles", async () => {
    const personal = join(String(process.env.HOME), ".claude");
    mkdirSync(personal, { mode: 0o700 });
    await expect(openClaudeProfile(fixture(personal).profile, [])).rejects.toThrow();
    await expect(openClaudeProfile(fixture(process.env.CLAUDE_CONFIG_DIR).profile, [])).rejects.toThrow();
    const root = tempDir();
    const profile = join(root, "profile");
    mkdirSync(profile, { mode: 0o700 });
    await expect(openClaudeProfile(fixture(profile).profile, [root])).rejects.toThrow();
  });

  it("refuses a missing login, aliases and group-readable files or directories", async () => {
    await expect(openClaudeProfile(tempDir(), [])).rejects.toThrow(/claude auth login/);
    const { profile, file } = fixture();
    const alias = join(tempDir(), "alias");
    symlinkSync(profile, alias);
    await expect(openClaudeProfile(alias, [])).rejects.toThrow();
    const linked = tempDir();
    symlinkSync(file, join(linked, ".credentials.json"));
    await expect(openClaudeProfile(linked, [])).rejects.toThrow();
    chmodSync(profile, 0o750);
    await expect(openClaudeProfile(profile, [])).rejects.toThrow();
    chmodSync(profile, 0o700);
    chmodSync(file, 0o640);
    await expect(openClaudeProfile(profile, [])).rejects.toThrow();
    chmodSync(file, 0o600);
    linkSync(file, join(profile, "second"));
    await expect(openClaudeProfile(profile, [])).rejects.toThrow();
  });
});
