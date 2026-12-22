// The model lists every picker reads: the text list behind the chat's chip,
// Settings' text default and a Flow's text fields; the image and video lists
// behind Settings' defaults of those kinds and a Flow's fields. Each carries
// its kind's default, config.json's, and the text list that default's effort.
// One copy of each, so no picker keeps a list the others have outgrown.
//
// A list is fetched when a picker first asks for it, and again on every
// `refresh`, which a provider or MCP server change must call.
import {
  type EffortLevel,
  effortFor,
  type ImageModelsResponse,
  isEffortLevel,
  type ModelsResponse,
  type VideoModelsResponse,
} from "../../src/protocol/api.ts";
import {
  fetchImageModels,
  fetchModels,
  fetchVideoModels,
  postDefaultEffort,
  postDefaultImageModel,
  postDefaultModel,
  postDefaultVideoModel,
} from "../core/apiClient.ts";
import { Emitter } from "../lib/emitter.ts";
import type { ModelKind } from "../lib/modelPicker.ts";
import type { SpaceChanges } from "./spaceChanges.ts";

interface Lists {
  text: ModelsResponse;
  image: ImageModelsResponse;
  video: VideoModelsResponse;
}

const FETCH: { [K in ModelKind]: () => Promise<Lists[K]> } = {
  text: fetchModels,
  image: fetchImageModels,
  video: fetchVideoModels,
};
const FAILURE: Record<ModelKind, string> = {
  text: "Couldn't load the model list",
  image: "Couldn't load the image model list",
  video: "Couldn't load the video model list",
};

export interface ModelListsDeps {
  textDefault?: SpaceChanges["textDefault"];
  // A picker has nowhere to say why its menu is empty, so a failed fetch is
  // a Console warning.
  modelConsole: { logEntry(level: "warn", kind: string, label: string, content: string): void };
}

export interface ModelLists {
  /** The kind's list from its last fetch: undefined until one answers, and after one fails. */
  get<K extends ModelKind>(kind: K): Lists[K] | undefined;
  /** Fetches the kind's list, unless it has been asked for already. */
  load(kind: ModelKind): void;
  /** Waits for the latest listing. A failed fetch leaves the default unknown. */
  ready(kind: ModelKind): Promise<boolean>;
  /** Fetches again every list asked for so far. */
  refresh(): Promise<void>;
  /** The kind's default: "" for none, and until its list arrives. */
  defaultOf(kind: ModelKind): string;
  /** Saves the kind's default, "" for none, rejecting with the server's reason. */
  setDefault(kind: ModelKind, ref: string, space?: string): Promise<void>;
  /** The text default's effort: "" for the model's own, and until the text list arrives. */
  defaultEffort(): string;
  /** Saves the text default's effort, "" for the model's own, rejecting with the server's reason. */
  setDefaultEffort(pick: string): Promise<void>;
  /**
   * The level a text call on `ref`, "" following the default model, runs at
   * for `pick`, "" for none: the pick at the model's nearest level, or, for
   * a call following the default that picks none, the default's effort, as
   * the host fills it in. Undefined is the model's own.
   */
  effortOf(ref: string, pick: string): EffortLevel | undefined;
  /** Fires now, then whenever a fetch settles or a default is saved. */
  subscribe(listener: () => void): () => void;
}

export function createModelLists(deps: ModelListsDeps): ModelLists {
  const lists = new Emitter<Partial<Lists>>({});
  // Each kind's newest fetch. A refresh can start while an older fetch is
  // out, and the older one landing last would undo the change it follows.
  const newest: Partial<Record<ModelKind, number>> = {};
  let fetches = 0;
  const pending: Partial<Record<ModelKind, PromiseWithResolvers<boolean>>> = {};
  let textSaves = Promise.resolve();
  // A slider sends a save per step: each waits for the last, so the host
  // keeps the step that came last.
  let effortSaves: Promise<unknown> = Promise.resolve();

  async function fetchList<K extends ModelKind>(kind: K): Promise<void> {
    const ticket = ++fetches;
    newest[kind] = ticket;
    pending[kind] ??= Promise.withResolvers<boolean>();
    let list: Lists[K] | undefined;
    try {
      list = await FETCH[kind]();
    } catch (error) {
      if (newest[kind] !== ticket) return;
      const message = error instanceof Error ? error.message : "Request failed.";
      deps.modelConsole.logEntry("warn", "Models", FAILURE[kind], message);
    }
    if (newest[kind] !== ticket) return;
    const next: Partial<Lists> = { ...lists.get() };
    next[kind] = list;
    pending[kind]?.resolve(!!list);
    delete pending[kind];
    lists.set(next);
  }

  // A delayed poll may predate a save in this window. Re-read the list
  // on a mismatch so a stale poll can never restore the old model.
  deps.textDefault?.subscribe((current) => {
    if (!current || newest.text === undefined) return;
    const stored = lists.get().text;
    if (stored?.defaultModel !== current.model || stored.defaultEffort !== current.effort) void fetchList("text");
  });

  return {
    get: (kind) => lists.get()[kind],
    load(kind) {
      if (newest[kind] === undefined) void fetchList(kind);
    },
    async ready(kind) {
      if (newest[kind] === undefined) void fetchList(kind);
      return pending[kind]?.promise ?? !!lists.get()[kind];
    },
    async refresh() {
      await Promise.all((Object.keys(newest) as ModelKind[]).map((kind) => fetchList(kind)));
    },
    defaultOf: (kind) => lists.get()[kind]?.defaultModel ?? "",
    // Set in the list at once, so every picker following the default names
    // the new one without waiting on a listing, which can take seconds. Then
    // fetched again: a fetch already out may have read the old default, and
    // the newer fetch is the one whose answer lands.
    async setDefault(kind, ref, space) {
      if (kind === "text") {
        const save = textSaves.then(() => (space ? postDefaultModel(ref, space) : postDefaultModel(ref)));
        textSaves = save.catch(() => undefined);
        await save;
      } else if (kind === "image") await postDefaultImageModel(ref);
      else await postDefaultVideoModel(ref);
      const next: Partial<Lists> = { ...lists.get() };
      const list = next[kind];
      if (list) Object.assign(next, { [kind]: { ...list, defaultModel: ref || null } });
      lists.set(next);
      void fetchList(kind);
    },
    defaultEffort: () => lists.get().text?.defaultEffort ?? "",
    async setDefaultEffort(pick) {
      const level = isEffortLevel(pick) ? pick : "";
      const save = effortSaves.then(() => postDefaultEffort(level));
      effortSaves = save.catch(() => undefined);
      await save;
      const text = lists.get().text;
      if (text) lists.set({ ...lists.get(), text: { ...text, defaultEffort: level || null } });
      void fetchList("text");
    },
    effortOf(ref, pick) {
      const text = lists.get().text;
      const model = ref || text?.defaultModel;
      const levels = text?.models.find((entry) => entry.id === model)?.effortLevels;
      return effortFor(pick || (ref ? "" : (text?.defaultEffort ?? "")), levels);
    },
    subscribe: (listener) => lists.subscribe(() => listener()),
  };
}
