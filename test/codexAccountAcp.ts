import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { closeSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { openAcpTunnel } from "../src/cli/acpTunnel.ts";
import { codexAccountRuntime, runDeviceLogin } from "../src/cli/codexAccount.ts";
import { createCodexHost } from "../src/cli/codexHost.ts";
import { runCodexTrial } from "../src/cli/codexTrial.ts";
import { loadGlobalConfig, rememberSpace, saveGlobalConfig } from "../src/config/loadConfig.ts";
import type { SpaceChangesResponse } from "../src/protocol/api.ts";
import { createSpaceApiRoutes } from "../src/server/routes.ts";
import { threadStore } from "../src/server/threadStore.ts";
import { discoverAcpModels } from "../src/server/workArea/acpAdapter.ts";
import { runAcpTurn } from "../src/server/workArea/acpTurn.ts";
import { createEditorSandbox } from "../src/server/workArea/editorSandbox.ts";
import { checkTrialConsent, exitHost, hostExit, isolatedAcpTest } from "./support/acpIsolation.ts";
import { expectedPragmaTools, file, thread, verifyAcpReview } from "./support/acpReview.ts";
import { mockCodexAccount } from "./support/codexAccount.ts";
import { isGeneration } from "./support/codexModel.ts";
import { type CodexTestTurn, verifyCodexReview } from "./support/codexReview.ts";
import { interruptedThreads, verifyHostExit, verifyInterruptedReview } from "./support/interruptedReview.ts";
import { multiFileThread, verifyMultiFileReview } from "./support/multiFileReview.ts";

async function editor(
  root: string,
  prefix: string,
  start: boolean,
  account: Awaited<ReturnType<typeof mockCodexAccount>>,
  variant: string,
) {
  if (start) {
    saveGlobalConfig(rememberSpace(loadGlobalConfig(), root));
    writeFileSync(join(root, file), "Mara");
  }
  const host = createEditorSandbox(root);
  assert(host);
  let stop: AbortController | undefined;
  const codex = await createCodexHost(root, prefix, account.profile, {
    certificates: [readFileSync(account.ca, "utf8")],
    dial(host, port) {
      const socket = account.dial(host, port);
      stop?.abort();
      return socket;
    },
  });
  const { requests, results } = account.model;
  if (variant === hostExit) {
    const exit = () => {
      account.verify();
      exitHost();
    };
    const model = { requests, prepare: account.model.prepareReview };
    await verifyHostExit(root, "codex", codex, model, start ? exit : undefined);
    assert.equal(requests.length, 2);
    assert.equal(results.length, 1);
    assert(results[0].output.includes(`tools=[${expectedPragmaTools(false).join(",")}]`));
    assert.match(results[0].output, /read=One\.md:Mira/);
    console.log("Codex reopened the original session after host exit. Keep saved only the first edit.");
    return;
  }
  const app = createSpaceApiRoutes(root, undefined, { ownMachine: true, editorSandbox: true, codex });
  async function changes(): Promise<SpaceChangesResponse> {
    const response = await app.request("/api/space/changes");
    assert.equal(response.status, 200);
    return response.json();
  }
  const turn = (message: string, id = thread) =>
    app.request("/api/chat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ agent: "codex", thread: id, scope: "", message, mode: start ? "suggesting" : "viewing" }),
      signal: AbortSignal.any([AbortSignal.timeout(30_000), ...(stop ? [stop.signal] : [])]),
    });
  assert.equal((await changes()).codex, true);
  if (!start) {
    const events = await threadStore().read(host.spaceId, thread);
    await account.checkSwitches(async () => {
      assert.equal((await turn("Do not resume.")).status, 409);
      assert.deepEqual(await threadStore().read(host.spaceId, thread), events);
    });
  }
  const response = await turn(start ? "Replace Mara with Mira in Draft.md through Pragma tools." : "VERIFY_AGAIN");
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { reply: start ? "Ready for review." : "Confirmed." });
  const opened = await (await app.request(`/api/threads/open?id=${thread}`)).json();
  const listed = await (await app.request("/api/threads")).json();
  assert.equal(opened.thread.agent, "codex");
  const expected = [opened.thread];
  for (const id of start ? [] : [multiFileThread, ...interruptedThreads].reverse()) {
    const other = await (await app.request(`/api/threads/open?id=${id}`)).json();
    assert.equal(other.thread.agent, "codex");
    expected.push(other.thread);
  }
  assert.deepEqual(listed.threads, expected);
  assert.doesNotMatch(JSON.stringify([opened, listed]), /codex-account:|sessionId|sandboxId/);
  assert.equal(requests.length, start ? 3 : 2);
  assert(requests[0].tools.includes("functions__exec"));
  assert.equal(results.length, start ? 2 : 1);
  assert.match(results[0].output, start ? /Mara/ : /Mira by hand/);
  if (start) assert.match(results[1].output, /Staged/);
  else assert(results[0].output.includes(`tools=[${expectedPragmaTools(false).join(",")}]`));
  await verifyMultiFileReview(root, start, app, thread, async (paths, viewing, submit) => {
    const first = results.length;
    const before = requests.length;
    account.model.prepareReview(paths, viewing);
    await submit("codex");
    assert.equal(requests.length, before + 2);
    assert.equal(results.length, first + 1);
    const { output } = results[first];
    assert(output.includes(`tools=[${expectedPragmaTools(!viewing).join(",")}]`));
    assert.deepEqual(
      Array.from(output.matchAll(/read=([^:]+):/g), (m) => m[1]),
      paths,
    );
    if (viewing) assert.match(output, /read=Scene\.fountain:Mira leaves first\./);
    assert.equal(output.match(/Staged /g)?.length ?? 0, viewing ? 0 : paths.length);
  });
  console.log(start ? "Codex staged the three linked documents." : "Codex passed the multi-file review after restart.");
  const count = requests.length;
  await verifyAcpReview("codex-account", root, start, host, app, async () => {
    const missing = await turn("Do not replay.");
    assert.equal(missing.status, 409);
    assert.match(await missing.text(), /reload/);
    assert.equal(requests.length, count);
  });
  if (!start) {
    stop = new AbortController();
    const cancelled = await turn("Stop before the prompt.", "b".repeat(32));
    assert(stop.signal.aborted && !cancelled.ok);
    assert.equal(requests.length, count);
    stop = undefined;
  }
  assert.deepEqual((await changes()).turns, []);
  const before = results.length;
  await verifyInterruptedReview(root, start, "codex", codex, account.model.prepareReview);
  if (!start) {
    const resumed = results.slice(before);
    assert.equal(resumed.length, 2);
    for (const result of resumed) assert(result.output.includes(`tools=[${expectedPragmaTools(false).join(",")}]`));
    assert.match(resumed[1].output, /read=Project\/One\.md:Mira/);
  }
  console.log(start ? "Codex stopped both second writes." : "Codex resumed both interrupted reviews read-only.");
  assert(requests.every((request) => request.model !== "gpt-5.5"));
  assert.deepEqual((await changes()).turns, []);
}

