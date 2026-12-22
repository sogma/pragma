// The thread a page is converted in (pageConverter.ts): handed one page, it
// answers once and is stopped.
import { workerData } from "node:worker_threads";
import { convertWithDefuddle } from "./defuddlePageConverter.ts";
import type { PageConverterJob, PageConverterReply } from "./pageConverter.ts";
import { answerWorkerJob } from "./workerJob.ts";

const { html, url, rough } = workerData as PageConverterJob;
let reply: PageConverterReply;
try {
  reply = { page: await convertWithDefuddle(html, url, rough) };
} catch (error) {
  reply = { error: error instanceof Error ? error.message : String(error) };
}
answerWorkerJob(reply);
