import type { EventEmitter } from "node:events";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { format } from "node:util";
import { afterAll, afterEach, expect, vi } from "vitest";

// jsdom plays no media: an element's load and pause only report that.
if (typeof HTMLMediaElement !== "undefined") {
  HTMLMediaElement.prototype.load = () => {};
  HTMLMediaElement.prototype.pause = () => {};
}

// Windows can name the temp folder in short form (`C:\Users\RUNNER~1\…`), which
// matches neither the home folder it is in nor what a child process reports.
if (process.platform === "win32") process.env.TEMP = process.env.TMP = realpathSync.native(tmpdir());

// The AI SDK also prints every warning a call returns.
globalThis.AI_SDK_LOG_WARNINGS = false;

// App code that catches an error and only reports it leaves its test passing,
// so an error or a warning on the console fails the test. A test that means
// to cause one stands in for the console and checks what was said.
const unexpected: string[] = [];
let over = false;

for (const kind of ["error", "warn"] as const) {
  const print = console[kind];
  console[kind] = (...args: unknown[]) => {
    // Too late to fail anything: say it rather than lose it.
    if (over) return print.apply(console, args);
    const test = expect.getState().currentTestName ?? "the file's own code";
    unexpected.push(`console.${kind} in "${test}": ${format(...args)}`);
  };
}

// jsdom reports what it lacks to Node's own console, past the one above.
const { jsdom } = globalThis as { jsdom?: { virtualConsole: EventEmitter } };
jsdom?.virtualConsole.removeAllListeners("jsdomError").on("jsdomError", (error) => console.error(error));

// A test can switch away from a space without making a request that waits
// for its startup scan. Wait for every scan before checking warnings and
// removing the temporary spaces.
const pendingMigrations: Promise<void>[] = [];
vi.mock(import("../../src/server/migrations/index.ts"), async (load) => {
  const actual = await load();
  return {
    ...actual,
    startMigrations(root: string) {
      const done = actual.startMigrations(root);
      pendingMigrations.push(done);
      return done;
    },
  };
});

function check() {
  const found = unexpected.splice(0);
  if (found.length > 0) throw new Error(`Unexpected errors or warnings:\n${found.join("\n")}`);
}

// These run after the test file's own hooks. What is reported later still
// fails the next test, or the file, and names the test it came from.
afterEach(async () => {
  if (pendingMigrations.length) await Promise.all(pendingMigrations.splice(0));
  check();
});
afterAll(() => {
  over = true;
  check();
});
