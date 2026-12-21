import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { rootCertificates } from "node:tls";
import { loadGlobalConfig } from "../config/loadConfig.ts";
import { assertAgentRuntime } from "../server/workArea/sandboxStore.ts";

interface Runtime {
  sources: readonly string[];
  preflight(root: string): void;
}

export function registeredAgentRoots(): string[] {
  const config = loadGlobalConfig();
  return [
    ...(config.spacePath ? [config.spacePath] : []),
    ...Object.values(config.spaces ?? {}).flatMap((space) => [
      space.path,
      ...Object.values(space.libraries ?? {}).map((library) => library.path),
    ]),
    ...(config.libraries ?? []).map((library) => library.path),
    ...(config.libraryFolders ?? []).map((folder) => folder.path),
  ];
}

// Check all registered roots before even the version probe, which mounts
// the adapter's entire node_modules, including during standalone setup.
export async function withAcpSetup<T extends Runtime, R>(
  profile: string,
  personal: string[],
  create: (ca: string) => T,
  run: (runtime: T, root: string, sockets: string) => Promise<R>,
  certificates: readonly string[] = rootCertificates,
) {
  const excluded = [...personal, ...registeredAgentRoots()];
  const base = await mkdtemp("/tmp/pragma-acp-setup-");
  try {
    const login = resolve(profile);
    assertAgentRuntime([base, login], excluded);
    const root = join(base, "work");
    const sockets = join(base, "sockets");
    await mkdir(root, { mode: 0o700 });
    await mkdir(sockets, { mode: 0o700 });
    // The isolated process has no platform trust store. Supply only
    // bundled roots, independent of the caller's certificate overrides.
    const ca = join(base, "roots.pem");
    await writeFile(ca, certificates.join("\n"), { mode: 0o600, flag: "wx" });
    const runtime = create(ca);
    assertAgentRuntime(runtime.sources, [...excluded, login]);
    runtime.preflight(root);
    return await run(runtime, root, sockets);
  } finally {
    await rm(base, { recursive: true, force: true });
  }
}
