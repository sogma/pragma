import { spawn } from "node:child_process";
import {
  accessSync,
  closeSync,
  constants,
  lstatSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  statfsSync,
} from "node:fs";
import { mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import type { SetupAgent } from "../protocol/agentSetup.ts";
import { assertAgentRuntime } from "../server/workArea/sandboxStore.ts";
import { acpCommand } from "./acpRuntime.ts";
import { registeredAgentRoots } from "./acpSetup.ts";

const adapters: Record<SetupAgent, { label: string; name: string; version: string }> = {
  claude: { label: "Claude Code", name: "@agentclientprotocol/claude-agent-acp", version: "0.118.1" },
  codex: { label: "Codex", name: "@agentclientprotocol/codex-acp", version: "2.16.1" },
};

// The sandbox mounts just the native CLI. A package manager's wrapper
// would need its interpreter and the rest of its install on the host.
function nativeBinary(file: string) {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const header = Buffer.alloc(20);
    return (
      readSync(fd, header) === 20 && header.toString("hex", 0, 6) === "7f454c460201" && header.readUInt16LE(18) === 62
    );
  } finally {
    closeSync(fd);
  }
}

function installed(agent: SetupAgent, prefix: string) {
  const { name, version } = adapters[agent];
  const dir = lstatSync(prefix, { throwIfNoEntry: false });
  if (!dir) return false;
  assertAgentRuntime([prefix], registeredAgentRoots());
  const pkg = join(prefix, "node_modules", name);
  const manifest = join(pkg, "package.json");
  const entry = join(pkg, "dist/index.js");
  if (!dir.isDirectory() || dir.uid !== process.getuid?.() || dir.mode & 0o022) throw new Error();
  for (const file of [entry, manifest]) {
    if (realpathSync.native(file) !== file) throw new Error();
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.nlink !== 1 || (file === manifest && stat.size > 65_536)) throw new Error();
  }
  const data = JSON.parse(readFileSync(manifest, "utf8"));
  if (data.name !== name || data.version !== version) throw new Error();
  return true;
}

export function agentAdapterInstalled(agent: SetupAgent, prefix: string): boolean {
  try {
    return installed(agent, prefix);
  } catch {
    return false;
  }
}

export function hasLoginStorage(): boolean {
  try {
    accessSync("/dev/shm", constants.W_OK | constants.X_OK);
    return statfsSync("/dev/shm").type === 0x01021994;
  } catch {
    return false;
  }
}

export function agentPrerequisite(agent: SetupAgent, prefix: string): string | undefined {
  if (process.platform !== "linux" || process.arch !== "x64") return "Local agents require Linux x86-64.";
  const { label } = adapters[agent];
  const binary = acpCommand(agent);
  if (!binary) return `Install ${label} on this computer and make it available on PATH.`;
  const node = acpCommand("node");
  if (!node) return "Install Node.js 24 or later on this computer.";
  const bwrap = acpCommand("bwrap");
  if (!bwrap) return "Install Bubblewrap with --bind-fd support and make bwrap available on PATH.";
  if (!hasLoginStorage()) return "Sign-in needs writable tmpfs storage at /dev/shm.";
  try {
    if (agent === "codex") accessSync("/usr/bin/flock", constants.X_OK);
  } catch {
    return "Install flock to protect the Codex login.";
  }
  try {
    assertAgentRuntime([node, bwrap, binary], registeredAgentRoots());
    if (!nativeBinary(binary)) return `Install the native Linux x86-64 ${label} executable on PATH.`;
    if (!installed(agent, prefix) && !acpCommand("npm")) return "Install npm to set up the agent adapter.";
  } catch {
    return `Check the ${label} installation and its private adapter folder.`;
  }
}

async function install(agent: SetupAgent, prefix: string, signal: AbortSignal) {
  const parent = dirname(prefix);
  const dir = lstatSync(parent);
  if (prefix !== resolve(prefix) || dir.uid !== process.getuid?.() || dir.mode & 0o077) throw new Error();
  const npm = acpCommand("npm");
  const node = acpCommand("node");
  if (!npm || !node) throw new Error();
  assertAgentRuntime([parent, node, npm], registeredAgentRoots());
  const scratch = await mkdtemp(join(parent, ".install-"));
  try {
    const stage = join(scratch, "adapter");
    await mkdir(stage, { mode: 0o700 });
    signal.throwIfAborted();
    const { name, version } = adapters[agent];
    // Keep the registry, cache, npm configuration and dependency scripts
    // independent of the project, the developer's account and its tokens.
    const child = spawn(
      node,
      [
        npm,
        "install",
        "--prefix",
        stage,
        "--registry=https://registry.npmjs.org/",
        "--ignore-scripts",
        "--save-exact",
        "--no-audit",
        "--no-update-notifier",
        "--no-fund",
        `${name}@${version}`,
      ],
      {
        cwd: stage,
        env: { HOME: scratch, TMPDIR: scratch, PATH: dirname(node), NPM_CONFIG_GLOBALCONFIG: "/dev/null" },
        stdio: "ignore",
        signal,
        killSignal: "SIGKILL",
        timeout: 120_000,
      },
    );
    let failed = false;
    child.on("error", () => {
      failed = true;
    });
    const code = await new Promise<number | null>((resolve) => child.once("close", resolve));
    signal.throwIfAborted();
    if (failed || code !== 0 || !installed(agent, stage)) throw new Error();
    if (!installed(agent, prefix)) await rename(stage, prefix);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

export async function ensureAgentAdapter(agent: SetupAgent, prefix: string, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  const problem = agentPrerequisite(agent, prefix);
  if (problem) throw new Error(problem);
  try {
    if (!installed(agent, prefix)) await install(agent, prefix, signal);
  } catch {
    signal.throwIfAborted();
    throw new Error(`Could not install the ${adapters[agent].label} adapter. Check your connection and try again.`);
  }
}