async function trial(base: string, prefix: string, websocket: boolean) {
  const account = await mockCodexAccount(base, false, websocket);
  try {
    const config = loadGlobalConfig();
    const transport = { certificates: [readFileSync(account.ca, "utf8")], dial: account.dial };
    checkTrialConsent("codex", prefix, account.profile);
    await assert.rejects(
      runCodexTrial(prefix, join(base, "api"), AbortSignal.timeout(10_000), transport),
      /ChatGPT login/,
    );
    const stop = new AbortController();
    const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(15_000)]);
    await assert.rejects(
      runCodexTrial(prefix, account.profile, signal, {
        ...transport,
        dial(host, port) {
          const socket = account.dial(host, port);
          stop.abort();
          return socket;
        },
      }),
    );
    assert(stop.signal.aborted, "Expected to cancel on the first connection");
    assert.equal(account.model.requests.length, 0);
    await runCodexTrial(prefix, account.profile, AbortSignal.timeout(30_000), transport);
    assert.deepEqual(loadGlobalConfig(), config);
    account.verify();
    assert.equal(account.model.requests.length, 3);
    assert(account.model.requests[0].tools.includes("functions__exec"));
    for (const { reply } of account.model.requests.slice(0, 2)) {
      assert(typeof reply === "object" && reply.type === "custom_tool_call" && reply.name === "exec");
    }
    assert(account.model.requests.every((request) => request.model !== "gpt-5.5"));
    assert.equal(account.model.results.length, 2);
    assert.match(account.model.results[0].output, /Mara [0-9a-f-]{36}/);
    assert.match(account.model.results[1].output, /Staged/);
    console.log("The one-turn trial verified the marked note through the simulated account.");
  } finally {
    await account.close();
  }
}

