import { createHash } from "node:crypto";
import { accessSync, constants, lstatSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import type { SetupAgent } from "../protocol/agentSetup.ts";
import { pragmaVersion } from "../server/version.ts";
import type { AcpLaunch } from "../server/workArea/acpAdapter.ts";
import { assertAgentCommand, assertAgentLocation, assertAgentRuntime } from "../server/workArea/sandboxStore.ts";
import { registeredAgentRoots } from "./acpSetup.ts";
import type { AgentCommand } from "./agentLogin.ts";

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

function searchPath(agent: SetupAgent) {
  const paths = (process.env.PATH ?? "").split(delimiter).filter(isAbsolute);
  paths.push(join(homedir(), ".local", "bin"));
  if (process.platform === "darwin") paths.push("/opt/homebrew/bin", "/usr/local/bin");
  if (process.platform === "win32" && process.env.APPDATA) paths.push(join(process.env.APPDATA, "npm"));
  if (agent === "antigravity" && process.platform === "win32" && process.env.LOCALAPPDATA)
    paths.push(join(process.env.LOCALAPPDATA, "agy", "bin"));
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
  const program = agent === "antigravity" ? "agy" : agent;
  const name = platform === "win32" ? `${program}.exe` : program;
  for (const dir of paths) {
    const file = executable(join(dir, name));
    // The directory's real path: a version manager can give every terminal
    // its own link to one folder.
    const found = (binary: string) => ({
      binary,
      location: join(realpathSync.native(dir), file ? name : `${agent}.cmd`),
    });
    if (file && !/\.[cm]?js$/i.test(file)) return found(file);
    if (agent !== "codex" || (!file && platform !== "win32")) continue;
    const pkg = file ? dirname(dirname(file)) : join(dir, "node_modules", "@openai", "codex");
    const native = `codex-${platform}-${process.arch}`;
    const target = `${architecture}-${targets[platform]}`;
    for (const root of [join(pkg, "node_modules", "@openai", native), join(dirname(pkg), native), pkg]) {
      const binary = executable(join(root, "vendor", target, "bin", name));
      if (binary) return found(binary);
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
    ...(agent === "antigravity" ? [] : [agent === "claude" ? "CLAUDE_CONFIG_DIR" : "CODEX_HOME"]),
  ]) {
    const value = process.env[key];
    if (value) env[key] = value;
  }
  return env;
}

function digest(parts: string[]) {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

// AppRun gives Electron and its adapters a fresh mount on each launch. A
// child process started from a different installation may inherit the same
// variables, so only the bundled pair counts as running from the image.
function appImage(node: string, adapters: string) {
  const { APPDIR, APPIMAGE } = process.env;
  if (
    process.platform !== "linux" ||
    !process.versions.electron ||
    !APPDIR ||
    !APPIMAGE ||
    !isAbsolute(APPIMAGE) ||
    dirname(node) !== APPDIR ||
    adapters !== join(APPDIR, "resources/app.asar.unpacked/dist/agents")
  )
    return;
  return { dir: APPDIR, file: realpathSync.native(APPIMAGE) };
}

function bundledAdapters() {
  const root = resolve(import.meta.dirname, "../..");
  const resources = process.versions.electron && root.endsWith("app.asar") ? `${root}.unpacked` : root;
  return join(resources, "dist", "agents");
}

export function nativeAgent(agent: SetupAgent, cwd: string, adapters = bundledAdapters()) {
  const node = realpathSync.native(process.execPath);
  const image = appImage(node, adapters);
  const paths = searchPath(agent);
  // AppRun prepends these two mount paths to the user's search path.
  if (image && paths[0] === image.dir && paths[1] === join(image.dir, "usr/sbin")) paths.splice(0, 2);
  // npm prepends the checkout's build dependencies to PATH. The adapter's
  // CLI can lag the user's installation and lack isolated text sessions.
  const local = paths.indexOf(resolve(import.meta.dirname, "../../node_modules/.bin"));
  if (agent === "codex" && local !== -1) paths.push(...paths.splice(local, 1));
  const found = findCli(agent, paths);
  if (!found) return;
  const cli = found.binary;
  const env = environment(agent, paths);
  const roots = registeredAgentRoots();
  assertAgentCommand(found.location, roots);
  const { ino, size, mtimeNs } = statSync(cli, { bigint: true });
  const build = digest([pragmaVersion, cli, String(ino), String(size), String(mtimeNs)]);
  const command: AgentCommand = { executable: cli, cwd, env };
  if (agent === "antigravity") {
    assertAgentRuntime([cli], roots);
    // Share one private Pragma profile across spaces. Both login and ACP
    // must stay independent of the terminal's account and desktop keyring.
    delete env.XDG_CONFIG_HOME;
    env.HOME = env.USERPROFILE = cwd;
    env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE = "1";
    env.AGY_CLI_DISABLE_AUTO_UPDATE = "true";
    const fingerprint = digest([agent, found.location, cwd]);
    function launch(session: string): AcpLaunch {
      const sessionCwd = session === cwd ? join(cwd, "models") : session;
      return {
        executable: cli,
        args: ["acp", "--disable-telemetry", "--include-default-customizations=false"],
        cwd: sessionCwd,
        sessionCwd,
        env,
      };
    }
    return { command, location: found.location, fingerprint, build, launch };
  }
  const bundled = join(adapters, `${agent}.mjs`);
  const adapter = realpathSync.native(bundled);
  if (image && adapter !== bundled) throw new Error("The AppImage adapter moved.");
  const configured = agent === "claude" ? env.CLAUDE_CONFIG_DIR : env.CODEX_HOME;
  const config = configured ?? join(homedir(), `.${agent}`);
  if (!isAbsolute(config)) throw new Error("The agent home must be an absolute path.");
  const profile = lstatSync(config, { throwIfNoEntry: false })
    ? realpathSync.native(config)
    : join(realpathSync.native(dirname(config)), basename(config));
  if (lstatSync(profile, { throwIfNoEntry: false })) assertAgentRuntime([profile], roots);
  else assertAgentLocation(profile, roots);
  assertAgentRuntime(image ? [node, cli, adapter, image.file] : [node, cli, adapter], roots);
  const options: Record<string, string> =
    agent === "claude"
      ? {
          CLAUDE_CODE_EXECUTABLE: cli,
          CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
          CLAUDE_CODE_DISABLE_FILE_MENTIONS: "1",
          DISABLE_AUTOUPDATER: "1",
          ENABLE_CLAUDEAI_MCP_SERVERS: "false",
          ENABLE_TOOL_SEARCH: "false",
          CLAUDE_AGENT_ACP_PROTOCOL: "v1",
        }
      : { CODEX_PATH: cli, CODEX_CONFIG: codexConfig, INITIAL_AGENT_MODE: "read-only", NO_BROWSER: "1" };
  if (process.versions.electron) options.ELECTRON_RUN_AS_NODE = "1";
  // The approval names the command and its settings folder. Updates to the
  // app, Pragma or Node replace files, and PATH differs between terminals,
  // so an approval bound to any of those would expire on its own.
  const fingerprint = digest([agent, found.location, profile]);
  function launch(session: string, sdk?: string): AcpLaunch {
    return {
      executable: node,
      args: [adapter],
      cwd: session,
      sessionCwd: session,
      env: { ...env, ...options, ...(sdk && { PRAGMA_CLAUDE_SDK: sdk }) },
    };
  }
  return { command, location: found.location, fingerprint, build, launch };
}
