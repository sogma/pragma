import { type EffortLevel, effortFor } from "./api.ts";
import {
  type CompletionTools,
  credentialRefusal,
  noTextModelError,
  openModel,
  type PromptContent,
  type PromptContentBlock,
  resolveModel,
  textCallOf,
} from "./modelProvider.ts";
import { mentionedPins } from "./referenceMentions.ts";
import { type GenerationMetrics, sumUsage, usageOf, withUsage } from "./tokenUsage.ts";
import type {
  ContextFile,
  ContextPicture,
  GenerateEnvelope,
  GenerateImageInput,
  GenerateObjectsEnvelope,
  GenerateOptionsEnvelope,
  GenerateResult,
  ListedObject,
  ObjectsResult,
  OptionsResult,
} from "./types.ts";

// The JSON array a list call's reply holds, from its first "[" to its last.
function parseJsonArray(responseText: string): unknown[] {
  const start = responseText.indexOf("[");
  const end = responseText.lastIndexOf("]");
  if (start === -1 || end === -1 || end < start) {
    throw new Error("Model response did not contain a JSON array");
  }

  // Models occasionally leave a trailing comma before the closing bracket
  // (`["a", "b",]`) — invalid JSON, but common enough that failing on it
  // isn't worth a retry. Stripped here rather than reaching for a permissive
  // JSON5-style parser, since this is the one shape that actually shows up.
  const jsonText = responseText.slice(start, end + 1).replace(/,(\s*)\]$/, "$1]");

  const parsed: unknown = JSON.parse(jsonText);
  if (!Array.isArray(parsed)) throw new Error("Model response was not a JSON array");
  return parsed;
}

function parseOptions(responseText: string, expectedCount: number): string[] {
  const parsed = parseJsonArray(responseText);
  if (!parsed.every((item) => typeof item === "string")) {
    throw new Error("Model response was not a JSON array of strings");
  }
  return parsed.slice(0, expectedCount);
}

// A field holding a list or a record fails here, naming the object and field
// on the node that asked, since no node reads one: Get Field and a Table cell
// each take a single value.
function parseObjects(responseText: string, expectedCount: number | undefined): ListedObject[] {
  const parsed = parseJsonArray(responseText);
  parsed.forEach((item, index) => {
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      throw new Error("Model response was not a JSON array of objects");
    }
    for (const [key, value] of Object.entries(item)) {
      if (value !== null && typeof value === "object") {
        throw new Error(`Object ${index + 1} of the model's response holds a list or an object in "${key}"`);
      }
    }
  });
  const objects = parsed as ListedObject[];
  return expectedCount === undefined ? objects : objects.slice(0, expectedCount);
}

// Everything both dispatch paths share before they diverge on the model's
// raw text (candidates vs. a single reply): provider resolution, the "no
// text block" failure, and the one fallback from a blank `model` (the
// button/field's own) to the default and its effort.
interface ModelCall extends GenerationMetrics {
  text: string;
  model: string;
  effort?: EffortLevel;
  looked?: true;
  // The context's pictures the call sent.
  pictures?: ContextPicture[];
}

/** The level a generation asked for `pick` runs at: the model's own level
 * nearest it, or none for its default. */
export function generationEffort(model: string | undefined, pick: EffortLevel | undefined): EffortLevel | undefined {
  const call = textCallOf(model, pick);
  return call.effort && call.model ? effortFor(call.effort, resolveModel(call.model).effortLevels) : undefined;
}