await isolatedAcpTest(
  "codex",
  async (root, start, prefix, sockets, transport) => {
    const base = dirname(root);
    const websocket = transport !== "HTTP fallback";
    const account = await mockCodexAccount(base, start, websocket);
    try {
      const runtime = codexAccountRuntime(prefix, account.ca);
      runtime.preflight(root);
      if (start) {
        const api = join(base, "api");
        mkdirSync(api, { mode: 0o700 });
        writeFileSync(join(api, "auth.json"), JSON.stringify({ OPENAI_API_KEY: "fixture-only" }), { mode: 0o600 });
        await assert.rejects(
          runtime.withLogin(root, api, AbortSignal.timeout(10_000), async () => assert.fail("Accepted API login")),
          /ChatGPT login/,
        );
      }
      console.log(`Testing ${transport} on ${start ? "a new" : "a resumed"} thread.`);
      const profileCommand = (action: string) =>
        spawnSync(
          process.execPath,
          [join(import.meta.dirname, "../scripts/codex-profile.mjs"), action, prefix, account.profile],
          { encoding: "utf8", timeout: 20_000 },
        );
      if (start) {
        const piped = profileCommand("login");
        assert.equal(piped.status, 2);
        assert.match(piped.stderr, /private interactive terminal/);
        const signal = AbortSignal.timeout(15_000);
        const tunnel = await openAcpTunnel("codex-login", join(sockets, "messages.sock"), signal, account.dial);
        const output = join(base, "simulated-terminal");
        const terminal = openSync(output, "wx", 0o600);
        try {
          await runtime.enroll(root, account.profile, sockets, signal, (launch) =>
            runDeviceLogin(launch, signal, terminal),
          );
          const prompt = readFileSync(output, "utf8");
          assert(prompt.includes("ABCD-EFGH") && prompt.includes("https://auth.openai.com/codex/device"));
          account.verifyLogin();
          console.log("The native CLI signed into a new profile through the simulated device flow.");
        } finally {
          closeSync(terminal);
          await tunnel.close();
        }
      }
      const checked = profileCommand("check");
      assert.equal(checked.status, 0, "Offline profile check failed");
      assert.equal(
        checked.stdout.trim(),
        "Codex confirmed one ChatGPT login and workspace locally. No prompt was sent.",
      );
      assert.equal(checked.stderr.length, 0, "Profile check emitted unexpected diagnostics");
      if (transport === "Editor" || transport === hostExit) {
        await editor(root, prefix, start, account, transport);
        account.verify();
        return;
      }
      const pinned = "gpt-5.5";
      let other: string | undefined;
      const run: CodexTestTurn = (host, input, signal) =>
        runtime.withLogin(root, account.profile, signal, async (launch) => {
          const tunnel = await openAcpTunnel("codex", join(sockets, "messages.sock"), signal, account.dial);
          try {
            const ready = launch(await host.agentHome(input.thread, "codex"), sockets);
            const model = input.agentModel ?? pinned;
            if (start && !other) {
              const { models } = await discoverAcpModels("codex", ready, signal);
              assert(models.some(({ id }) => id === model));
              other = models.find(({ id }) => id !== model)?.id;
              assert(other, "Expected a second model in the Codex catalog");
              assert.equal(account.model.requests.length, 0);
            }
            return await runAcpTurn(root, host, { ...ready, model }, input, signal, "codex");
          } finally {
            await tunnel.close();
          }
        });
      if (!start) {
        const host = createEditorSandbox(root);
        assert(host);
        const events = await threadStore().read(host.spaceId, thread);
        const review = await host.review(thread);
        await account.checkSwitches(async () => {
          const input = { thread, scope: "", message: "Do not resume." };
          await assert.rejects(run(host, input, AbortSignal.timeout(15_000)), { code: "conflict" });
          assert.deepEqual(await threadStore().read(host.spaceId, thread), events);
          assert.deepEqual(await host.review(thread), review);
        });
        console.log("Another user and another workspace were both blocked before connecting.");
      }
      await verifyCodexReview("codex-account", root, start, account.model, (host, input, signal) =>
        run(host, { ...input, agentModel: pinned }, signal),
      );
      assert(account.model.requests.filter(isGeneration).every((request) => request.model === pinned));
      if (start) {
        const host = createEditorSandbox(root);
        assert(host);
        const before = account.model.requests.length;
        const input = { thread, scope: "", message: "VERIFY_AGAIN", mode: "viewing" as const, agentModel: other };
        assert.equal((await run(host, input, AbortSignal.timeout(30_000))).reply, "Confirmed.");
        const switched = account.model.requests.slice(before).filter(isGeneration);
        assert(switched.length && switched.every((request) => request.model === other));
        console.log("Codex switched to another selected model in the same thread.");
      }
      account.verify();
      console.log(
        start
          ? "Pragma rejected an API login. Codex renewed its synthetic ChatGPT login."
          : "Codex reused the refreshed login after restart.",
      );
    } finally {
      await account.close();
    }
    if (start) await trial(base, prefix, websocket);
  },
  ["WebSocket", "HTTP fallback", "Editor", hostExit],
);
