// Installs the npm package's tarball under a scratch prefix and runs it as a
// user would: --version, init, then start, the app, a route and a canvas's
// picture. Everything it writes, Pragma's config included, stays in a
// temporary folder.
//
//   node scripts/smoke-npm.mjs dist/sogma-pragma-<version>.tgz

import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { newCanvasHtml } from "../src/protocol/canvasFile.ts";
import { DEFAULT_FILM } from "../src/protocol/canvasFilm.ts";

const NAME = "@sogma/pragma";
const windows = process.platform === "win32";

// Read only through the agent API and chat, so checked for presence; they
// are found from the same root as the files the steps below read.
const READ_LATER = ["docs/protocol.md", "docs/flow.md", "docs/canvas.md", "src/server/modelSupport.json"];

// Never read by the app, but every copy has to carry them: Pragma's licence,
// and the notices the bundled packages' licences ask for.
const NOTICES = ["LICENSE", "COPYRIGHT", "dist/web/third-party-notices.txt"];

const [tarballArg] = process.argv.slice(2);
if (!tarballArg) {
  console.error("usage: node scripts/smoke-npm.mjs <tarball>");
  process.exit(1);
}
const tarball = path.resolve(tarballArg);

const scratch = mkdtempSync(path.join(tmpdir(), "pragma-npm-smoke-"));
const prefix = path.join(scratch, "prefix");
const space = path.join(scratch, "space");
const env = { ...process.env, PRAGMA_CONFIG_DIR: path.join(scratch, "config") };

function npm(args) {
  return execFileSync("npm", args, { encoding: "utf8", shell: windows }).trim();
}

// Through the command npm installed for the package's `bin`.
function pragma(args) {
  const bin = windows ? path.join(prefix, "pragma.cmd") : path.join(prefix, "bin", "pragma");
  return execFileSync(bin, args, { encoding: "utf8", shell: windows, env }).trim();
}

function check(ok, message) {
  if (!ok) throw new Error(message);
}

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

// The response once the server answers, or undefined once it has exited or
// a minute has passed.
async function firstResponse(url, exited) {
  for (const deadline = Date.now() + 60_000; Date.now() < deadline && !exited(); await sleep(250)) {
    try {
      return await fetch(url);
    } catch {
      // Not listening yet.
    }
  }
  return undefined;
}

let server;
let serverOutput = "";
try {
  npm(["install", "--global", "--prefix", prefix, "--no-audit", "--no-fund", tarball]);
  const installed = path.join(npm(["root", "--global", "--prefix", prefix]), ...NAME.split("/"));
  const { version } = JSON.parse(readFileSync(path.join(installed, "package.json"), "utf8"));

  const printed = pragma(["--version"]);
  check(printed === version, `pragma --version printed "${printed}", not ${version}.`);

  // Use Node as each native CLI so the installed adapters prove they
  // honor the selected executable without consulting a real account.
  for (const [agent, mode] of [
    ["claude", "--cli"],
    ["codex", "cli"],
  ]) {
    const adapter = path.join(installed, "dist", "agents", `${agent}.mjs`);
    const result = execFileSync(process.execPath, [adapter, mode, "-p", "process.version"], {
      encoding: "utf8",
      cwd: scratch,
      env: {
        HOME: scratch,
        USERPROFILE: scratch,
        SystemRoot: process.env.SystemRoot,
        CLAUDE_CODE_EXECUTABLE: process.execPath,
        PRAGMA_CLAUDE_SDK: "data:text/javascript,export {}",
        CODEX_PATH: process.execPath,
      },
    });
    check(result.trim() === process.version, `The packaged ${agent} adapter failed to launch its CLI.`);
  }

  pragma(["init", space]);
  check(
    existsSync(path.join(space, "README.md")) && existsSync(path.join(space, "projects")),
    "pragma init made a space without the template space's files.",
  );

  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const entry = path.join(installed, "dist", "cli", "pragma.mjs");
  server = spawn(process.execPath, [entry, "start", space, "--port", String(port)], { env });
  server.stdout.on("data", (chunk) => {
    serverOutput += chunk;
  });
  server.stderr.on("data", (chunk) => {
    serverOutput += chunk;
  });

  const page = await firstResponse(`${base}/`, () => server.exitCode !== null);
  check(page?.ok, `pragma start didn't serve the app (${page ? page.status : "no answer"}).`);
  check(/<!doctype html>/i.test(await page.text()), "pragma start served something other than the app's page.");

  const templates = await fetch(`${base}/api/templates`);
  check(templates.ok, `GET /api/templates answered ${templates.status}.`);
  check((await templates.json()).templates.length > 0, "GET /api/templates listed none of Pragma's own templates.");
  const sizes = await fetch(`${base}/api/sizes`);
  check(sizes.ok, `GET /api/sizes answered ${sizes.status}.`);
  check((await sizes.json()).sizes.length > 0, "GET /api/sizes listed none of Pragma's own sizes.");
  const curves = await fetch(`${base}/api/presets/curves`);
  check(curves.ok, `GET /api/presets/curves answered ${curves.status}.`);
  check((await curves.json()).pragma.length > 0, "The package has no built-in Curves presets.");
  const luts = await fetch(`${base}/api/luts`);
  check(luts.ok, `GET /api/luts answered ${luts.status}.`);
  check((await luts.json()).luts.length > 0, "GET /api/luts listed none of Pragma's own LUTs.");

  // Large enough to be drawn on threads, whose code is a file of its own in the
  // package. Without that file the picture fails.
  const canvas = "film.canvas.html";
  const layers = [
    { kind: "adjustment", name: "Film", filter: "film", film: DEFAULT_FILM, opacity: 1 },
    { kind: "solid", name: "Sky", color: "#8090a0", opacity: 1 },
  ];
  writeFileSync(path.join(space, canvas), newCanvasHtml({ width: 1600, height: 1000, layers }, canvas));
  const picture = await fetch(`${base}/api/canvas/picture?path=${canvas}`);
  if (!picture.ok) throw new Error(`A canvas with Film answered ${picture.status}: ${await picture.text()}`);

  for (const file of [...READ_LATER, ...NOTICES])
    check(existsSync(path.join(installed, file)), `The package has no ${file}.`);

  // The spec sends a runner's author to the Flow conformance vectors by a
  // relative link, so the installed spec's link has to land on them, and every
  // case their index lists has to ship beside it.
  const spec = readFileSync(path.join(installed, "docs", "protocol.md"), "utf8");
  const links = [...spec.matchAll(/\]\((\.\.\/conformance\/[^)#\s]+)/g)].map((match) => match[1]);
  check(links.length > 0, "The installed spec links to no conformance vectors.");
  for (const link of links)
    check(
      existsSync(path.join(installed, "docs", link)),
      `The installed spec links to ${link}, which the package lacks.`,
    );
  const vectors = path.join(installed, "conformance", "flows");
  const { cases } = JSON.parse(readFileSync(path.join(vectors, "index.json"), "utf8"));
  check(cases.length > 0, "The package's Flow conformance vectors list no case.");
  for (const file of cases)
    check(
      existsSync(path.join(vectors, file)),
      `The package's Flow conformance vectors lack ${file}, which their index lists.`,
    );

  console.log(
    `${NAME}@${version} installs, reports its version, makes a space, serves the app and its routes, and draws a canvas.`,
  );
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  if (serverOutput) console.error(`pragma start printed:\n${serverOutput}`);
  process.exitCode = 1;
} finally {
  if (server && server.exitCode === null) {
    server.kill();
    await once(server, "exit");
  }
  rmSync(scratch, { recursive: true, force: true });
}