async function callModel(
  system: string,
  model: string | undefined,
  content: PromptContent,
  signal?: AbortSignal,
  tools?: CompletionTools,
  pick?: EffortLevel,
): Promise<ModelCall> {
  const call = textCallOf(model, pick);
  const effectiveModel = call.model;
  if (!effectiveModel) throw noTextModelError();

  const { provider, providerId, wireModel, effortLevels } = await openModel(resolveModel(effectiveModel));
  const effort = effortFor(call.effort, effortLevels);
  try {
    // The output a button or node wants is short (a rewritten line, a list
    // of N options), but the budget also has to cover a reasoning model's
    // thinking — some local "thinking" fine-tunes are very verbose. Headroom
    // rather than a tight cap; a non-reasoning model just stops at its
    // natural length and never approaches this.
    const result = await provider.complete({
      model: wireModel,
      system,
      content,
      maxTokens: 16384,
      signal,
      tools,
      effort,
    });
    return { ...result, model: effectiveModel, ...(effort ? { effort } : {}) };
  } catch (error) {
    // A refused key names its provider; every other failure (an empty reply,
    // a rate limit, the network) propagates untouched.
    const refusal = credentialRefusal(error, providerId, effectiveModel);
    throw refusal ? withUsage(refusal, usageOf(error)) : error;
  }
}

const OPTIONS_SYSTEM_PROMPT =
  "You are a collaborative writing assistant embedded in a text editor. Do any reasoning " +
  "silently. Your entire reply must be nothing but a valid JSON array of strings.";

const OBJECTS_SYSTEM_PROMPT =
  "You are a collaborative writing assistant embedded in a text editor. Do any reasoning " +
  "silently. Your entire reply must be nothing but a valid JSON array of objects.";

// An unusable reply, including malformed JSON, still spent tokens.
function resultOf<T extends object>(
  { text, model, effort, usage, inputEstimate }: ModelCall,
  read: (text: string) => T,
) {
  try {
    return {
      ...read(text),
      model,
      ...(effort && { effort }),
      ...(usage && { usage }),
      ...(inputEstimate && { inputEstimate }),
    };
  } catch (error) {
    if (error instanceof Error) withUsage(error, usage);
    throw error;
  }
}

const REPLY_SYSTEM_PROMPT =
  "You are a collaborative writing assistant embedded in a text editor. Do any reasoning " +
  "silently. Reply with nothing but the requested field's content — no prose, no markdown, " +
  "no code fences, no surrounding quotes, no explanation.";

// The single-reply path — no candidate list, no JSON parsing to fail on: a
// generation's result is used as-is (see GenerateResult in types.ts), so the
// model's raw text *is* the answer, trimmed of incidental whitespace only.
// The context's pictures it names go back with it, in the order it names them.
function replyOf(call: ModelCall): GenerateResult {
  const pictures = call.pictures ?? [];
  return resultOf(call, (text) => {
    const reply = text.trim();
    const named = mentionedPins(reply, "image").flatMap((pin) => pictures.filter((picture) => picture.pin === pin));
    return { reply, ...(named.length ? { pictures: named } : {}) };
  });
}

/** A look before a generation answers: the tools its model may call, and the
 * files they read, with the pictures those show, which the answer is then
 * asked for with. */
export interface GenerationLook {
  tools: CompletionTools;
  found: () => Promise<ContextFile[]>;
}

// With a look, the first call answers when the model needs nothing more.
// Once it has looked, its text is set aside and the answer is asked for
// again, without tools and with what it read in the context: a plain call,
// whose reply a model keeps to the asked-for content better than one written
// after its looking.
async function answered(
  look: GenerationLook | undefined,
  context: ContextFile[] | undefined,
  call: (context: ContextFile[] | undefined, tools?: CompletionTools) => Promise<ModelCall>,
): Promise<ModelCall> {
  const first = await call(context, look?.tools);
  if (!first.looked || !look) return first;
  try {
    const answer = await call([...(context ?? []), ...(await look.found())]);
    return { ...answer, usage: sumUsage([first.usage, answer.usage]) };
  } catch (error) {
    if (error instanceof Error) withUsage(error, sumUsage([first.usage, usageOf(error)]));
    throw error;
  }
}

// The `{{key}}` substitution GenerateEnvelope.instruction supports, against
// whatever `values` the request carries. An unmatched placeholder stays
// literal so a typo'd key stays visible rather than silently vanishing.
export function substituteVariables(instruction: string, values: Record<string, string>): string {
  return instruction.replace(/\{\{(\w+)\}\}/g, (placeholder, key: string) =>
    Object.hasOwn(values, key) ? values[key] : placeholder,
  );
}

