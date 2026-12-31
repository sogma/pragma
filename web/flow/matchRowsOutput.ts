import type { Disposable } from "../lib/disposable.ts";
import { buildCopyButton, el, iconButton } from "../lib/dom.ts";
import { type Flyout, openFlyout } from "../lib/flyout.ts";
import { createSegmented } from "../lib/segmented.ts";
import { type MatchRowsCard, matchCell } from "./matchRowsCard.ts";

const PORTS = ["rows", "top_row", "top_score", "count"] as const;
type Port = (typeof PORTS)[number];

function summary(card: MatchRowsCard, port: Port): string {
  if (port === "top_row") return "First match with its score";
  if (port === "top_score") return "Best match score out of 100";
  if (port === "count") return "Total matches before the limit";
  const total = card.outputs()?.count;
  const count = total?.type === "number" ? total.value : 0;
  return `${card.rows().length} of ${count} ${count === 1 ? "match" : "matches"} · highest score first`;
}

function listMatches(card: MatchRowsCard, body: HTMLElement): void {
  const header = el("div", "match-output-fields");
  const column = card.column();
  header.append(el("span", undefined, column), el("span", undefined, "match_score"));
  body.append(header);
  for (const [index, row] of card.rows().entries()) {
    const button = el("button", "match-output-item");
    button.type = "button";
    const text = el("span", undefined, matchCell(row[column]));
    text.dir = "auto";
    button.append(text, el("strong", undefined, String(row.match_score)));
    button.addEventListener("click", () => card.select(index));
    body.append(button);
  }
}

function inspect(card: MatchRowsCard, anchor: HTMLButtonElement, port: Port, onClose: () => void): Flyout {
  const panel = el("div", "popover flow-match-output");
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-label", "Output preview");
  const head = el("div", "match-output-head");
  const format = iconButton("match-output-json flow-node-textbox-copy", "Show JSON");
  const value = () => {
    const output = card.outputs()?.[port];
    return output?.type === "number" || output?.type === "object" ? output.value : undefined;
  };
  const json = () => JSON.stringify(value(), null, 2) ?? "";
  const copy = buildCopyButton("flow-node-textbox-copy", json);
  head.append(el("strong", undefined, "Output preview"), format, copy);
  const tabs = createSegmented<Port>(
    "Output",
    PORTS.map((key) => ({ value: key, label: key, className: "" })),
    (next) => {
      port = next;
      paint();
    },
  );
  const detail = el("div", "caption");
  const body = el("div", "match-output-body");
  panel.append(head, tabs.element, detail, body);
  let raw = false;
  format.addEventListener("click", () => {
    raw = !raw;
    paint();
  });

  function paint(): void {
    tabs.select(port);
    format.setAttribute("aria-pressed", String(raw));
    const current = value();
    format.disabled = copy.disabled = current === undefined;
    detail.textContent = current === undefined ? "No result to preview" : summary(card, port);
    body.replaceChildren();
    body.scrollTop = 0;
    if (current !== undefined) {
      if (raw || (port === "top_row" && !card.rows().length)) body.append(el("pre", undefined, json()));
      else if (port === "rows") listMatches(card, body);
      else if (port === "top_row") {
        for (const [key, field] of Object.entries(card.rows()[0])) {
          body.append(
            el("div", "match-output-key", key),
            el("div", undefined, matchCell(field) || JSON.stringify(field)),
          );
        }
      } else body.append(el("strong", "match-output-number", String(current)));
    }
    flyout.reposition();
    // Keep the comparison visible beside the list when there is room.
    const left = anchor.getBoundingClientRect().right + 12;
    if (left + panel.offsetWidth < window.innerWidth - 4) panel.style.left = `${left}px`;
    highlight();
  }

  function highlight(): void {
    if (raw || port !== "rows") return;
    body.querySelector('[aria-pressed="true"]')?.setAttribute("aria-pressed", "false");
    const current = body.children[card.index() + 1];
    current?.setAttribute("aria-pressed", "true");
    current?.scrollIntoView?.({ block: "nearest" });
  }

  anchor.setAttribute("aria-expanded", "true");
  const flyout = openFlyout(anchor, panel, () => {
    subscription.dispose();
    anchor.setAttribute("aria-expanded", "false");
    onClose();
  });
  let last: ReturnType<MatchRowsCard["outputs"]>;
  const subscription = card.onChange(() => {
    if (last && last === card.outputs()) highlight();
    else paint();
    last = card.outputs();
  });
  panel.querySelector<HTMLButtonElement>(".segmented-option[aria-pressed=true]")?.focus();
  return flyout;
}

// Only the label opens the preview. A drag from the dot must still start
// a wire, and both the dot and the label keep their pin menu.
export function bindMatchOutputs(card: MatchRowsCard, outputs: HTMLElement): Pick<MatchRowsCard, "show"> & Disposable {
  let open: Flyout | undefined;
  for (const port of PORTS) {
    const handle = outputs.querySelector(`[data-handleid="${port}"]`);
    const label = handle?.previousElementSibling;
    if (!(label instanceof HTMLButtonElement)) continue;
    label.type = "button";
    label.classList.add("nodrag", "flow-match-pin");
    label.setAttribute("aria-haspopup", "dialog");
    label.setAttribute("aria-expanded", "false");
    label.dataset.tooltip = `${label.dataset.tooltip}\nClick to preview`;
    label.addEventListener("click", () => {
      if (open && label.getAttribute("aria-expanded") === "true") open.close();
      else
        open = inspect(card, label, port, () => {
          open = undefined;
        });
    });
  }
  return { show: card.show, dispose: () => open?.close() };
}
