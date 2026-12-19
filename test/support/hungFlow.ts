import { writeFileSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { onTestFinished, vi } from "vitest";
import { loadGlobalConfig, saveGlobalConfig } from "../../src/config/loadConfig.ts";
import { capabilityDigest } from "../../src/protocol/flowFile.ts";
import { serializeFlowFile } from "../../src/protocol/flowHtml.ts";
import { spaceIdOf } from "../../src/server/generationLog.ts";
import { generationStore } from "../../src/server/generationStore.ts";
import { grantCapability, setUnattended } from "../../src/server/grants.ts";
import { readFlowFile } from "../../src/server/readFlowFile.ts";

// A Flow at `file` in `space` whose model endpoint never answers, so a run of
// it is reliably in flight, granted to run unattended. It says whether the
// model request came and whether it has been closed. The model is closed when
// the test finishes.
export async function hungFlow(space: string, file: string): Promise<{ closed: () => boolean; seen: () => boolean }> {
  const since = Date.now();
  const spaceId = spaceIdOf(space);
  let seen = false;
  let closed = false;
  const hung = createServer((req) => {
    seen = true;
    req.on("close", () => (closed = true));
  });
  await new Promise<void>((resolve) => hung.listen(0, "127.0.0.1", resolve));
  const port = (hung.address() as { port: number }).port;
  saveGlobalConfig({
    ...loadGlobalConfig(),
    modelProviders: [{ id: "hung", kind: "openai", baseURL: `http://127.0.0.1:${port}/v1`, textModels: ["m"] }],
  });
  writeFileSync(
    path.join(space, file),
    serializeFlowFile({
      version: "1.0",
      name: "Hang",
      graph: {
        nodes: [
          { id: "prompt-1", type: "prompt", position: { x: 0, y: 0 }, config: { text: "hi" } },
          { id: "gen-1", type: "generateText", position: { x: 0, y: 0 }, config: { model: "hung/m" } },
        ],
        edges: [{ id: "e1", source: "prompt-1", sourcePort: "prompt", target: "gen-1", targetPort: "prompt" }],
      },
    }),
  );
  const flow = await readFlowFile(path.join(space, file));
  const subject = { path: file, contentHash: capabilityDigest(flow.graph) };
  await grantCapability(space, subject, "generateText");
  await setUnattended(space, subject, true);

  // A stopped run logs its end after its model call closes, into the log of
  // whatever config is current by then. Waiting here keeps that line in the
  // test's own config: this hook is added after the config isolation's, so
  // it runs first. Without it, every run leaves a folder in the developer's.
  onTestFinished(async () => {
    hung.closeAllConnections();
    hung.close();
    if (spaceId === undefined) return;
    await vi.waitFor(
      async () => {
        const runs = (await generationStore().read(spaceId, since)).filter(
          (line) => line.kind === "run" && line.flow === file,
        );
        const ended = new Set(runs.filter((line) => line.event === "end").map((line) => line.run));
        if (runs.some((line) => line.event === "start" && !ended.has(line.run))) {
          throw new Error(`A run of ${file} never logged its end.`);
        }
      },
      { timeout: 5000 },
    );
  });

  return { closed: () => closed, seen: () => seen };
}
