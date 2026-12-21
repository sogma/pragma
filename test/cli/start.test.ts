import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createProgram } from "../../src/cli/index.ts";
import { credentialStore, setCredentialHost } from "../../src/config/credentials.ts";
import * as built from "../../src/server/builtApp.ts";
import * as production from "../../src/server/productionServer.ts";
import { isolateConfig, tempSpace } from "../support/isolation.ts";

// `pragma start --external-url` against this test's own config directory:
// what it refuses before anything listens.

let configDir: string;
let errors: string[];

async function pragma(...args: string[]): Promise<void> {
  await createProgram()
    .exitOverride()
    .parseAsync(["node", "pragma", ...args]);
}

const passphraseFile = () => path.join(configDir, "credentials", "plain", "remote-access-passphrase.json");

beforeEach(() => {
  configDir = isolateConfig();
  errors = [];
  vi.spyOn(console, "error").mockImplementation((line: string) => {
    errors.push(line);
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  setCredentialHost("terminal");
  process.exitCode = undefined;
});

it.each([false, true])("offers local agent setup only on the user's machine (remote=%s)", async (remote) => {
  const space = tempSpace();
  if (remote) {
    await credentialStore().set(
      { kind: "remote-access-passphrase" },
      { absent: true },
      { secrets: { passphrase: "correct horse battery", cookieSecret: "test" } },
    );
  }
  vi.spyOn(built, "builtAppProblem").mockReturnValue(undefined);
  const beforeListen = new Error("Stop before listening");
  const create = vi.spyOn(production, "createProductionServer").mockImplementation(() => {
    throw beforeListen;
  });
  await expect(pragma("start", space, ...(remote ? ["--external-url", "https://notes.example.com"] : []))).rejects.toBe(
    beforeListen,
  );
  const options = create.mock.calls[0][0];
  expect(options.ownMachine).toBe(!remote);
  if (remote) expect(options.agents).toBeUndefined();
  else expect(options.agents?.(space, vi.fn())?.hosts().editorSandbox).toBe(false);
});

describe("pragma start --external-url", () => {
  it("won't serve other devices without a passphrase record, whatever config.json says", async () => {
    await writeFile(path.join(configDir, "config.json"), JSON.stringify({ hostPassphrase: "from-config" }));

    await pragma("start", "--external-url", "https://notes.example.com", "--port", "0");

    expect(process.exitCode).toBe(1);
    expect(errors).toEqual([
      `--external-url refuses to start without a remote-access passphrase. No passphrase is saved in ${passphraseFile()}. Save one with \`pragma passphrase\`.`,
    ]);
  });

  it("won't start on a passphrase record without its cookie secret", async () => {
    const slot = { kind: "remote-access-passphrase" } as const;
    await credentialStore().set(slot, { absent: true }, { secrets: { passphrase: "correct horse battery" } });

    await pragma("start", "--external-url", "https://notes.example.com", "--port", "0");

    expect(process.exitCode).toBe(1);
    expect(errors).toEqual([
      `--external-url refuses to start without a remote-access passphrase. The record in ${passphraseFile()} has no cookie secret. Save one with \`pragma passphrase\`.`,
    ]);
  });

  it("says why when the passphrase record can't be read", async () => {
    await mkdir(path.dirname(passphraseFile()), { recursive: true, mode: 0o700 });
    await writeFile(passphraseFile(), "{ not json", { mode: 0o600 });

    await pragma("start", "--external-url", "https://notes.example.com", "--port", "0");

    expect(process.exitCode).toBe(1);
    expect(errors.join("\n")).toContain(`${passphraseFile()} isn't valid JSON.`);
  });
});
