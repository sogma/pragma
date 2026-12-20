import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readlinkSync, rmSync } from "node:fs";
import { networkInterfaces, tmpdir } from "node:os";
import { join, resolve } from "node:path";

const net = readlinkSync("/proc/self/ns/net");

// Isolate the host too. A transport mistake in the real launcher must
// never give this exercise a route to a provider.
function exercise(prefix: string) {
  const base = mkdtempSync(join(tmpdir(), "pragma-claude-"));
  try {
    mkdirSync(join(base, "space"));
    mkdirSync(join(base, "home"));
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
        {
          stdio: "inherit",
          env: {
            PATH: process.env.PATH,
            HOME: join(base, "home"),
            PRAGMA_CONFIG_DIR: join(base, "config"),
            ANTHROPIC_API_KEY: "host-only-test-key",
          },
        },
      );
    }
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}

export async function isolatedClaudeTest(run: (space: string, start: boolean, prefix: string) => Promise<void>) {
  const [, , prefix, phase, base, parentNet] = process.argv;
  assert(prefix, "Pass a dedicated npm prefix containing @agentclientprotocol/claude-agent-acp.");
  if (!phase) return exercise(prefix);
  assert(phase === "stage" || phase === "resume");
  assert.notEqual(net, parentNet);
  assert.deepEqual(Object.keys(networkInterfaces()), ["lo"]);
  assert.equal(process.env.PRAGMA_CONFIG_DIR, join(base, "config"));
  await run(join(base, "space"), phase === "stage", prefix);
}
