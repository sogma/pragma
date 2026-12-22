// The chat model and its effort: the showing scope's, kept by the host with
// the scope's other picks, never this browser, since a model is named by a
// provider this install set up.
import { Emitter } from "../lib/emitter.ts";
import { type ContextChatModel, contextChatModel } from "./contextPicks.ts";
import type { Setting } from "./settings.ts";

export interface ScopeChatModels {
  /** The showing scope's model, a "<providerId>/<model>" ref or blank to
   * follow the default text model. */
  readonly model: Setting<string>;
  /** The showing scope's effort, a level or blank for the model's own. */
  readonly effort: Setting<string>;
  readonly state: Pick<ContextChatModel["state"], "get" | "subscribe">;
  /** Names `scope`'s pick from now on. */
  show(scope: string): void;
}

export function createScopeChatModels(): ScopeChatModels {
  let scope = "";
  let shown = contextChatModel(scope);
  const model = new Emitter(shown.model.get());
  const effort = new Emitter(shown.effort.get());
  const state = new Emitter(shown.state.get());

  // Listeners hear only a change in what shows, so a switch between two
  // scopes on one pick redraws nothing.
  const mirror = <T>(from: Setting<T>, to: Emitter<T>) =>
    from.subscribe((value) => {
      if (to.get() !== value) to.set(value);
    });
  let unfollow: (() => void)[] = [];
  function follow(): void {
    for (const stop of unfollow) stop();
    unfollow = [mirror(shown.model, model), mirror(shown.effort, effort), mirror(shown.state, state)];
  }
  follow();

  const setting = (emitter: Emitter<string>, key: "model" | "effort"): Setting<string> => ({
    get: () => emitter.get(),
    set(value) {
      shown[key].set(value);
      if (key === "model") shown.state.set("ready");
    },
    subscribe: (listener) => emitter.subscribe(listener),
  });
  return {
    state,
    model: setting(model, "model"),
    effort: setting(effort, "effort"),
    show(next) {
      if (next === scope) return;
      scope = next;
      shown = contextChatModel(next);
      follow();
    },
  };
}
