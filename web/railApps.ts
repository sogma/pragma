// The rail's apps, each over the document of its kind that the editor area
// says is on screen.
import type { EditorArea } from "./editorArea.ts";
import type { CommandContext, CommandRegistry } from "./services/commands.ts";
import type { DialogService } from "./services/dialog.ts";
import type { SidebarViewsService } from "./services/sidebarViews.ts";
import { spaceTop } from "./services/spaceTop.ts";
import type { Tabs } from "./services/tabs.ts";
import type { TreeActions } from "./services/treeActions.ts";
import { CANVAS_VIEW_ID, createCanvasView } from "./view/sidebar/canvas.ts";
import { createFlowsView } from "./view/sidebar/flows.ts";

export interface RailApps {
  /** Moves the rail to the Canvas app, and leaves a collapsed sidebar so. */
  showCanvas(): void;
  /** A file of the space came, went or was saved. */
  noteSpaceChanged(): void;
  /** The launch has shown its tabs. */
  noteLaunched(): void;
}

export function registerRailApps(deps: {
  sidebarViews: SidebarViewsService;
  tabs: Tabs;
  editorArea: Pick<EditorArea, "canvasOnScreen" | "flowOnScreen">;
  treeActions: Pick<TreeActions, "newCanvas" | "carriesImages" | "droppedImages">;
  commands: Pick<CommandRegistry, "run">;
  commandContext(): CommandContext;
  dialog: DialogService;
}): RailApps {
  const { sidebarViews: sidebar, tabs, editorArea, treeActions, commands, commandContext, dialog } = deps;
  const apps = [
    createCanvasView({
      tabs,
      sidebar,
      canvas: editorArea.canvasOnScreen,
      newCanvas: (holding) => void treeActions.newCanvas(commandContext(), holding),
      drags: treeActions,
    }),
    createFlowsView({
      tabs,
      sidebar,
      flow: editorArea.flowOnScreen,
      newFlow: () =>
        void commands.run(
          "tree.newFlow",
          commandContext(),
          spaceTop(() => dialog),
        ),
    }),
  ];
  for (const app of apps) sidebar.register(app);
  return {
    showCanvas: () => sidebar.activate(CANVAS_VIEW_ID, { keepHidden: true }),
    noteSpaceChanged() {
      for (const app of apps) app.noteSpaceChanged();
    },
    noteLaunched() {
      for (const app of apps) app.noteLaunched();
    },
  };
}
