import { runCodexTrial } from "../src/cli/codexTrial.ts";
import { trialCommand } from "./acp-trial.mjs";

await trialCommand("codex", runCodexTrial);
