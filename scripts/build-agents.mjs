import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { build } from "esbuild";

// The pinned adapter does not forward the CLI's isolated startup option.
// Require the CLI's confirmation for this exact session before ACP can
// acknowledge it. A normal ephemeral thread can still offer built-in tools.
function configureCodexText(client, adapter) {
  const start = client.threadStart.bind(client);
  const prompt = client.turnStart.bind(client);
  const open = adapter.newSession.bind(adapter);
  let isolated;
  client.threadStart = async (params) => {
    if (isolated) throw new Error("Unexpected second thread.");
    const result = await start({
      ...params,
      ephemeral: true,
      isolatedDynamicTools: true,
      baseInstructions: "Return only the requested text.",
      developerInstructions: "",
      dynamicTools: [],
      environments: [],
      selectedCapabilityRoots: [],
      allowProviderModelFallback: false,
      sandbox: "read-only",
      approvalPolicy: "never",
    });
    if (result.thread.ephemeral !== true || result.isolatedDynamicTools !== true || result.modelProvider !== "openai")
      throw new Error("Codex did not confirm an isolated OpenAI thread.");
    isolated = result.thread.id;
    return result;
  };
  adapter.newSession = async (params) => {
    const result = await open(params);
    if (!isolated || result.sessionId !== isolated) throw new Error("Unexpected Codex session.");
    return { ...result, _meta: { ...result._meta, pragmaIsolatedText: true } };
  };
  let sent = false;
  client.turnStart = ({ threadId, input, model, effort, serviceTier }) => {
    if (!isolated || threadId !== isolated || sent) throw new Error("Unexpected Codex turn.");
    sent = true;
    return prompt({ threadId, input, model, effort, serviceTier, environments: [] });
  };
  adapter.publishTitleForUserMessage = async () => {};
}

function codexAdapter(source) {
  const entry = /return new CodexAcpServer\(([^()]+)\);/g;
  const startup = "const { sessionConfig, appServerStartupArgs } = prepareCodexStartupConfig(config2);";
  if (
    source.match(entry)?.length !== 1 ||
    !source.includes("async publishTitleForUserMessage(") ||
    !source.includes(startup)
  )
    throw new Error("Review the Codex ACP generation entry point before updating the adapter.");
  // The app server can contact plugins before it receives session settings.
  source = source.replace(
    startup,
    `${startup}
    // Pragma adds isolated, single-turn generation to the bundled Codex adapter.
    if (process.env.PRAGMA_CODEX_GENERATION === "1") {
      for (const [key, value] of Object.entries(sessionConfig)) appServerStartupArgs.push(...configOverride(key, value));
    }`,
  );
  return Buffer.from(
    source.replace(
      entry,
      (_, args) => `
    const adapter = new CodexAcpServer(${args});
    if (process.env.PRAGMA_CODEX_GENERATION === "1") (${configureCodexText})(appServerClient, adapter);
    return adapter;`,
    ),
  );
}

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
  const bytes = codexAdapter(readFileSync(codex, "utf8"));
  writeAdapter("codex.mjs", bytes);
  const require = createRequire(codex);
  const modules = bytes.toString("utf8").matchAll(/^\/\/ node_modules\/((?:@[^/]+\/)?[^/]+)\//gm);
  const packages = new Set(Array.from(modules, (match) => match[1]));
  if (!packages.size) throw new Error("Missing Codex adapter licence inputs.");
  return [...inputs, codex, ...Array.from(packages, (name) => require.resolve(name))];
}