// Shared by both prompt builders below — the same key/value pairs and image
// placeholders ahead of the instruction, whichever directive follows.
function buildValuesBlock(values: Record<string, string>, images: Record<string, GenerateImageInput>): string {
  const lines = [
    ...Object.entries(values).map(([key, value]) => `${key}: ${JSON.stringify(value)}`),
    ...Object.keys(images).map((key) => `@${key}: (see attached image)`),
  ];
  return lines.length > 0 ? `Values:\n${lines.join("\n")}\n\n` : "";
}

// The files a `context` pin sent, each in a tag naming its path from the
// root, ahead of all else the prompt carries, so the instruction comes last
// and reads them as reference. Nothing at all when none went.
function buildContextBlock(files: readonly ContextFile[] | undefined): string {
  if (!files?.length) return "";
  const attribute = (name: string, value: string) => ` ${name}="${value.replaceAll('"', "&quot;")}"`;
  const tagged = files.map(
    (file) =>
      `<file${attribute("path", file.path)}${file.section === undefined ? "" : attribute("section", file.section)}>\n` +
      `${file.content}\n</file>`,
  );
  const first = files.flatMap((file) => file.pictures ?? [])[0];
  const pictured = first
    ? `The pictures these files show are attached, each after its label, such as @image_${first.pin}: write the label to name one.\n\n`
    : "";
  return `Files from the user's space, for reference:\n\n${tagged.join("\n\n")}\n\n${pictured}`;
}

// Whatever files, key/value pairs and images the request carries, listed
// plainly ahead of the instruction, then the line naming the reply's shape,
// which must match how the call reads the reply.
function buildPrompt(envelope: GenerateEnvelope, closing: string) {
  const files = buildContextBlock(envelope.context);
  const prompt =
    buildValuesBlock(envelope.values, envelope.images) + substituteVariables(envelope.instruction, envelope.values);
  return { text: `${files}${prompt}\n\n${closing}`, contextChars: files.length, promptChars: prompt.length };
}

const REPLY_CLOSING =
  `Reply with only the requested content, nothing else — no prose, no markdown, ` +
  `no code fences, no surrounding quotes, no explanation.`;

// A bare JSON array, so a Flow asking for "a few alternatives" never parses
// free text defensively on the client.
function optionsClosing(numOptions: number): string {
  return (
    `Return exactly ${numOptions} alternatives as a JSON array of strings, nothing else — ` +
    `no prose, no markdown, no code fences.`
  );
}

function objectsClosing(numObjects: number | undefined): string {
  const what =
    numObjects === undefined ? "the objects" : `exactly ${numObjects} ${numObjects === 1 ? "object" : "objects"}`;
  return (
    `Return ${what} as a JSON array, nothing else: no prose, no markdown, no code fences. ` +
    `Give each field a string, a number, true, false or null, never a list or another object.`
  );
}

// `@key` (an @-mention, not `Key:`/`key:`) matches what an instruction types
// to refer back to this exact image (e.g. flow's generate node's
// `@image_1`..`@image_5`, see flowNodes.ts), per Anthropic's multi-image
// guidance: introduce each image with a short label the prompt can name.
//
// Interleaving isn't required, so every label+image pair comes ahead of the
// instruction text (each dispatcher's `content` below), not spliced into it.
function buildImageBlocks(images: Record<string, GenerateImageInput>): PromptContentBlock[] {
  return Object.entries(images).flatMap(([key, image]) => [
    { type: "text" as const, text: `@${key}` },
    { type: "image" as const, mediaType: image.mediaType, data: image.data },
  ]);
}

// A context's pictures after the node's own images, each labeled as they
// are, with the file showing it, so the model knows what it pictures.
function buildPictureBlocks(pictures: readonly ContextPicture[]): PromptContentBlock[] {
  return pictures.flatMap((picture) => [
    { type: "text" as const, text: `@image_${picture.pin} (${picture.path}, shown in ${picture.note})` },
    { type: "image" as const, mediaType: picture.mediaType, data: picture.data },
  ]);
}

