import { once } from "node:events";
import { join } from "node:path";
import { runAcpTurn } from "../../src/server/workArea/acpTurn.ts";
import { createEditorSandbox } from "../../src/server/workArea/editorSandbox.ts";

async function pause(at: string): Promise<never> {
  process.send?.(at);
  await once(process, "disconnect");
  process.exit(0);
}

const [root, thread, cwd] = process.argv.slice(2);
const host = createEditorSandbox(root);
if (!host) throw new Error("Missing editor sandbox");
if (cwd) {
  const { backend } = host;
  host.backend = async (check) => {
    const inner = await backend(check);
    return {
      ...inner,
      stage(call, changes, authorize) {
        if (changes.some((change) => change.path === "Second.md")) return pause("second write");
        return inner.stage(call, changes, authorize);
      },
    };
  };
}
await runAcpTurn(
  root,
  host,
  async () => {
    if (!cwd) return pause("launching");
    return {
      executable: process.execPath,
      args: [join(import.meta.dirname, "acpStandIn.ts"), "twoWrites", cwd],
      cwd,
      sessionCwd: cwd,
      env: {},
      // Keep the holder's stdout pipe open until the stand-in exits too.
      bindFd: 1,
    };
  },
  { thread, scope: "", message: "First" },
  new AbortController().signal,
  "claude-code",
);
