import { el, iconButton } from "./dom.ts";

// Keep the heading and the diff independent. A proposal's decision changes
// the heading without replacing the diff, and History switches the diff
// without replacing the focused comparison button.
export function createChangePage(copyLabel: string, copyText: () => string | undefined, actions: HTMLElement) {
  const element = el("div", "editor-version");
  const copy = iconButton("", copyLabel);
  copy.append(el("span", "version-copy-icon"));
  copy.addEventListener("click", () => {
    const text = copyText();
    if (text !== undefined) navigator.clipboard.writeText(text).catch(() => undefined);
  });
  const toolbar = el("div", "version-toolbar");
  toolbar.append(copy, actions);

  const page = el("div", "version-page");
  const heading = el("div", "version-heading");
  const who = el("span", "version-who");
  const dot = el("span", "caption", "·");
  dot.setAttribute("aria-hidden", "true");
  const when = el("span", "caption version-when");
  heading.append(who, dot, when);
  const body = el("div", "version-body");

  function clear() {
    body.replaceChildren();
    page.replaceChildren();
    element.replaceChildren();
  }

  return {
    element,
    toolbar,
    copy,
    body,
    clear,
    setHeading(by: string, at: string) {
      who.textContent = by;
      when.textContent = at;
    },
    show(...details: HTMLElement[]) {
      page.replaceChildren(heading, ...details, body);
      element.replaceChildren(page);
    },
    missing(message: string) {
      clear();
      element.append(el("p", "caption version-note version-missing", message));
    },
  };
}
