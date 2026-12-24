// The rows the Tools tab lists paid work in, a Flow's runs and jobs, a note's
// toolkit runs and a canvas's fills alike: what is going, with Cancel and the
// dialog that asks before credits already spent are given up, and how each
// ended.
import type { JobSettings, JobView } from "../../src/protocol/api.ts";
import { aspectRatioValue } from "../../src/protocol/aspectRatio.ts";
import { describeCost } from "../../src/protocol/flowExecutors.ts";
import { basenameOf } from "../../src/protocol/rootedPath.ts";
import { versionWhen } from "../lib/dateText.ts";
import { buildSpinner } from "../lib/dom.ts";
import { modelNameOf } from "../lib/modelPicker.ts";
import { listenForOpens, type OpenPlace } from "../lib/openPlace.ts";
import type { DialogService } from "../services/dialog.ts";
import type { FileThumbnails } from "../services/fileThumbnails.ts";
import type { ModelLists } from "../services/modelLists.ts";

export const isLive = (job: JobView) => job.stage === "starting" || job.stage === "running";

/** What a job of each kind makes, in the lists' words, and how its notices
 * are labelled on the Console. */
export const madeBy = {
  video: { noun: "clip", without: "The job ended without a clip.", kind: "VIDEO", node: "Generate Video" },
  image: { noun: "image", without: "The job ended without an image.", kind: "IMAGE", node: "Generate Image" },
} as const;

/** What a row of something going says. */
export interface LiveParts {
  title: string;
  detail?: string;
  // What its job makes: the model, then each setting known.
  settings?: string;
  // The `W:H` shape its job asked for, which its box takes.
  aspectRatio?: string;
  stage: string;
  problem: boolean;
  // Waiting on the user's answer, so drawn still, not spinning.
  waiting?: boolean;
}

/** The model lists a row names a job's model from, as its picker does. */
export type JobModels = Pick<ModelLists, "get" | "load">;

/** How long something has gone, as a clock: 0:07. */
export function elapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const clock = (n: number) => String(n).padStart(2, "0");
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return hours > 0 ? `${hours}:${clock(minutes)}:${clock(seconds % 60)}` : `${minutes}:${clock(seconds % 60)}`;
}

const startedTitle = (job: JobView) => `${madeBy[job.kind].node} · started ${versionWhen(job.startedAt)}`;

/** What a job makes, as one line: its model, named as its picker names it,
 * then each setting known. */
export function settingsLine(job: JobView, models: JobModels): string {
  const list = models.get(job.kind);
  if (!list) models.load(job.kind);
  return describeSettings(modelNameOf(job.model, list), job.settings);
}

/** A model and its settings as one line, as a job's row and a folded
 * Generate card both name what a run makes. */
export function describeSettings(model: string | undefined, settings: JobSettings | undefined): string {
  const { resolution, duration, aspectRatio } = settings ?? {};
  const seconds = duration === undefined ? undefined : `${duration} s`;
  return [model, resolution, seconds, aspectRatio].filter(Boolean).join(" · ");
}

export function liveStage(job: JobView): string {
  if (job.problem !== undefined) return job.problem;
  if (job.stage === "starting") return "Starting the job";
  const quote = job.quote ? ` · quoted ${describeCost(job.quote)}` : "";
  return `Generating · ${elapsed(Date.now() - job.startedAt)}${quote}`;
}

/** A live job's row, under `title`, by default its kind and start. */
export function jobParts(job: JobView, models: JobModels, title = startedTitle(job)): LiveParts {
  return {
    title,
    detail: job.summary,
    settings: settingsLine(job, models),
    aspectRatio: job.settings?.aspectRatio,
    stage: liveStage(job),
    problem: job.problem !== undefined,
  };
}

/** A run's row, under `title`: what `job` makes, with the job's stage while
 * it goes; else the nodes running now, by label, or "Starting" with none. */
export function runParts(
  title: string,
  job: JobView | undefined,
  nodes: readonly string[],
  models: JobModels,
): LiveParts {
  const live = job !== undefined && isLive(job);
  return {
    title,
    detail: job?.summary,
    settings: job && settingsLine(job, models),
    aspectRatio: job?.settings?.aspectRatio,
    stage: live ? liveStage(job) : nodes.length > 0 ? nodes.join(", ") : "Starting",
    problem: live && job.problem !== undefined,
  };
}

