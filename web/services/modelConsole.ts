// The Console's entries, each written once its outcome is known.
import { agentModelOf } from "../../src/protocol/agentSetup.ts";
import type { EffortLevel } from "../../src/protocol/api.ts";
import type { SetupNeed } from "../../src/protocol/setupNeed.ts";
import { formatUsage, type GenerationMetrics, sumUsage, type TokenUsage } from "../../src/protocol/tokenUsage.ts";
import { CHAT_AGENTS } from "../core/chatAgents.ts";
import { effortName } from "../lib/effort.ts";
import { flash } from "../lib/flash.ts";
import { settingLinks } from "../lib/settingLink.ts";
import type { SpaceChanges } from "./spaceChanges.ts";

// How important/severe a settled entry is — orthogonal to *kind* (what
// produced it: LLM vs HTTP). Two axes, never merged into one flat "type".
// No "pending" state: an entry is written once, after the
// outcome is already known, never created early and mutated in place — a
// call that's still in flight simply hasn't logged anything yet.
export type ConsoleEntryLevel = "info" | "success" | "warn" | "error";

// `context` is what a generation sent as context, as lines, and `warn` that
// some of it fell short, which marks the entry as a warning; `prompt` the
// prompt a caller that keeps one logs; `effort` the level the model ran at.
export type LlmCallOutcome =
  | (GenerationMetrics & {
      failed: false;
      model: string;
      effort?: EffortLevel;
      context?: readonly string[];
      warn?: boolean;
      prompt?: string;
      options: string[];
    })
  | { failed: true; message: string; need?: SetupNeed; usage?: TokenUsage };

export interface ModelConsoleElements {
  consoleEntries: HTMLElement;
}

export interface ConsoleEntry {
  /** Scrolls the Console to the entry and flashes it; false once Clear has
   * removed it. */
  reveal(): boolean;
  /** Whether it's still in the Console, which Clear empties. */
  kept(): boolean;
}

/** A failed model call as the Console writes it: why it failed. */
export function failedCallEntry(label: string, failure: { message: string; need?: SetupNeed; usage?: TokenUsage }) {
  const content = failure.usage ? `${formatUsage(failure.usage)}\n\n${failure.message}` : failure.message;
  return { kind: "LLM", label, content, need: failure.need };
}

export function logRunUsage(
  modelConsole: Pick<ModelConsole, "logEntry">,
  label: string,
  calls: readonly (TokenUsage | undefined)[],
): void {
  if (calls.length < 2) return;
  const total = sumUsage(calls);
  if (total) modelConsole.logEntry("info", "LLM", `${label} total`, formatUsage(total));
}

function generationUsage({ usage, inputEstimate, modelMs }: GenerationMetrics): string | undefined {
  if (!usage) return;
  const duration =
    modelMs === undefined ? "" : modelMs < 1000 ? ` · ${modelMs} ms` : ` · ${(modelMs / 1000).toFixed(1)} s`;
  const reported = formatUsage(usage) + duration;
  if (!inputEstimate) return reported;
  const { instructions, prompt, context } = inputEstimate;
  const parts = [`Instructions ${instructions.toLocaleString("en-US")}`, `Prompt ${prompt.toLocaleString("en-US")}`];
  if (context) parts.push(`Context ${context.toLocaleString("en-US")}`);
  return `${reported}\nEstimated tokens in final request (by text length) · ${parts.join(" · ")}`;
}

/** An entry as the clipboard takes it: a header line, then the content. */
export interface ConsoleEntryText {
  element: HTMLElement;
  text: string;
}

export interface ModelConsole {
  // Writes one complete entry — level, kind, label, content, in that
  // display order — the moment the outcome is known: every Flow's text
  // generation.
  logLlmCall(label: string, outcome: LlmCallOutcome): void;
  // Low-level escape hatch for a kind with no dedicated outcome formatter:
  // the caller's fully formed entry is written through unchanged. The
  // activity feed uses it, since the server has already decided how a
  // headless Flow run or an agent's request should read.
  logEntry(level: ConsoleEntryLevel, kind: string, label: string, content: string, need?: SetupNeed): ConsoleEntry;
  // A model as the Console names it: a connected agent's by its own name.
  modelLabel(model: string): string;
  // The entry `target` sits in, for the Console's right-click Copy; undefined
  // off an entry (the welcome line, the empty space below).
  entryAt(target: Node): ConsoleEntryText | undefined;
  // Every entry still shown, in order, a blank line between them.
  allText(): string;
  // Empties the Console, the welcome line with it.
  clear(): void;
  // The welcome line the Console opens with.
  welcome(text: string): void;
}

