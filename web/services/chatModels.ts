// The chat's model and effort: the showing scope's, kept by the host with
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
  /** Names `scope`'s pick from now on. */
  show(scope: string): void;
}

export function createScopeChatModels(): ScopeChatModels {
  let scope = "";
  let shown = contextChatModel(scope);
  const model = new Emitter(shown.model.get());
  const effort = new Emitter(shown.effort.get());

  // Listeners hear only a change in what shows, so a switch between two
  // scopes on one pick redraws nothing.
  const mirror = (from: Setting<string>, to: Emitter<string>) =>
    from.subscribe((value) => {
      if (to.get() !== value) to.set(value);
    });
  let unfollow: (() => void)[] = [];
  function follow(): void {
    for (const stop of unfollow) stop();
    unfollow = [mirror(shown.model, model), mirror(shown.effort, effort)];
  }
  follow();

  const setting = (emitter: Emitter<string>, key: keyof ContextChatModel): Setting<string> => ({
    get: () => emitter.get(),
    set: (value) => shown[key].set(value),
    subscribe: (listener) => emitter.subscribe(listener),
  });
  return {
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
