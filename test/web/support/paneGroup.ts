import { vi } from "vitest";
import type { PaneGroup } from "../../../web/services/editorPanes.ts";
import { fakeFileWork } from "./fakeFileWork.ts";

/** A group for a pane built outside any editor group: editing, not reading,
 * and formatted, with every chrome hook a spy. */
export function fakePaneGroup(overrides: Partial<PaneGroup> = {}): PaneGroup {
  return {
    element: document.createElement("div"),
    isReadingView: () => false,
    leaveReadingView: vi.fn(),
    canLeaveReadingView: () => true,
    isSourceMode: () => false,
    rendered: vi.fn(),
    setFlowRuns: vi.fn(),
    showRuns: vi.fn(),
    showInfo: vi.fn(),
    showControls: vi.fn(),
    setAddPropertyAvailable: vi.fn(),
    reportWordCount: vi.fn(),
    reportReadout: vi.fn(),
    announce: vi.fn(),
    notices: { begin: vi.fn(), add: vi.fn() },
    fileWork: fakeFileWork(),
    placeChanged: vi.fn(),
    viewChanged: vi.fn(),
    openToSide: vi.fn(async () => {}),
    besideDocument: () => undefined,
    onBesideChange: () => () => {},
    fileRemoval: vi.fn(() => ({ label: "Move to trash", run: vi.fn() })),
    ...overrides,
  };
}
