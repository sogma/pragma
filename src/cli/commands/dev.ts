import { resolve } from "node:path";
import type { Command } from "commander";
import { setCredentialHost } from "../../config/credentials.ts";
import { loadGlobalConfig } from "../../config/loadConfig.ts";
import { isSourceCheckout } from "../../server/builtApp.ts";
import { moveCanvasStarts } from "../../server/generationLog.ts";
import { resumeJobs } from "../../server/jobRunner.ts";
import type { AcpHost, ClaudeCodeHost } from "../../server/routes/shared.ts";
import { startScheduledTasks } from "../../server/scheduledTasks.ts";
import { createServedSpace } from "../../server/servedSpace.ts";
import { localAgents } from "../agentSettings.ts";
import { EDITOR_PORT, moveLibraries, openAgentEndpoint, openHostSpace } from "../hostSpace.ts";

interface DevOptions {
  port: string;
  claudeCode?: string;
  claudeProvider?: string;
  claudeProfile?: string;
  codex?: string;
  codexProfile?: string;
}

export function registerDevCommand(program: Command): void {
  program
    .command("dev [spacePath]")
    .description("Start the editor from source, with hot reload, for working on Pragma itself")
    .option("--port <port>", "port to listen on; each port keeps its own browser settings", String(EDITOR_PORT))
    .option("--claude-code <adapter-prefix>", "enable the editor sandbox and Claude Code using this adapter install")
    .option("--claude-provider <id>", "choose the Anthropic provider for --claude-code (API billing applies)")
    .option("--claude-profile <dir>", "use a dedicated Claude CLI subscription login with --claude-code")
    .option("--codex <adapter-prefix>", "enable the editor sandbox and Codex using this adapter install")
    .option("--codex-profile <dir>", "use a dedicated ChatGPT login with --codex (quota or credits may apply)")
    .action(async (spacePathArg: string | undefined, options: DevOptions) => {
      if (!isSourceCheckout()) {
        console.error("pragma dev runs only from a clone of Pragma's source. To open a space, run pragma start.");
        process.exitCode = 1;
        return;
      }
      const { claudeCode: prefix, claudeProvider: provider, claudeProfile: profile } = options;
      if (
        (prefix !== undefined || provider !== undefined || profile !== undefined) &&
        (!prefix?.trim() || !(provider ?? profile)?.trim() || (provider !== undefined && profile !== undefined))
      ) {
        console.error(
          "Use --claude-code <adapter-prefix> with exactly one of --claude-provider <id> or --claude-profile <dir>.",
        );
        process.exitCode = 1;
        return;
      }
      const { codex: codexPrefix, codexProfile } = options;
      if (
        (codexPrefix !== undefined || codexProfile !== undefined) &&
        (!codexPrefix?.trim() || !codexProfile?.trim())
      ) {
        console.error("Use --codex <adapter-prefix> with --codex-profile <dir>.");
        process.exitCode = 1;
        return;
      }
      setCredentialHost("local");
      const target = await openHostSpace(loadGlobalConfig(), spacePathArg, false);
      if (!target) return;
      await moveLibraries();
      await moveCanvasStarts();
      const served = createServedSpace(target);
      let codex: AcpHost | undefined;
      let claudeCode: ClaudeCodeHost | undefined;
      try {
        if (codexPrefix && codexProfile) {
          // Each version probe mounts the adapter's entire node_modules.
          // Neither adapter may see the other agent's login.
          if (prefix) {
            const { assertAgentRuntime } = await import("../../server/workArea/sandboxStore.ts");
            assertAgentRuntime([resolve(codexProfile)], [resolve(prefix, "node_modules")]);
            if (profile) assertAgentRuntime([resolve(profile)], [resolve(codexPrefix, "node_modules")]);
          }
          const { createCodexHost } = await import("../codexHost.ts");
          codex = await createCodexHost(served.root(), codexPrefix, codexProfile);
        }
        const auth = profile === undefined ? provider : { profile };
        if (prefix && auth) {
          const { createClaudeCodeHost } = await import("../claudeCode.ts");
          claudeCode = await createClaudeCodeHost(served.root(), prefix, auth);
        }
      } catch (error) {
        console.error(error instanceof Error ? error.message : "Could not start the selected agent.");
        process.exitCode = 1;
        return;
      }
      const agentEndpoint = await openAgentEndpoint(served);

      // Loaded here, not imported at the top: Vite is a dev dependency, and
      // every other command must run without it installed.
      const { createEditorServer } = await import("../../server/createServer.ts");
      const server = await createEditorServer(served, {
        agentEndpoint,
        port: Number(options.port),
        agents: localAgents({ claudeCode, codex }),
      });
      await server.listen();
      server.printUrls();
      resumeJobs();
      startScheduledTasks();
    });
}