// A box takes the shape of what its job makes; jobs.css keeps 16:9 for one
// with no shape known.
function shape(thumb: HTMLElement, ratio: number | undefined): void {
  if (ratio !== undefined) thumb.style.setProperty("--flow-jobs-ratio", String(ratio));
}

const askedShape = (aspectRatio: string | undefined) =>
  aspectRatio === undefined ? undefined : aspectRatioValue(aspectRatio);

function line(className: string, text: string): HTMLSpanElement {
  const el = document.createElement("span");
  el.className = className;
  el.textContent = text;
  return el;
}

/** A row of something going; inside a dialog's message, of spans. */
export function liveRow(parts: LiveParts, tag: "div" | "span" = "div"): HTMLElement {
  const el = document.createElement(tag);
  el.className = "flow-jobs-row";
  const thumb = document.createElement("span");
  thumb.className = `flow-jobs-thumb ${parts.waiting ? "is-waiting" : "is-running"}`;
  shape(thumb, askedShape(parts.aspectRatio));
  if (!parts.waiting) thumb.appendChild(buildSpinner());
  const text = document.createElement("span");
  text.className = "flow-jobs-text";
  text.append(line("flow-jobs-title", parts.title));
  if (parts.detail) text.append(line("flow-jobs-detail", parts.detail));
  if (parts.settings) text.append(line("flow-jobs-settings", parts.settings));
  const stage = parts.problem ? "is-problem" : parts.waiting ? "is-waiting" : "is-live";
  text.append(line(`flow-jobs-stage ${stage}`, parts.stage));
  el.append(thumb, text);
  return el;
}

export function cancelButton(label: string, cancel: () => Promise<void>): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "icon-button flow-jobs-cancel";
  button.setAttribute("aria-label", label);
  button.addEventListener("click", () => void cancel());
  return button;
}

/** Asks before giving up `job`, whose credits are spent. Before a job
 * starts, nothing is lost, so nobody asks. */
export function confirmCancel(
  confirm: DialogService["confirm"],
  parts: LiveParts,
  job: JobView | undefined,
): Promise<boolean> {
  const quote = job?.quote;
  const spent = quote
    ? `Its ${describeCost(quote)} ${quote.amount === 1 ? "is" : "are"} spent`
    : "Its credits are spent";
  const summary = liveRow(parts, "span");
  summary.classList.add("flow-jobs-summary");
  return confirm({
    title: "Cancel this job?",
    message: [
      summary,
      job
        ? `${job.provider ?? "The provider"} is already making this ${madeBy[job.kind].noun}. ${spent}, and Pragma can't call the job back.`
        : `The provider is already working on it. ${spent}, and Pragma can't call the job back.`,
    ],
    confirmLabel: "Cancel anyway",
    cancelLabel: "Keep running",
    danger: true,
  });
}

/** Where a saved job's row finds the picture of what it made. */
export type JobPictures = Pick<FileThumbnails, "peek" | "load">;

// Drawn into the row at once when it has loaded before, as it has for every
// redraw after the first, so a poll's redraw never blanks it.
//
// The box then takes the picture's own shape, as a model may not keep to the
// ratio asked. A picture loaded before is complete as soon as its src is set,
// so a redraw takes that shape at once rather than the asked one first.
function showPicture(thumb: HTMLElement, file: string, pictures: JobPictures): void {
  const place = (url: string | undefined) => {
    if (!url) return;
    const img = document.createElement("img");
    img.alt = "";
    const takeShape = () => shape(thumb, img.naturalHeight > 0 ? img.naturalWidth / img.naturalHeight : undefined);
    img.addEventListener("load", takeShape, { once: true });
    img.src = url;
    if (img.complete) takeShape();
    thumb.append(img);
    thumb.classList.add("has-picture");
  };
  const loaded = pictures.peek(file);
  if (loaded) place(loaded);
  else void pictures.load(file).then(place);
}

const isSaved = (job: JobView) => job.stage === "saved" && job.file !== undefined;

