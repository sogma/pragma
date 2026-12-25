import { randomBytes } from "node:crypto";
import { lstatSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { writeHostStateFile } from "../config/hostStateFile.ts";
import type { AcpLaunch } from "../server/workArea/acpAdapter.ts";
import { check } from "../server/workArea/spaceSnapshot.ts";
import { verifyAntigravityAgent } from "./agentLogin.ts";

// The CLI can approve operations without asking the ACP client. Block its
// native file, browser and command actions even inside the working folder.
const settings = {
  auth: { type: "oauth-personal" },
  agentMode: "",
  toolPermission: "request-review",
  permissions: {
    allow: ["mcp(pragma/*)"],
    deny: ["read_file(*)", "write_file(*)", "command(*)", "read_url(*)", "execute_url(*)"],
  },
};

function directory(path: string, privateMode: boolean) {
  const unsafe = "Check the private Antigravity profile folder.";
  if (!lstatSync(path, { throwIfNoEntry: false })) mkdirSync(path, { mode: 0o700 });
  const stat = lstatSync(path);
  check(stat.isDirectory(), "storage", unsafe);
  if (process.getuid) check(stat.uid === process.getuid() && (!privateMode || !(stat.mode & 0o077)), "storage", unsafe);
}

export function prepareAntigravityProfile(home: string) {
  const gemini = join(home, ".gemini");
  const profile = join(gemini, "antigravity-cli");
  for (const path of [home, gemini, profile, join(home, "models")]) directory(path, true);
  writeHostStateFile(join(profile, "settings.json"), settings, { mode: 0o600 });
}

// An empty MCP list alone leaves the built-in tools available. Install a
// single-use agent in the private profile so discovery works in an empty
// working directory without trusting workspace customizations.
export async function withAntigravityGeneration(
  home: string,
  launch: AcpLaunch,
  signal: AbortSignal,
  run: (isolated: AcpLaunch) => Promise<string>,
) {
  const config = join(home, ".gemini", "config");
  const agents = join(config, "agents");
  directory(config, false);
  directory(agents, false);
  const name = `pragma-generate-${randomBytes(8).toString("hex")}`;
  const cwd = join(home, name);
  const file = join(agents, `${name}.md`);
  const definition = `---
name: ${name}
description: Produce one text response from the supplied prompt and images.
tools: []
mcpServers: []
inheritMcp: false
inheritCustomizations: false
excludeDefaultComponents: true
mainAgent: true
subagent: false
commandExecutionPolicy: "off"
---

Respond to the request using only the supplied text and images.
`;
  mkdirSync(cwd, { mode: 0o700 });
  try {
    writeFileSync(file, definition, { mode: 0o600, flag: "wx" });
    try {
      const isolated = { ...launch, args: [...launch.args, "--agent", name], cwd, sessionCwd: cwd };
      await verifyAntigravityAgent(isolated, name, signal);
      return await run(isolated);
    } finally {
      rmSync(file, { force: true });
    }
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}
