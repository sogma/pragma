// The menus on a link and on the Links tab's rows. The panes open them and
// the editor area fills them (editorArea.ts).

/** The menu a right-click on a row in Links opens. Its argument is
 * `{ file }`, the linked file's rooted path. */
export const LINKED_FILE_MENU = "editor.linkedFile";

/** The menu above the text menu's items on a link in the text, edited or
 * read, which can also show its row. Its argument is the link's `{ file }`,
 * or a folder link's `{ folder }`. */
export const LINKED_NAME_MENU = "editor.linkedName";

/** The menu a right-click on a Backlinks row opens. Its argument is
 * `{ file, target }`: the linking note, and the document it links to. */
export const LINKED_FROM_MENU = "editor.linkingNote";