/** Where a saved job's file goes from its row under Finished. */
export interface FinishedOpens {
  /** A plain click: `paths[index]` over the editor, the arrows stepping
   * through every file the list saved, newest first. */
  preview(paths: readonly string[], index: number): void;
  /** A click that asks for a new tab or the group beside. */
  open(path: string, place: OpenPlace): void;
}

/** Finished: the jobs that ended, newest first, each as its row. */
export function finishedSection(
  jobs: readonly JobView[],
  opens: FinishedOpens,
  models: JobModels,
  pictures: JobPictures,
): HTMLElement {
  const saved = jobs.filter(isSaved);
  const paths = saved.map((job) => job.file as string);
  const rows = jobs.map((job) =>
    endedRow(
      endedParts(job, () => opens.preview(paths, saved.indexOf(job)), opens.open, models),
      pictures,
    ),
  );
  return section("Finished", rows);
}

/** What a row of something ended says. */
export interface EndedParts {
  kind: JobView["kind"];
  look: "saved" | "failed" | "cancelled" | "interrupted";
  title: string;
  settings: string;
  stage: string;
  // The `W:H` shape asked for, and the file made, pictured in that box.
  aspectRatio?: string;
  file?: string;
  // What a click on the row does, by its tooltip; a row with none is no button.
  opens?: { tooltip: string; run(place: OpenPlace | undefined): void };
}

/** A row of something ended: what it made, pictured, as a button that shows
 * it; a cancel; or why it failed, read whole. */
export function endedRow(parts: EndedParts, pictures: JobPictures): HTMLElement {
  const { kind, look, opens } = parts;
  const el = document.createElement(opens ? "button" : "div");
  el.className = "flow-jobs-row";
  if (opens) {
    (el as HTMLButtonElement).type = "button";
    el.setAttribute("data-tooltip", opens.tooltip);
    listenForOpens(
      el,
      () => el,
      (_, place) => opens.run(place),
    );
  }
  const thumb = document.createElement("span");
  thumb.className = `flow-jobs-thumb is-${look}`;
  thumb.dataset.kind = kind;
  shape(thumb, askedShape(parts.aspectRatio));
  if (parts.file !== undefined) showPicture(thumb, parts.file, pictures);
  const text = document.createElement("span");
  text.className = "flow-jobs-text";
  const stage = line("flow-jobs-stage", parts.stage);
  if (look === "interrupted") stage.classList.add("is-problem");
  if (look === "failed") stage.classList.add("is-failed");
  text.append(line("flow-jobs-title", parts.title), line("flow-jobs-settings", parts.settings), stage);
  el.append(thumb, text);
  return el;
}

// How a job ended: what it saved, a cancel with what it spent, or why it
// failed.
function endedParts(job: JobView, preview: () => void, open: FinishedOpens["open"], models: JobModels): EndedParts {
  const parts = { kind: job.kind, settings: settingsLine(job, models), aspectRatio: job.settings?.aspectRatio };
  if (isSaved(job)) {
    const file = job.file as string;
    const quote = job.quote ? ` · quoted ${describeCost(job.quote)}` : "";
    return {
      ...parts,
      look: "saved",
      title: basenameOf(file),
      stage: `Saved at ${versionWhen(job.endedAt ?? job.startedAt)}${quote}`,
      file,
      opens: {
        tooltip: `Preview the ${madeBy[job.kind].noun}`,
        run: (place) => (place ? open(file, place) : preview()),
      },
    };
  }
  const title = startedTitle(job);
  if (job.stage === "cancelled") {
    const stage = job.quote ? `Cancelled · ${describeCost(job.quote)} spent` : "Cancelled";
    return { ...parts, look: "cancelled", title, stage };
  }
  const look = job.interrupted ? "interrupted" : "failed";
  return { ...parts, look, title, stage: job.error ?? madeBy[job.kind].without };
}

export function section(heading: string, rows: readonly HTMLElement[]): HTMLElement {
  const el = document.createElement("div");
  el.className = "flow-jobs-section";
  const head = document.createElement("div");
  head.className = "section-label flow-jobs-heading";
  head.textContent = heading;
  el.append(head, ...rows);
  return el;
}
