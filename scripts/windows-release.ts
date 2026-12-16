import { execFileSync } from "node:child_process";
import type { Configuration } from "electron-builder";

// Only the Windows release job loads this configuration. A local package
// must be buildable without access to the publisher's Azure account.
export default function windowsRelease(): Configuration {
  for (const name of [
    "AZURE_SIGNING_ACCOUNT_NAME",
    "AZURE_SIGNING_CERTIFICATE_PROFILE",
    "AZURE_SIGNING_ENDPOINT",
    "AZURE_SIGNING_PUBLISHER_NAME",
  ]) {
    if (!process.env[name]?.trim()) throw new Error(`Missing signing variable ${name}`);
  }

  return {
    extends: "./electron-builder.yml",
    win: {
      forceCodeSigning: true,
      signtoolOptions: {
        publisherName: process.env.AZURE_SIGNING_PUBLISHER_NAME,
        signingHashAlgorithms: ["sha256"],
        // Verify each file in the signing hook. NSIS embeds and deletes the
        // signed uninstaller before an installer-level check could see it.
        async sign({ path }) {
          execFileSync(
            "pwsh",
            ["-NoProfile", "-NonInteractive", "-File", "scripts/windows-signing.ps1", "-Sign", "-Path", path],
            { stdio: "inherit" },
          );
        },
      },
    },
  };
}
