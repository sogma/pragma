// One of the threads that draw a canvas together (stackDrawing.ts).
import { drawShare } from "./stackDrawing.ts";
import { takeWorkerJobs } from "./workerJob.ts";
import { keepArrays } from "./workingArrays.ts";

keepArrays();
takeWorkerJobs(drawShare);
