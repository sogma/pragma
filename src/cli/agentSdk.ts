import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Parser } from "tar";
import { fetchPublic } from "../server/fetchPublic.ts";
import { assertAgentLocation, assertAgentRuntime } from "../server/workArea/sandboxStore.ts";
import { check } from "../server/workArea/spaceSnapshot.ts";
import { registeredAgentRoots } from "./acpSetup.ts";

// The archive digest comes from the lockfile. The separate digest of
// sdk.mjs lets every launch verify the module without keeping the archive.
export const agentSdkVersion = "0.3.347";
const registry = `https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk/-/claude-agent-sdk-${agentSdkVersion}.tgz`;
const archiveDigest = "EaFgkFe2yIOnDzmDGwBe0CCRvssdMRg2z674/R1H/iHED3yjXQ16rnIR3IX/ReyhRnIGTzHWkJDdwweiuuIAAw==";
const sdkDigest = "l3exBABlYL+heKZVDkcvzsxh3wE3Ng4hpn8MismKIOtBmhKTRQ1SGNdWfvp46AqZoC8/rwo4JH/HzB5/kKj16g==";
const digest = (bytes: Uint8Array) => createHash("sha512").update(bytes).digest("base64");
const unsafe = "Check the private Claude Agent SDK folder.";
const invalid = "Could not verify the Claude Agent SDK download.";

function sdkFile(prepare: boolean) {
  const roots = registeredAgentRoots();
  const home = join(realpathSync.native(homedir()), ".pragma-agents");
  const folder = join(home, `claude-sdk-${agentSdkVersion}`);
  for (const dir of [home, folder]) {
    if (!lstatSync(dir, { throwIfNoEntry: false })) {
      if (!prepare) return;
      assertAgentLocation(dir, roots);
      mkdirSync(dir, { mode: 0o700 });
    }
    const stat = lstatSync(dir);
    check(stat.isDirectory(), "storage", unsafe);
    if (process.getuid) check(stat.uid === process.getuid() && !(stat.mode & 0o077), "storage", unsafe);
    assertAgentRuntime([dir], roots);
  }
  const file = join(folder, "sdk.mjs");
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (stat) {
    check(stat.isFile() && stat.nlink === 1, "storage", unsafe);
    if (process.getuid) check(stat.uid === process.getuid() && !(stat.mode & 0o022), "storage", unsafe);
    if (stat.size <= 4 * 1024 * 1024 && digest(readFileSync(file)) === sdkDigest) return { file, ready: true };
  }
  return { file, ready: false };
}

export function installedAgentSdk(): string | undefined {
  const sdk = sdkFile(false);
  if (sdk?.ready) return pathToFileURL(sdk.file).href;
}

async function downloadSdk(signal: AbortSignal) {
  const { bytes } = await fetchPublic(registry, {
    maxBytes: 4 * 1024 * 1024,
    signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)]),
  });
  check(digest(bytes) === archiveDigest, "denied", invalid);
  // Only the standalone module is needed. Never extract arbitrary paths,
  // install optional native binaries or run package scripts.
  const chunks: Buffer[] = [];
  const parser = new Parser({
    strict: true,
    filter: (name, entry) => name === "package/sdk.mjs" && "type" in entry && entry.type === "File",
    onReadEntry: (entry) => entry.on("data", (chunk) => chunks.push(chunk)),
  });
  const done = once(parser, "end");
  parser.end(Buffer.from(bytes));
  await done;
  const sdk = Buffer.concat(chunks);
  check(digest(sdk) === sdkDigest, "denied", invalid);
  return sdk;
}

export async function ensureAgentSdk(signal: AbortSignal): Promise<string> {
  signal.throwIfAborted();
  const sdk = sdkFile(true);
  check(sdk, "storage", unsafe);
  if (!sdk.ready) {
    const bytes = await downloadSdk(signal);
    signal.throwIfAborted();
    check(sdkFile(false)?.file === sdk.file, "storage", unsafe);
    const temp = `${sdk.file}.${randomUUID()}.tmp`;
    try {
      writeFileSync(temp, bytes, { mode: 0o600, flag: "wx" });
      renameSync(temp, sdk.file);
    } finally {
      rmSync(temp, { force: true });
    }
  }
  return pathToFileURL(sdk.file).href;
}
