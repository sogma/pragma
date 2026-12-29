// The Flows app (documentApp.ts): the nodes of the Flow on screen, and under
// them the whole of its graph small. It reads nothing of the Flow while it is
// hidden.
import { fetchRecentFlows } from "../../core/apiClient.ts";
import { createFlowMap } from "../../flow/flowMap.ts";
import type { OpenFlow } from "../../flow/flowReader.ts";
import { createNodeList } from "../../flow/nodeList.ts";
import { createRecentFlows } from "../../flow/recentFlows.ts";
import { el } from "../../lib/dom.ts";
import { createNavigator } from "../../lib/navigator.ts";
import { createSection } from "../../lib/section.ts";
import { createDocumentApp, type DocumentApp, type DocumentAppDeps } from "../../services/documentApp.ts";
import { createFlowTiles, type FlowTiles } from "../../services/flowTiles.ts";
import * as settings from "../../services/settings.ts";

export const FLOWS_VIEW_ID = "flows";

// --icon-flow at the rail's size, inline as every rail glyph is.
const ICON = `<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
  <circle cx="18" cy="4.5" r="2.5" />
  <circle cx="6" cy="19.5" r="2.5" />
  <path d="M15.6 5.2C12.5 5.8 12 8.5 12 12S11.5 18.2 8.4 18.8" />
  <path d="M7.5 12H16.5" />
</svg>`;

export interface FlowsViewDeps extends DocumentAppDeps {
  flow: { subscribe(listener: (flow: OpenFlow | undefined) => void): () => void };
  newFlow(): void;
  // The app's own, unless a test hands in others.
  fetchRecent?: typeof fetchRecentFlows;
  tiles?: FlowTiles;
}

export function createFlowsView(deps: FlowsViewDeps): DocumentApp {
  let flow: OpenFlow | undefined;
  let showing = false;

  const list = createNodeList(() => nodes.setOpen(true));
  const nodes = createSection({
    title: "Nodes",
    glyph: "list-tree",
    body: list.element,
    open: settings.flowNodesOpen,
    onToggle: follow,
  });
  nodes.element.classList.add("document-app-main");
  // Past the section's own buttons, which go as it folds.
  nodes.header.append(list.problemCount);

  const map = createFlowMap();
  const navigator = createNavigator(map.element, () => flow?.reader);
  const navigatorBody = el("div");
  navigatorBody.append(navigator.element);
  const whole = createSection({
    title: "Navigator",
    glyph: "compass",
    body: navigatorBody,
    open: settings.flowNavigatorOpen,
    onToggle: follow,
  });

  const reason = el("p", "document-app-reason");

  let followed: (() => void)[] = [];

  // Listens for what the open sections draw, and for nothing while hidden.
  function follow(): void {
    for (const stop of followed) stop();
    followed = [];
    if (!showing) return;
    if (flow) {
      followed.push(flow.reader.onChange(draw));
      if (settings.flowNavigatorOpen.get()) followed.push(flow.reader.onView(navigator.frame));
    }
    draw();
  }

  function draw(): void {
    const reader = flow?.reader;
    const shown = reader?.graph() !== undefined;
    nodes.element.hidden = whole.element.hidden = !shown;
    reason.hidden = !reader || shown;
    reason.textContent = reader?.isAppMode()
      ? "App mode hides the graph."
      : "Keep or discard the assistant’s changes to see the nodes.";
    list.draw();
    navigator.cover(reader && settings.flowNavigatorOpen.get() ? map.draw(reader) : undefined);
  }

  return createDocumentApp(
    {
      id: FLOWS_VIEW_ID,
      label: "Flows",
      icon: ICON,
      className: "flows-view",
      kind: "flow",
      document: deps.flow,
      rail: { always: settings.flowsOnRail, description: "Show even when no Flow is open.", pickedOnly: true },
      sections: [nodes.element, reason, whole.element],
      onDocument(next) {
        flow = next;
        list.setFlow(next);
        navigator.frame(undefined);
        follow();
      },
      onShowing(now) {
        showing = now;
        follow();
      },
      create: { label: "New Flow", glyph: "flow", run: deps.newFlow },
      recent: {
        title: "Recent Flows",
        open: settings.flowRecentOpen,
        underOpen: settings.flowRecentUnderOpen,
        none: "No Flows in this space yet.",
        failed: "The recent Flows couldn't be read.",
        list: (host) =>
          createRecentFlows({
            ...host,
            fetch: deps.fetchRecent ?? fetchRecentFlows,
            tiles: deps.tiles ?? createFlowTiles(),
          }),
      },
    },
    deps,
  );
}
