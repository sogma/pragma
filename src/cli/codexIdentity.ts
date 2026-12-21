import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import type { Readable, Writable } from "node:stream";
import { z } from "zod";
import { pragmaVersion } from "../server/version.ts";
import type { AcpLaunch } from "../server/workArea/acpAdapter.ts";
import { WorkAreaError } from "../server/workArea/spaceFS.ts";

const id = z.string().regex(/^[^\s\p{Cc}\p{Cs}]+$/u);
const session = z.object({
  sessionId: id,
  isActive: z.literal(true),
  userId: id,
  selectedWorkspaceAccountId: id,
});
const message = z.union([
  z.strictObject({ method: z.string().min(1), params: z.unknown().optional(), emittedAtMs: z.number().optional() }),
  z.strictObject({ id: z.literal(1), result: z.object({}) }),
  z.strictObject({ id: z.literal(2), result: z.object({ activeSessionId: id, sessions: z.tuple([session]) }) }),
]);

async function identify(input: Writable, output: Readable) {
  const send = (body: object) => input.write(`${JSON.stringify(body)}\n`);
  send({
    id: 1,
    method: "initialize",
    params: { clientInfo: { name: "pragma", version: pragmaVersion }, capabilities: { experimentalApi: true } },
  });
  let initialized = false;
  let remaining = 64 * 1024;
  let pending = "";
  const decoder = new TextDecoder("utf-8", { fatal: true });
  for await (const chunk of output) {
    remaining -= chunk.length;
    if (remaining < 0) return;
    const lines = (pending + decoder.decode(chunk, { stream: true })).split("\n");
    pending = lines.pop() ?? "";
    for (const line of lines) {
      const reply = message.parse(JSON.parse(line));
      if ("method" in reply) continue;
      if (reply.id === 1) {
        if (initialized) return;
        initialized = true;
        send({ method: "initialized", params: {} });
        send({ id: 2, method: "accountSession/list", params: { refreshWorkspaceMetadata: false } });
        continue;
      }
      const [active] = reply.result.sessions;
      if (!initialized || active.sessionId !== reply.result.activeSessionId) return;
      // A new sign-in can change the login ID. A workspace switch can
      // keep that same ID while changing who may see the saved thread.
      const pair = [active.userId, active.selectedWorkspaceAccountId];
      return createHash("sha256").update(JSON.stringify(pair)).digest("hex");
    }
  }
}

export function codexIdentity(executable: string, args: string[], fd: number, signal: AbortSignal) {
  return readCodexIdentity({ executable, env: {}, args: [...args, "/bin/codex"], bindFd: fd }, signal);
}

type Command = Pick<AcpLaunch, "executable" | "env"> & Partial<Pick<AcpLaunch, "cwd" | "args" | "bindFd">>;

export async function readCodexIdentity(command: Command, signal: AbortSignal): Promise<string> {
  signal.throwIfAborted();
  try {
    const child = spawn(command.executable, [...(command.args ?? []), "app-server"], {
      env: command.env,
      cwd: command.cwd,
      windowsHide: true,
      stdio: ["pipe", "pipe", "ignore", ...(command.bindFd === undefined ? [] : [command.bindFd])],
      timeout: 8000,
      killSignal: "SIGKILL",
      signal,
    });
    const closed = new Promise<void>((resolve) => child.once("close", () => resolve()));
    const stop = () => child.kill("SIGKILL");
    child.once("error", stop);
    child.stdin?.on("error", stop);
    try {
      const identity = child.stdin && child.stdout && (await identify(child.stdin, child.stdout));
      if (identity) return identity;
    } finally {
      stop();
      await closed;
      signal.throwIfAborted();
    }
  } catch {
    signal.throwIfAborted();
  }
  throw new WorkAreaError("denied", "Codex could not confirm a single ChatGPT account and workspace.");
}
