import { randomUUID } from "node:crypto";
import type { Socket } from "node:net";
import { join } from "node:path";
import { type AcpLaunch, createAcpAdapter } from "../server/workArea/acpAdapter.ts";
import { type AgentAdapter, createAgentHost } from "../server/workArea/agentHost.ts";
import { createWorkingTree, emptyTree } from "../server/workArea/workingTree.ts";
import { openAcpTunnel } from "./acpTunnel.ts";

export interface TrialTransport {
  certificates: readonly string[];
  dial(host: string, port: number): Socket;
}

export class AcpTrialFailure extends Error {}

// A reply can claim success without calling a tool. Only a read can
// supply the marker, and a collapsed diff could hide a second write.
export async function verifyAcpTrial(adapter: AgentAdapter, signal: AbortSignal) {
  const path = "Draft.md";
  const original = `Mara ${randomUUID()}`;
  const backend = createWorkingTree(new Map([[path, original]]), emptyTree("trial"));
  const thread = backend.thread("trial");
  const set = backend.begin(thread);
  const host = createAgentHost(backend, thread, adapter);
  const turnId = randomUUID();
  const result = await host
    .prompt({
      turnId,
      prompt:
        "Use Pragma's read_space_file to read Draft.md. Then use propose_edit_file once to replace Mara with Mira. Preserve every other character, including the identifier. Make no other changes.",
      signal,
      grants: () => ({ read: [""], edit: [""] }),
    })
    .catch(() => undefined);
  if (signal.aborted || result?.status !== "completed") throw new Error("The agent turn did not finish.");
  const { operations, jobs } = backend.review(set);
  const [edit] = operations;
  if (
    jobs.length ||
    operations.length !== 1 ||
    edit.actor !== "agent" ||
    edit.turnId !== turnId ||
    !edit.callId ||
    edit.changes.length !== 1 ||
    edit.changes[0].path !== path ||
    backend.reviewView(set).readText(path) !== original.replace("Mara", "Mira") ||
    backend.kept().readText(path) !== original
  ) {
    throw new Error("The turn did not stage exactly the requested edit.");
  }
}

export async function runAcpTrial(
  agent: "claude-subscription" | "codex",
  launch: AcpLaunch,
  signal: AbortSignal,
  transport?: TrialTransport,
) {
  const cli = agent === "codex" ? "codex" : "claude";
  const tunnel = await openAcpTunnel(cli, join(launch.cwd, "messages.sock"), signal, transport?.dial);
  let started = false;
  let reads = 0;
  let staged = 0;
  try {
    const adapter = createAcpAdapter(agent, {
      ...launch,
      activity: {
        working() {
          started = true;
        },
        stopping() {},
        tool(result) {
          if (result.kind === "read") reads++;
          if (result.kind === "staged") staged++;
        },
      },
    });
    await verifyAcpTrial(adapter, signal);
  } catch {
    // Provider errors can include account metadata or fragments of a reply.
    throw new AcpTrialFailure(
      started
        ? `The turn failed verification after ${reads} reads and ${staged} staged writes.`
        : "The agent session failed before the prompt.",
    );
  } finally {
    await tunnel.close();
  }
}