// The one DOM-writing primitive every kind funnels through — level, kind,
// label, content, in that display order (level first: it's the most
// important thing to scan for, surfaced as the entry's left-border color
// rather than buried in the content text). Appends a finished entry;
// there's nothing to come back and mutate later.
function writeEntry(
  consoleEntries: HTMLElement,
  level: ConsoleEntryLevel,
  kind: string,
  label: string,
  content: string,
  need?: SetupNeed,
): HTMLElement {
  const entry = document.createElement("div");
  entry.className = `console-entry console-entry-level-${level}`;

  const labelEl = document.createElement("div");
  labelEl.className = "console-entry-label";

  const kindEl = document.createElement("span");
  kindEl.className = "console-entry-kind";
  kindEl.textContent = kind;
  labelEl.appendChild(kindEl);

  const labelText = document.createElement("span");
  labelText.className = "console-entry-label-text";
  labelText.textContent = label;
  labelEl.appendChild(labelText);
  entry.appendChild(labelEl);

  const contentEl = document.createElement("pre");
  contentEl.className = "console-entry-content";
  contentEl.textContent = content;
  entry.append(contentEl, ...settingLinks(need));

  consoleEntries.appendChild(entry);
  entry.scrollIntoView({ block: "start" });
  return entry;
}

// Level becomes a word only when it isn't info: the left-border colour that
// shows it doesn't survive a copy, and info is most entries.
function entryText(level: ConsoleEntryLevel, kind: string, label: string, content: string): string {
  const header = `${level === "info" ? "" : `[${level}] `}${kind}  ${label}`;
  return `${header}\n${content}`;
}

function revealEntry(entry: HTMLElement): boolean {
  if (!entry.isConnected) return false;
  entry.scrollIntoView({ block: "nearest" });
  flash(entry);
  return true;
}

export function createModelConsole(
  { consoleEntries }: ModelConsoleElements,
  agentModels?: Pick<SpaceChanges["agentModels"], "get">,
): ModelConsole {
  function modelLabel(ref: string) {
    const selected = agentModelOf(ref);
    if (!selected) return ref;
    const { agent, agentModel: id } = selected;
    const list = agentModels?.get()?.[agent];
    const name = list?.models.find((model) => model.id === id)?.name ?? id;
    return `${CHAT_AGENTS[agent].name} · ${name}`;
  }

  const entryTexts = new WeakMap<Element, string>();

  function write(
    level: ConsoleEntryLevel,
    kind: string,
    label: string,
    content: string,
    need?: SetupNeed,
  ): HTMLElement {
    const entry = writeEntry(consoleEntries, level, kind, label, content, need);
    entryTexts.set(entry, entryText(level, kind, label, content));
    return entry;
  }

  function entryAt(target: Node): ConsoleEntryText | undefined {
    for (let node: Node | null = target; node && node !== consoleEntries; node = node.parentNode) {
      const text = entryTexts.get(node as Element);
      if (text !== undefined) return { element: node as HTMLElement, text };
    }
    return undefined;
  }

  function allText(): string {
    return [...consoleEntries.children].flatMap((entry) => entryTexts.get(entry) ?? []).join("\n\n");
  }

  function clear(): void {
    consoleEntries.replaceChildren();
  }

  function logLlmCall(label: string, outcome: LlmCallOutcome): void {
    if (outcome.failed) {
      const { kind, content, need } = failedCallEntry(label, outcome);
      write("error", kind, label, content, need);
      return;
    }
    const resultText = outcome.options.length > 0 ? outcome.options.join("\n---\n") : "(no options returned)";
    const usage = generationUsage(outcome);
    const parts = [usage, outcome.context?.join("\n"), outcome.prompt, resultText].filter(Boolean);
    const model = modelLabel(outcome.model);
    const ran = outcome.effort ? `${model} · ${effortName(outcome.effort)}` : model;
    write(outcome.warn ? "warn" : "info", "LLM", `${label} (${ran})`, parts.join("\n\n"));
  }

  function logEntry(
    level: ConsoleEntryLevel,
    kind: string,
    label: string,
    content: string,
    need?: SetupNeed,
  ): ConsoleEntry {
    const entry = write(level, kind, label, content, need);
    return { reveal: () => revealEntry(entry), kept: () => entry.isConnected };
  }

  function welcome(text: string): void {
    const line = document.createElement("div");
    line.className = "console-welcome";
    line.textContent = text;
    consoleEntries.append(line);
  }

  return { logLlmCall, logEntry, modelLabel, entryAt, allText, clear, welcome };
}
