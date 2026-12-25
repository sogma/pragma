import type { CanvasPane } from "../../../web/view/panes/canvasPane.ts";

/** Waits for a canvas that has just opened to take an edit. Its pictures
 * decode to nothing in jsdom and its text's glyphs answer within a few turns,
 * so no timer is needed; one a test holds back leaves the canvas loading. */
export async function canvasLoaded(pane: Pick<CanvasPane, "isLoading">): Promise<void> {
  for (let turn = 0; turn < 20 && pane.isLoading(); turn++) await Promise.resolve();
}
