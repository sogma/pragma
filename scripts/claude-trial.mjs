import { runClaudeTrial } from "../src/cli/claudeCode.ts";
import { trialCommand } from "./acp-trial.mjs";

await trialCommand("claude", runClaudeTrial);
