import type { ChatAttachment, ChatMessage } from "../protocol/api.ts";
import { fileKindForPath } from "../protocol/types.ts";
import type { EditorContext, SelectedFile } from "./chatHandler.ts";

const subjects = {
  read_pragma_spec:
    "Pragma formats (load before proposing or describing changes to Flows, Tables, Classes, canvases or Applets)",
  read_generations: "model calls, costs and run history",
  propose_image: "image proposals",
};

type Specialist = keyof typeof subjects;

interface TurnContext {
  shown: EditorContext;
  beside?: EditorContext;
  selected?: SelectedFile;
  attached: readonly ChatAttachment[];
}

const continuation = /^(?:what else|anything else|tell me more|go on|continue|more)[.!?\s]*$/i;
const format =
  /\b(?:read_pragma_spec|pragma|spec(?:ification)?s?|protocol|workflows?|flows?(?! of\b)|nodes?|tables?|class(?:es)?|applets?|canvas(?:es)?|luts?|frontmatter)\b/i;
const runs =
  /\b(?:read_generations|generations?|logs?|tokens?|costs?|usage|model (?:calls?|requests?)|runs?|fail(?:ed|ures?)?|errors?)\b/i;
const image = /\b(?:images?|photos?|pictures?|logos?|portraits?|artwork|graphics?)\b/i;
const lookup = /\b(?:find|locate|list|where (?:is|are)|is there|are there)\b/i;
const create = /\b(?:make|create|generate|design)\b/i;
const draw = /\b(?:propose_image|illustrat\w*|draw(?:ing)?|paint(?:ing)?|watercolou?rs?|sketch(?:es)?|renders?)\b/i;
const writing =
  /\b(?:summari[sz]e|summary|rewrite|proofread|translate|shorten|rephrase|review|paragraphs?|sentences?|drafts?|wording|prose|notes?|documents?|attachments?|passages?|chapters?|screenplays?|pdf|md|txt|csv)\b/i;

// Only a direct continuation inherits a topic. A fresh question should not
// pay for an unrelated tool just because it came up earlier in the thread.
function topic(message: string, history: readonly ChatMessage[]): string {
  const current = message.trim();
  if (!continuation.test(current)) return current;
  for (let i = history.length - 1; i >= 0; i--) {
    const entry = history[i];
    if (entry.role !== "user") continue;
    const request = entry.content.trim();
    if (!continuation.test(request)) return request;
  }
  return current;
}

// Narrow only on positive evidence. Unrecognized requests, including
// unfamiliar languages and ambiguous follow-ups, retain all allowed tools.
export function deferredChatTools(
  message: string,
  history: readonly ChatMessage[],
  { shown, beside, selected, attached }: TurnContext,
): Map<string, string> {
  const text = topic(message, history);
  const wanted = new Set<Specialist>();
  if (format.test(text)) wanted.add("read_pragma_spec");
  if (runs.test(text)) wanted.add("read_generations");
  const picture = image.test(text);
  if (draw.test(text) || (picture && (!lookup.test(text) || create.test(text)))) wanted.add("propose_image");
  if (!wanted.size && !picture && !writing.test(text)) return new Map();

  const kinds = new Set<string>();
  const addPath = (path: string) => {
    const kind = fileKindForPath(path);
    if (kind) kinds.add(kind);
  };
  for (const pane of [shown, beside]) {
    if (pane?.view === "document") addPath(pane.filePath);
    else if (pane) kinds.add(pane.view);
  }
  if (selected) addPath(selected.path);
  for (const each of attached) {
    if ("file" in each) addPath(each.file);
    else if (!each.folder) addPath(each.path);
  }
  if (kinds.has("flow")) wanted.add("read_generations");
  if (["flow", "table", "class", "applet", "canvas", "lut"].some((kind) => kinds.has(kind)))
    wanted.add("read_pragma_spec");
  if (kinds.has("image")) wanted.add("propose_image");

  const deferred = new Map<string, string>();
  for (const name of Object.keys(subjects) as Specialist[]) {
    if (!wanted.has(name)) deferred.set(name, subjects[name]);
  }
  return deferred;
}
