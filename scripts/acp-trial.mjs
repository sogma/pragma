import { createInterface } from "node:readline";
import { AcpTrialFailure } from "../src/cli/acpTrial.ts";

export async function trialCommand(agent, run) {
  const claude = agent === "claude";
  const name = claude ? "Claude Code" : "Codex";
  const login = claude ? "Claude subscription" : "ChatGPT login";
  const hosts = claude ? "api.anthropic.com and platform.claude.com" : "chatgpt.com and auth.openai.com";

  const [, , action, prefix, profile] = process.argv;
  if (action !== "--live-one-turn" || !prefix?.trim() || !profile?.trim() || process.argv.length !== 5) {
    console.error(`Usage: npm run acp:${agent}:trial -- --live-one-turn <adapter-prefix> <private-directory>`);
    process.exit(2);
  }
  if (!process.stdin.isTTY || !process.stderr.isTTY) {
    console.error("Run the live trial from a private interactive terminal.");
    process.exit(2);
  }

  const stop = new AbortController();
  process.on("SIGINT", () => stop.abort());
  process.on("SIGTERM", () => stop.abort());
  const terminal = createInterface({ input: process.stdin, output: process.stderr, signal: stop.signal });
  terminal.on("SIGINT", () => stop.abort());
  console.error(`Send one synthetic note to ${name} using the dedicated ${login} and its default model.`);
  console.error(`The CLI may refresh the login and contact ${hosts}.`);
  console.error("One turn can make multiple requests and consume quota or credits. There is no spending cap.");
  process.stderr.write("Type SEND to run the trial or press Enter to cancel. ");
  let confirmed = false;
  for await (const line of terminal) {
    confirmed = line === "SEND";
    break;
  }
  terminal.close();
  if (!confirmed || stop.signal.aborted) {
    console.error("Cancelled before connecting.");
    process.exit(2);
  }

  // The ACP SDK may log malformed protocol frames. Only fixed messages
  // from this standalone process should reach the terminal.
  const report = console.error.bind(console);
  console.error = console.warn = () => {};
  const deadline = AbortSignal.timeout(120_000);
  try {
    await run(prefix, profile, AbortSignal.any([stop.signal, deadline]));
    report(`${name} read the synthetic note and staged exactly one verified edit. The original stayed unchanged.`);
  } catch (error) {
    if (stop.signal.aborted) report(`${name} trial cancelled.`);
    else if (deadline.aborted) report(`${name} trial timed out.`);
    else if (error instanceof AcpTrialFailure) report(error.message);
    else report(`${name} trial failed. Check the isolated runtime and the dedicated profile before retrying.`);
    process.exitCode = 1;
  }
}
