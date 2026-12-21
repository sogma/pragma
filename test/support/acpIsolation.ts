import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readlinkSync, rmSync } from "node:fs";
import { networkInterfaces, tmpdir } from "node:os";
import { join, resolve } from "node:path";

const net = readlinkSync("/proc/self/ns/net");

export function checkTrialConsent(cli: "claude" | "codex", prefix: string, profile: string) {
  const script = join(import.meta.dirname, `../../scripts/${cli}-trial.mjs`);
  const args = [prefix, profile];
  for (const flags of [args, ["--live-one-turn", ...args, "extra"], ["--live-one-turn", ...args]]) {
    const piped = spawnSync(process.execPath, [script, ...flags], {
      input: "SEND\n",
      encoding: "utf8",
      timeout: 10_000,
    });
    assert.equal(piped.status, 2);
    assert.match(piped.stderr, flags.length === 3 ? /private interactive terminal/ : /Usage/);
  }
}

// Isolate the host too. A transport mistake in the real launcher must
// never give this exercise a route to a provider.
function exercise(prefix: string, cli: "claude" | "codex", variant: string) {
  const base = mkdtempSync(join(tmpdir(), "pragma-acp-"));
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
          variant,
        ],
        {
          stdio: "inherit",
          env: {
            PATH: process.env.PATH,
            HOME: join(base, "home"),
            PRAGMA_CONFIG_DIR: join(base, "config"),
            [cli === "claude" ? "ANTHROPIC_API_KEY" : "OPENAI_API_KEY"]: "host-only-test-key",
          },
        },
      );
    }
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}

export async function isolatedAcpTest(
  cli: "claude" | "codex",
  run: (space: string, start: boolean, prefix: string, sockets: string, variant: string) => Promise<void>,
  variants = ["default"],
) {
  const [, , prefix, phase, base, parentNet, variant] = process.argv;
  assert(prefix, `Pass a dedicated npm prefix containing the ${cli} ACP adapter.`);
  if (!phase) {
    for (const name of variants) exercise(prefix, cli, name);
    return;
  }
  assert(variants.includes(variant));
  assert(phase === "stage" || phase === "resume");
  assert.notEqual(net, parentNet);
  assert.deepEqual(Object.keys(networkInterfaces()), ["lo"]);
  assert.equal(process.env.PRAGMA_CONFIG_DIR, join(base, "config"));
  const sockets = join(base, phase);
  mkdirSync(sockets, { mode: 0o700 });
  await run(join(base, "space"), phase === "stage", prefix, sockets, variant);
}
