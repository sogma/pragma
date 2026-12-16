import { Packager, WinPackager } from "electron-builder";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import windowsRelease from "../../scripts/windows-release.ts";

const settings = {
  AZURE_SIGNING_ACCOUNT_NAME: "test-account",
  AZURE_SIGNING_CERTIFICATE_PROFILE: "test-profile",
  AZURE_SIGNING_ENDPOINT: "https://eus.codesigning.azure.net/",
  AZURE_SIGNING_PUBLISHER_NAME: "Example, LLC",
};

describe("Windows release signing", () => {
  beforeEach(() => {
    for (const [name, value] of Object.entries(settings)) vi.stubEnv(name, value);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each(Object.keys(settings))("refuses a release without %s", (name) => {
    vi.stubEnv(name, " ");
    expect(windowsRelease).toThrow(name);
  });

  it("keeps Azure signing out of local packages even with the release variables set", async () => {
    const local = new Packager({});
    await local.validateConfig();
    expect(new WinPackager(local).forceCodeSigning).toBe(false);
    expect(local.config.win?.signtoolOptions).toBeUndefined();
    expect(local.config.win?.azureSignOptions).toBeUndefined();
  });

  it("signs once per file and gives the updater the same publisher for future releases", async () => {
    const release = new Packager({ config: "scripts/windows-release.ts" });
    await release.validateConfig();
    const windows = new WinPackager(release);
    expect(release.config.publish).toMatchObject({ provider: "github", releaseType: "draft" });
    expect(release.config.win?.target).toEqual(["nsis", "zip"]);
    expect(windows.forceCodeSigning).toBe(true);
    expect(release.config.win?.signtoolOptions?.sign).toBeTypeOf("function");
    expect(release.config.win?.signtoolOptions?.signingHashAlgorithms).toEqual(["sha256"]);
    expect(windows.isForceCodeSigningVerification).toBe(true);
    const signer = await windows.signingManager.value;
    expect(await signer.computedPublisherName.value).toEqual([settings.AZURE_SIGNING_PUBLISHER_NAME]);
  });
});
