import { expect, onTestFinished, vi } from "vitest";
import { credentialStore } from "../../src/config/credentials.ts";
import { loadGlobalConfig, saveGlobalConfig } from "../../src/config/loadConfig.ts";
import type { GenerationStarted } from "../../src/protocol/api.ts";
import { jobRunner } from "../../src/server/jobRunner.ts";
import { jobStore } from "../../src/server/jobs.ts";
import type { HiggsfieldStandIn } from "./higgsfieldStandIn.ts";

const HOSTED = "https://mcp.higgsfield.ai/mcp";
const JOB_FAILURE = "Generation failed at the test provider";

// The host selects the adapter. Route its requests to the stand-in and end
// jobs at the provider, since a loopback result URL triggers save retries.
export async function configureGenerationStarts(standIn: HiggsfieldStandIn): Promise<void> {
  standIn.jobFailure = JOB_FAILURE;
  const realFetch = globalThis.fetch;
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    return realFetch(url.startsWith(HOSTED) ? standIn.url + url.slice(HOSTED.length) : input, init);
  });
  saveGlobalConfig({
    ...loadGlobalConfig(),
    mcpServers: [{ id: "higgsfield", label: "Higgsfield", url: HOSTED, flows: true }],
  });
  await credentialStore().set(
    { kind: "mcp-tokens", id: "higgsfield" },
    { absent: true },
    { endpoint: HOSTED, secrets: { key: "test-key" } },
  );
}

// The route returns while the runner still owns the job. Join it even if
// a later assertion fails, before the suite removes the job's lock file.
export async function expectJobStart(response: Response): Promise<string> {
  expect([response.status, response.status === 200 ? "" : await response.text()]).toEqual([200, ""]);
  const { job } = (await response.json()) as GenerationStarted;
  expect(job).toBeTypeOf("string");
  onTestFinished(async () => {
    const record = await jobStore().get(job);
    expect.assert(record);
    const outcome = await jobRunner().collect(record);
    expect(outcome.error).toContain(JOB_FAILURE);
  });
  return job;
}
