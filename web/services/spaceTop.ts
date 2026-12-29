// A create at the space's top, from a surface that draws no entry to type its
// name on, as an empty tab or an app on the rail: the name is typed in a
// dialog, and the sidebar stays as it is.
import { pendingFileType } from "../core/paths.ts";
import { createPlaceholder, createTitle } from "../lib/inlineEdit.ts";
import type { DialogService } from "./dialog.ts";
import type { TreeTarget } from "./treeActions.ts";

/** What a tree command that creates is handed for it: the tree's argument for
 * the space around its rows. */
export function spaceTop(dialog: () => Pick<DialogService, "prompt">): TreeTarget {
  return {
    node: null,
    naming: {
      // It holds no entry to rename.
      rename: () => undefined,
      create(pending, submit) {
        // Nothing holds focus while the name is asked for. The dialog hands it
        // back on close: to a caret in the other group, where a press doesn't
        // focus a button, which would move the open there; or to the pressed
        // button, ringed by Chrome until the new file takes its place.
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
        void dialog()
          .prompt({
            title: createTitle(pending),
            icon: { glyph: pendingFileType(pending) },
            placeholder: createPlaceholder(pending),
            submitLabel: "Create",
            validate: (value) => (value.trim() ? undefined : "Enter a name."),
          })
          .then((value) => {
            if (value !== null) submit(value);
          });
      },
    },
  };
}
