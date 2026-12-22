// Words and the paths they name, as the chat shows what the assistant looked at
// and where an image's copies went: one path beside the words, or several
// listed under them, one a line. Not a sentence: in running text a path too
// long for the rest of the line drops below the words whole (chat.css).

/** The row of `words` and `paths`; a row with no paths is the words alone. */
export function labeledPaths(words: string, paths: readonly HTMLElement[]): HTMLElement {
  const label = document.createElement("span");
  label.className = "chat-paths-words";
  label.textContent = words;
  const row = document.createElement("div");
  row.className = paths.length > 1 ? "chat-paths is-list" : "chat-paths";
  row.append(label);
  if (paths.length > 0) {
    const list = document.createElement("div");
    list.className = "chat-paths-list";
    list.append(...paths);
    row.append(list);
  }
  return row;
}
