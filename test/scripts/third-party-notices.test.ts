import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { licenceAllowed, writeThirdPartyNotices } from "../../scripts/third-party-notices.ts";
import { tempDir } from "../support/isolation.ts";

const TEXTS = path.join(import.meta.dirname, "../../scripts/licence-texts");

describe("licenceAllowed", () => {
  it("takes a licence a GPL-3.0-or-later program can carry, alone or in a choice", () => {
    expect(licenceAllowed("MIT")).toBe(true);
    expect(licenceAllowed("(AFL-2.1 OR BSD-3-Clause)")).toBe(true);
    expect(licenceAllowed("MIT AND Zlib")).toBe(true);
    expect(licenceAllowed("(MIT OR GPL-2.0-only) AND Apache-2.0")).toBe(true);
  });

  it("refuses one it can't carry, an exception, and none at all", () => {
    expect(licenceAllowed("GPL-2.0-only")).toBe(false);
    expect(licenceAllowed("MIT AND GPL-2.0-only")).toBe(false);
    expect(licenceAllowed("Apache-2.0 WITH LLVM-exception")).toBe(false);
    expect(licenceAllowed("UNLICENSED")).toBe(false);
    expect(licenceAllowed("")).toBe(false);
  });
});

interface FakePackage {
  manifest: Record<string, unknown>;
  files?: Record<string, string>;
  dev?: boolean;
}

