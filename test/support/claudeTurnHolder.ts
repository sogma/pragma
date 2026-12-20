import { once } from "node:events";
import { runAcpTurn } from "../../src/server/workArea/acpTurn.ts";
import { createEditorSandbox } from "../../src/server/workArea/editorSandbox.ts";

const [root, chat] = process.argv.slice(2);
const host = createEditorSandbox(root);
if (!host) throw new Error("Missing editor sandbox");
await runAcpTurn(
  root,
  host,
  async () => {
    // Hold the launch before any session or pending edit can guard the chat.
    process.send?.("launching");
    await once(process, "disconnect");
    process.exit(0);
  },
  { chat, scope: "", message: "First" },
  new AbortController().signal,
  "claude-code",
);
