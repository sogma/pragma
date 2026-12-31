// The toolkit runner: runs a Flow toolkit's buttons (flow/toolkitAction.ts),
// each click a run of its own beside any other going. The document and live
// editor are bound at the click, never read from the active tab, so a
// mid-run tab switch can't retarget a run; its grant prompts are top-level,
// over whatever pane is active.
//
// Each run asks through permissions of its own: they deny a prompt whose
// subject moved on, so runs sharing one would deny each other's.
import type { FileResponse } from "../core/apiClient.ts";
import {
  runToolkitAction,
  type ToolkitActionDeps,
  type ToolkitInvocation,
  type ToolkitRow,
  type ToolkitRun,
} from "../flow/toolkitAction.ts";
import type { FileWork } from "../services/fileWork.ts";
import { createPermissions, type PermissionsDeps } from "../services/permissions.ts";

export interface ToolkitRunnerDeps extends PermissionsDeps {
  // The Flow's graph, read fresh at each click.
  loadFile(path: string): Promise<FileResponse>;
  modelLists: ToolkitActionDeps["modelLists"];
  ensureAgent?: ToolkitActionDeps["ensureAgent"];
  modelConsole: ToolkitActionDeps["modelConsole"];
  notices: ToolkitActionDeps["notices"];
  fileWork: Pick<FileWork, "start">;
}

/** One click's run. */
export interface StartedToolkitRun {
  // What it shows once it ends; rejects naming the node that failed and why.
  readonly done: Promise<ToolkitRun>;
  // Stops it, failing `done` with `reason`.
  stop(reason: string): void;
}

export interface ToolkitRunner {
  start(invocation: ToolkitInvocation, actionId: string, row?: ToolkitRow): StartedToolkitRun;
  dispose(): void;
}

export function createToolkitRunner(deps: ToolkitRunnerDeps): ToolkitRunner {
  const going = new Set<(reason: string) => void>();

  return {
    start(invocation, actionId, row) {
      const permissions = createPermissions(deps);
      const controller = new AbortController();
      const stop = (reason: string) => {
        if (controller.signal.aborted) return;
        controller.abort(new Error(reason));
        permissions.unmount(); // closes a grant prompt the run is waiting on
      };
      going.add(stop);
      // A row tool can wait for a choice as long as the Table stays open.
      // Only its confirmed action belongs on the document's status bar.
      const begin = () => deps.fileWork.start("Running", invocation.flow.path, invocation.path);
      let work = invocation.activeRow ? undefined : begin();
      const onRow = invocation.activeRow && row?.selectItem;
      const hooks = onRow
        ? {
            ...row,
            selectItem: async (...args: Parameters<typeof onRow>) => {
              const choice = await onRow(...args);
              if (choice && !controller.signal.aborted) work ??= begin();
              return choice;
            },
          }
        : row;
      const running = runToolkitAction(
        invocation,
        actionId,
        {
          permissions,
          work: { callStarted: (model) => work?.callStarted(model), callEnded: (model) => work?.callEnded(model) },
          ...deps,
        },
        controller.signal,
        hooks,
      );
      const done = running.finally(() => {
        going.delete(stop);
        work?.end();
        permissions.dispose();
      });
      return { done, stop };
    },
    dispose() {
      for (const stop of [...going]) stop("The toolkit runner was disposed");
    },
  };
}
