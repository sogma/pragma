// Desktop routes Pragma links through the main process, which can switch
// spaces. A browser window can only open an entry in its own space.

import type { LinkRequest } from "../../src/protocol/api.ts";
import type { PragmaElectronBridge } from "../core/apiClient.ts";
import { readSpaceLink } from "../core/pragmaLinks.ts";
import { type Disposable, DisposableStore, listen, toDisposable } from "../lib/disposable.ts";
import { asPragmaUrl, handlePragmaLinks } from "../lib/externalLinks.ts";
import type { OpenPlace } from "../lib/openPlace.ts";
import type { Tabs } from "./tabs.ts";

export interface LinkRequestDeps {
  tabs: Pick<Tabs, "openSpacePath">;
  switchSpace(path: string): Promise<void>;
  notify(message: string): void;
}

export function takeLinkRequests(
  bridge: Pick<PragmaElectronBridge, "takeLink" | "onLinkWaiting"> | undefined,
  deps: LinkRequestDeps,
): Disposable {
  const act = async (request: LinkRequest | null, place: OpenPlace = "tab"): Promise<void> => {
    if (request === null) return;
    if ("refusal" in request) return deps.notify(request.refusal);
    if ("switchSpace" in request) return deps.switchSpace(request.switchSpace);
    const { path, folder } = request.open;
    // A link to the space itself asks for what the window already shows.
    if (path !== "") await deps.tabs.openSpacePath(folder ? `${path}/` : path, { place });
  };
  if (!bridge) {
    const open = (url: string, place?: OpenPlace) => {
      const read = readSpaceLink(url);
      void act("refusal" in read ? read : { open: read.link }, place);
    };
    const followAddress = () => {
      const link = asPragmaUrl(window.location.href);
      if (link) open(link);
    };
    const store = new DisposableStore();
    store.add(handlePragmaLinks(document.body, open));
    store.add(listen(window, "hashchange", followAddress));
    followAddress();
    return store;
  }
  const take = () => void bridge.takeLink().then(act, () => undefined);
  const stop = bridge.onLinkWaiting(take);
  take();
  return toDisposable(stop);
}
