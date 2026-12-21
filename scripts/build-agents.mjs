import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { build } from "esbuild";

export async function buildAgents(root) {
  const out = path.join(root, "dist", "agents");
  mkdirSync(out, { recursive: true });
  // The host pins each approval to the adapter's file identity. An
  // identical rebuild must leave both its contents and timestamps alone.
  function writeAdapter(name, bytes) {
    const file = path.join(out, name);
    if (!existsSync(file) || !readFileSync(file).equals(bytes)) writeFileSync(file, bytes);
  }

  const { metafile, outputFiles } = await build({
    absWorkingDir: root,
    entryPoints: ["node_modules/@agentclientprotocol/claude-agent-acp/dist/index.js"],
    write: false,
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node24",
    metafile: true,
    // Only the adapter ships. Its SDK is installed separately on consent
    // and the host supplies the verified module's file URL at launch.
    alias: { "@anthropic-ai/claude-agent-sdk": "data:text/javascript,module.exports=pragmaClaudeSdk;" },
    banner: { js: "const pragmaClaudeSdk = await import(process.env.PRAGMA_CLAUDE_SDK);" },
  });
  writeAdapter("claude.mjs", outputFiles[0].contents);
  const inputs = Object.keys(metafile.inputs).map((file) => path.resolve(root, file));

  // Codex publishes a standalone bundle. Its module markers identify
  // the packages to credit without including the optional native CLI.
  const codex = path.join(root, "node_modules/@agentclientprotocol/codex-acp/dist/index.js");
  const bytes = readFileSync(codex);
  writeAdapter("codex.mjs", bytes);
  const require = createRequire(codex);
  const modules = bytes.toString("utf8").matchAll(/^\/\/ node_modules\/((?:@[^/]+\/)?[^/]+)\//gm);
  const packages = new Set(Array.from(modules, (match) => match[1]));
  if (!packages.size) throw new Error("Missing Codex adapter licence inputs.");
  return [...inputs, codex, ...Array.from(packages, (name) => require.resolve(name))];
}
