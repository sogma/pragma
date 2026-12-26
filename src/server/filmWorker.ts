// One of the threads that draw a Film together (filmThreads.ts).
import { workerData } from "node:worker_threads";
import { drawShare, type FilmShare } from "./filmThreads.ts";
import { answerWorkerJob } from "./workerJob.ts";

drawShare(workerData as FilmShare);
answerWorkerJob(true);
