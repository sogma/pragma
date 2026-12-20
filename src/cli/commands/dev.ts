import type { Command } from "commander";
import { setCredentialHost } from "../../config/credentials.ts";
import { loadGlobalConfig } from "../../config/loadConfig.ts";
import { isSourceCheckout } from "../../server/builtApp.ts";
import { resumeJobs } from "../../server/jobRunner.ts";
import type { ClaudeCodeHost } from "../../server/routes/shared.ts";
import { startScheduledTasks } from "../../server/scheduledTasks.ts";
import { createServedSpace } from "../../server/servedSpace.ts";
import { EDITOR_PORT, moveLibraries, openAgentEndpoint, openHostSpace } from "../hostSpace.ts";

interface DevOptions {
  port: string;
  claudeCode?: string;
  claudeProvider?: string;
  claudeProfile?: string;
}

export function registerDevCommand(program: Command): void {
  program
    .command("dev [spacePath]")
    .description("Start the editor from source, with hot reload, for working on Pragma itself")
    .option("--port <port>", "port to listen on; each port keeps its own browser settings", String(EDITOR_PORT))
    .option("--claude-code <adapter-prefix>", "enable the editor sandbox and Claude Code using this adapter install")
    .option("--claude-provider <id>", "choose the Anthropic provider for --claude-code (API billing applies)")
    .option("--claude-profile <dir>", "use a dedicated Claude CLI subscription login with --claude-code")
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
      setCredentialHost("local");
      const target = await openHostSpace(loadGlobalConfig(), spacePathArg, false);
      if (!target) return;
      await moveLibraries();
      const served = createServedSpace(target);
      let claudeCode: ClaudeCodeHost | undefined;
      const auth = profile === undefined ? provider : { profile };
      if (prefix && auth) {
        try {
          const { createClaudeCodeHost } = await import("../claudeCode.ts");
          claudeCode = await createClaudeCodeHost(served.root(), prefix, auth);
        } catch (error) {
          console.error(error instanceof Error ? error.message : "Could not start Claude Code.");
          process.exitCode = 1;
          return;
        }
      }
      const agentEndpoint = await openAgentEndpoint(served);

      // Loaded here, not imported at the top: Vite is a dev dependency, and
      // every other command must run without it installed.
      const { createEditorServer } = await import("../../server/createServer.ts");
      const server = await createEditorServer(served, {
        agentEndpoint,
        port: Number(options.port),
        ...(claudeCode && { editorSandbox: true, claudeCode }),
      });
      await server.listen();
      server.printUrls();
      resumeJobs();
      startScheduledTasks();
    });
}