// The one call every generation makes: the prompt around its instruction,
// closed by the line naming the reply's shape, asked under the system prompt
// for that shape.
function generation(
  system: string,
  envelope: GenerateEnvelope,
  closing: string,
  model: string | undefined,
  signal?: AbortSignal,
  look?: GenerationLook,
  effort?: EffortLevel,
): Promise<ModelCall> {
  const call = async (context: ContextFile[] | undefined, tools?: CompletionTools): Promise<ModelCall> => {
    const pictures = (context ?? []).flatMap((file) => file.pictures ?? []);
    const prompt = buildPrompt({ ...envelope, context }, closing);
    const content = withImages(prompt.text, envelope.images, pictures);
    const made = await callModel(system, model, content, signal, tools, effort);
    // Images and tool schemas have no comparable text length. Split only
    // the plain request, before adding any earlier search calls.
    if (typeof content === "string" && !tools && made.usage?.input) {
      const input = made.usage.input;
      const rate = input / (system.length + content.length);
      const context = Math.round(prompt.contextChars * rate);
      const body = Math.round((prompt.contextChars + prompt.promptChars) * rate);
      made.inputEstimate = { context, prompt: body - context, instructions: input - body };
    }
    return pictures.length ? { ...made, pictures } : made;
  };
  return answered(look, envelope.context, call);
}

// The "run a generation" capability — a single-reply model call, behind
// /api/flow/generate.
export async function dispatchGenerate(
  envelope: GenerateEnvelope,
  model: string | undefined,
  signal?: AbortSignal,
  look?: GenerationLook,
  effort?: EffortLevel,
): Promise<GenerateResult> {
  return replyOf(await generation(REPLY_SYSTEM_PROMPT, envelope, REPLY_CLOSING, model, signal, look, effort));
}

// A single agent prompt carries both instructions. The fixed prefix keeps
// user text at the start of a Flow input from becoming a slash command.
export async function dispatchAgentText(
  envelope: Omit<GenerateEnvelope, "context">,
  model: string,
  complete: (prompt: string) => Promise<string>,
): Promise<GenerateResult> {
  const { text: prompt } = buildPrompt(envelope, REPLY_CLOSING);
  const text = await complete(`${REPLY_SYSTEM_PROMPT}\n\n${prompt}`);
  return replyOf({ text, model });
}

function withImages(
  prompt: string,
  images: Record<string, GenerateImageInput>,
  pictures: readonly ContextPicture[] = [],
): PromptContent {
  const imageBlocks = [...buildImageBlocks(images), ...buildPictureBlocks(pictures)];
  return imageBlocks.length > 0 ? [...imageBlocks, { type: "text" as const, text: prompt }] : prompt;
}

// The generateOptions counterpart — behind /api/flow/generate-options.
// Dispatches through the candidate-list path rather than the single-reply
// one, so callers get back ready-parsed candidates instead of raw text.
export async function dispatchGenerateOptions(
  envelope: GenerateOptionsEnvelope,
  model: string | undefined,
  signal?: AbortSignal,
  look?: GenerationLook,
  effort?: EffortLevel,
): Promise<OptionsResult> {
  const closing = optionsClosing(envelope.numOptions);
  const call = await generation(OPTIONS_SYSTEM_PROMPT, envelope, closing, model, signal, look, effort);
  return resultOf(call, (text) => ({ options: parseOptions(text, envelope.numOptions) }));
}

// Generate Objects' call, behind /api/flow/generate-objects: the options
// call with records in place of candidates.
export async function dispatchGenerateObjects(
  envelope: GenerateObjectsEnvelope,
  model: string | undefined,
  signal?: AbortSignal,
  look?: GenerationLook,
  effort?: EffortLevel,
): Promise<ObjectsResult> {
  const closing = objectsClosing(envelope.numObjects);
  const call = await generation(OBJECTS_SYSTEM_PROMPT, envelope, closing, model, signal, look, effort);
  return resultOf(call, (text) => ({ objects: parseObjects(text, envelope.numObjects) }));
}
