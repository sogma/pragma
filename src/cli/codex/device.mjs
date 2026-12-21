import { spawn } from "node:child_process";

// The loopback bridge runs in this process. Keep it responsive while
// the CLI waits for the user to complete device authorization.
const child = spawn("/bin/codex", ["login", "--device-auth"], { stdio: ["ignore", "inherit", "inherit"] });
child.on("error", () => {
  process.exitCode = 1;
});
child.on("close", (code) => process.exit(code ?? 1));