describe("writeThirdPartyNotices", () => {
  let root = "";

  // An app root holding a lockfile and the packages it lists.
  function fakeApp(packages: Record<string, FakePackage>): string {
    root = tempDir("notices-");
    const lock: Record<string, unknown> = { "": { name: "app" } };
    for (const [dir, { manifest, files = {}, dev }] of Object.entries(packages)) {
      mkdirSync(path.join(root, dir), { recursive: true });
      writeFileSync(path.join(root, dir, "package.json"), JSON.stringify(manifest));
      for (const [name, text] of Object.entries(files)) writeFileSync(path.join(root, dir, name), text);
      lock[dir] = dev ? { dev: true } : {};
    }
    writeFileSync(path.join(root, "package-lock.json"), JSON.stringify({ packages: lock }));
    return root;
  }

  const serverLib: FakePackage = {
    manifest: { name: "server-lib", version: "1.0.0", license: "MIT" },
    files: { LICENSE: "Copyright (c) Server Lib authors\nMIT terms" },
  };

  it("lists the production packages and the bundle's, each with its own licence and notice files", () => {
    fakeApp({
      "node_modules/server-lib": serverLib,
      "node_modules/@scope/no-file": {
        manifest: {
          name: "@scope/no-file",
          version: "2.0.0",
          license: "ISC",
          author: { name: "Ada", email: "a@x.org" },
        },
      },
      "node_modules/web-lib": {
        manifest: { name: "web-lib", version: "3.0.0", license: "BSD-3-Clause" },
        files: { "LICENSE.md": "Copyright Web Lib\nBSD terms", NOTICE: "Web Lib notice" },
        dev: true,
      },
      "node_modules/dev-tool": { manifest: { name: "dev-tool", version: "4.0.0", license: "GPL-2.0-only" }, dev: true },
    });
    const out = path.join(root, "notices.txt");
    writeThirdPartyNotices(root, [path.join(root, "node_modules/web-lib/dist/index.js?url")], out, TEXTS);
    const text = readFileSync(out, "utf8");

    expect(text).toContain("server-lib 1.0.0\nLicence: MIT");
    expect(text).toContain("Copyright (c) Server Lib authors");
    expect(text).toContain("web-lib 3.0.0\nLicence: BSD-3-Clause");
    expect(text).toContain("Web Lib notice");
    expect(text).toContain("names ISC and the author Ada <a@x.org>");
    // A development package the bundle never took in ships nowhere.
    expect(text).not.toContain("dev-tool");
    const appendix = text.slice(text.indexOf("Licence texts"));
    expect(appendix).toContain("ISC License");
    expect(appendix).toContain("MIT License");
  });

  it("stops the build on a licence a GPL-3.0-or-later program can't carry", () => {
    fakeApp({
      "node_modules/server-lib": serverLib,
      "node_modules/old-lib": { manifest: { name: "old-lib", version: "0.1.0", license: "GPL-2.0-only" } },
    });
    expect(() => writeThirdPartyNotices(root, [], path.join(root, "notices.txt"), TEXTS)).toThrow(
      /old-lib@0\.1\.0: GPL-2\.0-only/,
    );
  });

  // Two libvips builds, as a Mac app holds, each listing the libraries it
  // carries; the texts folder's notices cover aom, and vips pinned to 8.18.8.
  function libvipsApp(versions: Record<string, string>): { root: string; texts: string } {
    const libvips = (platform: string): FakePackage => ({
      manifest: { name: `@img/sharp-libvips-${platform}`, version: "1.3.5", license: "LGPL-3.0-or-later" },
      files: { "versions.json": JSON.stringify(versions) },
    });
    fakeApp({
      "node_modules/@img/sharp-libvips-darwin-arm64": libvips("darwin-arm64"),
      "node_modules/@img/sharp-libvips-darwin-x64": libvips("darwin-x64"),
    });
    const texts = path.join(root, "texts");
    cpSync(TEXTS, texts, { recursive: true });
    const rule = "-".repeat(72);
    writeFileSync(
      path.join(texts, "carried/libvips.txt"),
      `Libraries built into libvips\n\nIntro.\n\n${rule}\naom: libaom\nAOM terms\n\n${rule}\nvips 8.18.8: libvips\nVips terms\n`,
    );
    return { root, texts };
  }

  it("credits the libraries a libvips build carries once, with their versions and licences", () => {
    const { texts } = libvipsApp({ aom: "3.15.3", vips: "8.18.8" });
    const out = path.join(root, "notices.txt");
    writeThirdPartyNotices(root, [], out, texts);
    const text = readFileSync(out, "utf8");

    expect(text).toContain("@img/sharp-libvips-darwin-x64 1.3.5\nLicence: LGPL-3.0-or-later");
    expect(text.match(/whose notices are under "Libraries built into libvips" below/g)).toHaveLength(2);
    expect(text.match(/^Libraries built into libvips$/gm)).toHaveLength(1);
    expect(text).toContain("Versions: aom 3.15.3, vips 8.18.8.\n\nIntro.");
    expect(text).toContain("Vips terms");
    const appendix = text.slice(text.indexOf("Licence texts"));
    for (const id of ["Apache-2.0", "FTL", "LGPL-2.1-only", "LGPL-3.0-or-later", "MPL-2.0"])
      expect(appendix).toContain(`\n${id}\n`);
  });

  it("stops when a libvips build carries a library its notices don't cover, or no longer one they do", () => {
    const { texts } = libvipsApp({ aom: "3.15.3", jxl: "0.11.1" });
    expect(() => writeThirdPartyNotices(root, [], path.join(root, "notices.txt"), texts)).toThrow(
      /sharp-libvips-darwin-arm64@1\.3\.5 now carries jxl\n.*sharp-libvips-darwin-arm64@1\.3\.5 no longer carries vips/,
    );
  });

  it("stops when a library whose notices are pinned to a version moves to another, and only then", () => {
    const { texts } = libvipsApp({ aom: "3.16.0", vips: "8.19.0" });
    const write = () => writeThirdPartyNotices(root, [], path.join(root, "notices.txt"), texts);
    expect(write).toThrow(/sharp-libvips-darwin-arm64@1\.3\.5 carries vips 8\.19\.0, its notices list 8\.18\.8's/);
    expect(write).not.toThrow(/aom/);
  });

  it("stops on a package with no licence file and no standard text for its licence", () => {
    fakeApp({ "node_modules/zlib-lib": { manifest: { name: "zlib-lib", version: "1.2.0", license: "Zlib" } } });
    expect(() => writeThirdPartyNotices(root, [], path.join(root, "notices.txt"), TEXTS)).toThrow(
      /zlib-lib@1\.2\.0 \(Zlib\)/,
    );
  });
});
