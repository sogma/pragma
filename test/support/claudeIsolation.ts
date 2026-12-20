// Linux integration exercise. Supply a dedicated npm prefix containing
// @agentclientprotocol/claude-agent-acp. The host and agent share a fresh
// loopback network. Only the agent's private home survives its process.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readlinkSync, realpathSync, rmSync } from "node:fs";
import { networkInterfaces, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { AcpLaunch } from "../../src/server/workArea/acpAdapter.ts";

const net = readlinkSync("/proc/self/ns/net");
const command = (name: string) => realpathSync(execFileSync("which", [name], { encoding: "utf8" }).trim());

function exercise(prefix: string) {
  const base = mkdtempSync(join(tmpdir(), "pragma-claude-"));
  try {
    mkdirSync(join(base, "home"));
    mkdirSync(join(base, "empty"));
    mkdirSync(join(base, "space"));
    for (const phase of ["stage", "resume"]) {
      execFileSync(
        "unshare",
        [
          "--user",
          "--map-root-user",
          "--mount-proc",
          "--net",
          "--pid",
          "--ipc",
          "--uts",
          "--fork",
          "--kill-child=KILL",
          "/bin/sh",
          "-ec",
          'ip link set lo up; exec "$@"',
          "sh",
          process.execPath,
          process.argv[1],
          resolve(prefix),
          phase,
          base,
          net,
        ],
        { stdio: "inherit", env: { PATH: process.env.PATH, PRAGMA_CONFIG_DIR: join(base, "config") } },
      );
    }
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}

function launcher(base: string, prefix: string, url: string, empty: boolean) {
  const env = {
    PATH: "/bin",
    HOME: "/home/agent",
    CLAUDE_CODE_EXECUTABLE: "/bin/claude",
    ANTHROPIC_API_KEY: "test-only",
    ANTHROPIC_BASE_URL: url,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    DISABLE_AUTOUPDATER: "1",
    ENABLE_TOOL_SEARCH: "false",
    CLAUDE_AGENT_ACP_PROTOCOL: "v1",
  };
  const modules = realpathSync(join(prefix, "node_modules"));
  const entry = "@agentclientprotocol/claude-agent-acp/dist/index.js";
  assert.equal(realpathSync(join(modules, entry)), join(modules, entry));
  const binds = [
    "--unshare-all",
    "--share-net",
    "--die-with-parent",
    "--new-session",
    "--clearenv",
    "--ro-bind",
    "/lib/x86_64-linux-gnu",
    "/lib/x86_64-linux-gnu",
    "--ro-bind",
    "/lib64",
    "/lib64",
    "--proc",
    "/proc",
    "--dev",
    "/dev",
    "--tmpfs",
    "/tmp",
    "--dir",
    "/work",
    "--chdir",
    "/work",
    "--bind",
    join(base, empty ? "empty" : "home"),
    "/home/agent",
    "--ro-bind",
    process.execPath,
    "/bin/node",
    "--ro-bind",
    command("claude"),
    "/bin/claude",
    "--ro-bind",
    modules,
    "/node_modules",
    ...Object.entries(env).flatMap(([k, v]) => ["--setenv", k, v]),
  ];
  const executable = command("bwrap");
  execFileSync(
    executable,
    [
      ...binds,
      "/bin/node",
      "-e",
      'if(process.argv.slice(1).some(require("node:fs").existsSync))process.exit(1)',
      join(base, "space"),
      join(base, "config"),
      process.cwd(),
      "/bin/sh",
    ],
    { env: {} },
  );
  return {
    executable,
    args: [...binds, "/bin/node", `/node_modules/${entry}`],
    env: {},
    cwd: base,
    sessionCwd: "/work",
    timeoutMs: 45000,
  };
}

export async function isolatedClaudeTest(
  run: (space: string, start: boolean, launch: (url: string, empty?: boolean) => AcpLaunch) => Promise<void>,
) {
  const [, , prefix, phase, base, parentNet] = process.argv;
  assert(prefix, "Pass a dedicated npm prefix containing @agentclientprotocol/claude-agent-acp.");
  if (!phase) return exercise(prefix);
  assert(phase === "stage" || phase === "resume");
  assert.notEqual(net, parentNet);
  assert.deepEqual(Object.keys(networkInterfaces()), ["lo"]);
  assert.equal(process.env.PRAGMA_CONFIG_DIR, join(base, "config"));
  await run(join(base, "space"), phase === "stage", (url, empty = false) => launcher(base, prefix, url, empty));
}
