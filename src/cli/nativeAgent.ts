import { createHash } from "node:crypto";
import { accessSync, constants, lstatSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import type { SetupAgent } from "../protocol/agentSetup.ts";
import type { AcpLaunch } from "../server/workArea/acpAdapter.ts";
import { assertAgentLocation, assertAgentRuntime } from "../server/workArea/sandboxStore.ts";
import { registeredAgentRoots } from "./acpSetup.ts";
import type { AgentCommand } from "./agentLogin.ts";
import { agentSdkVersion } from "./agentSdk.ts";

const architecture = process.arch === "arm64" ? "aarch64" : "x86_64";
const targets = { linux: "unknown-linux-musl", darwin: "apple-darwin", win32: "pc-windows-msvc" };

// Limit the session independently of the user's defaults. The CLI owns
// startup, sign-in and its own settings outside this session.
const codexConfig = JSON.stringify({
  web_search: "disabled",
  features: {
    apps: false,
    plugins: false,
    remote_plugin: false,
    skill_mcp_dependency_install: false,
    image_generation: false,
    hooks: false,
    shell_snapshot: false,
    view_image: false,
    multi_agent_v2: false,
    shell_tool: false,
    unified_exec: false,
  },
  agents: { enabled: false },
  analytics: { enabled: false },
  feedback: { enabled: false },
  otel: { metrics_exporter: "none" },
});

function searchPath() {
  const paths = (process.env.PATH ?? "").split(delimiter).filter(isAbsolute);
  paths.push(join(homedir(), ".local", "bin"));
  if (process.platform === "darwin") paths.push("/opt/homebrew/bin", "/usr/local/bin");
  if (process.platform === "win32" && process.env.APPDATA) paths.push(join(process.env.APPDATA, "npm"));
  return [...new Set(paths)];
}

function executable(path: string) {
  try {
    const file = realpathSync.native(path);
    if (process.platform === "win32" && !/\.exe$/i.test(file)) return;
    if (!statSync(file).isFile()) return;
    accessSync(file, constants.X_OK);
    return file;
  } catch {
    return;
  }
}

// Resolve npm's Codex shim to the native binary. A .cmd file would require
// a command interpreter on Windows and the JS shim needs a separate Node.
function findCli(agent: SetupAgent, paths: string[]) {
  const platform = process.platform;
  if (platform !== "win32" && platform !== "darwin" && platform !== "linux") return;
  const name = platform === "win32" ? `${agent}.exe` : agent;
  for (const dir of paths) {
    const file = executable(join(dir, name));
    if (file && !/\.[cm]?js$/i.test(file)) return file;
    if (agent !== "codex" || (!file && platform !== "win32")) continue;
    const pkg = file ? dirname(dirname(file)) : join(dir, "node_modules", "@openai", "codex");
    const native = `codex-${platform}-${process.arch}`;
    const target = `${architecture}-${targets[platform]}`;
    for (const root of [join(pkg, "node_modules", "@openai", native), join(dirname(pkg), native), pkg]) {
      const binary = executable(join(root, "vendor", target, "bin", name));
      if (binary) return binary;
    }
  }
}

function environment(agent: SetupAgent, paths: string[]) {
  const env: Record<string, string> = { PATH: paths.join(delimiter), HOME: homedir() };
  // Share the native login, keychain and browser. Provider keys, endpoint
  // overrides and interpreter startup hooks must not leak out of the host.
  for (const key of [
    "USER",
    "LOGNAME",
    "USERPROFILE",
    "USERNAME",
    "APPDATA",
    "LOCALAPPDATA",
    "SystemRoot",
    "SystemDrive",
    "WINDIR",
    "ProgramFiles",
    "ProgramFiles(x86)",
    "TEMP",
    "TMP",
    "TMPDIR",
    "LANG",
    "LC_ALL",
    "DISPLAY",
    "WAYLAND_DISPLAY",
    "XDG_RUNTIME_DIR",
    "XDG_CONFIG_HOME",
    "DBUS_SESSION_BUS_ADDRESS",
    agent === "claude" ? "CLAUDE_CONFIG_DIR" : "CODEX_HOME",
  ]) {
    const value = process.env[key];
    if (value) env[key] = value;
  }
  return env;
}

function identity(file: string) {
  const stat = statSync(file, { bigint: true });
  return [file, stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].map(String);
}

function bundledAdapters() {
  const root = resolve(import.meta.dirname, "../..");
  const resources = process.versions.electron && root.endsWith("app.asar") ? `${root}.unpacked` : root;
  return join(resources, "dist", "agents");
}

export function nativeAgent(agent: SetupAgent, cwd: string, adapters = bundledAdapters()) {
  const paths = searchPath();
  // npm prepends the checkout's build dependencies to PATH. The adapter's
  // CLI can lag the user's installation and lack isolated text sessions.
  const local = paths.indexOf(resolve(import.meta.dirname, "../../node_modules/.bin"));
  if (agent === "codex" && local !== -1) paths.push(...paths.splice(local, 1));
  const cli = findCli(agent, paths);
  if (!cli) return;
  const node = realpathSync.native(process.execPath);
  const adapter = realpathSync.native(join(adapters, `${agent}.mjs`));
  const env = environment(agent, paths);
  const configured = agent === "claude" ? env.CLAUDE_CONFIG_DIR : env.CODEX_HOME;
  const config = configured ?? join(homedir(), `.${agent}`);
  if (!isAbsolute(config)) throw new Error("The agent home must be an absolute path.");
  const roots = registeredAgentRoots();
  const profile = lstatSync(config, { throwIfNoEntry: false })
    ? realpathSync.native(config)
    : join(realpathSync.native(dirname(config)), basename(config));
  if (lstatSync(profile, { throwIfNoEntry: false })) assertAgentRuntime([profile], roots);
  else assertAgentLocation(profile, roots);
  assertAgentRuntime([node, cli, adapter], roots);
  const command: AgentCommand = { executable: cli, cwd, env };
  const options: Record<string, string> =
    agent === "claude"
      ? {
          CLAUDE_CODE_EXECUTABLE: cli,
          CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
          DISABLE_AUTOUPDATER: "1",
          ENABLE_CLAUDEAI_MCP_SERVERS: "false",
          ENABLE_TOOL_SEARCH: "false",
          CLAUDE_AGENT_ACP_PROTOCOL: "v1",
        }
      : { CODEX_PATH: cli, CODEX_CONFIG: codexConfig, INITIAL_AGENT_MODE: "read-only", NO_BROWSER: "1" };
  if (process.versions.electron) options.ELECTRON_RUN_AS_NODE = "1";
  const fingerprint = createHash("sha256")
    .update(
      JSON.stringify([
        agent,
        identity(cli),
        identity(node),
        identity(adapter),
        cwd,
        options,
        env.HOME,
        env.PATH,
        config,
        profile,
        agent === "claude" && agentSdkVersion,
      ]),
    )
    .digest("hex");
  function launch(session: string, sdk?: string): AcpLaunch {
    return {
      executable: node,
      args: [adapter],
      cwd: session,
      sessionCwd: session,
      env: { ...env, ...options, ...(sdk && { PRAGMA_CLAUDE_SDK: sdk }) },
    };
  }
  return { command, fingerprint, launch };
}
