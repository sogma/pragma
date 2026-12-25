// What a selected area offers, over a canvas's stage: Generative fill and the
// card it opens, and the mask it makes or changes. The card has the prompt in
// the chat composer's look, the images it is made from and the model, then
// what a fill under way or a failed one has to say. It draws what it is told
// and reports what is pressed; web/canvasFill.ts decides.
//
// Beside the stage, not in it, so a press, a key or the wheel in the card
// never reaches the canvas.
import { basenameOf } from "../../src/protocol/rootedPath.ts";
import { el, iconButton } from "./dom.ts";
import { createInlineError, type InlineError } from "./inlineError.ts";

export type FillCardState =
  | { kind: "ask"; action: "Generate" | "Try again"; canAsk: boolean; canAddImage: boolean; error?: InlineError }
  | { kind: "going"; seconds: number };

/** What the area can do for the selected layer's mask: make one, or show or
 * hide a part of the one that is picked, which takes Generative fill's place. */
export type AreaMasking = "add" | "edit" | undefined;

/** The buttons shown for a selected area. */
export interface AreaOffer {
  kind: "offer";
  masking: AreaMasking;
  repair?: "available" | "open";
}

/** What the buttons or the card sit under: a box in the stage's own pixels. */
export interface FillAnchor {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface FillDraft {
  prompt: string;
  references: readonly string[];
}

export interface CanvasFillCardDeps {
  modelButton: HTMLButtonElement;
  repair: HTMLElement;
  startRepair(): void;
  imageUrl(path: string): string;
  open(): void;
  addMask(): void;
  /** Shows the layer in the selected area, or hides it there. */
  showArea(shows: boolean): void;
  close(): void;
  ask(): void;
  stop(): void;
  addImage(anchor: HTMLElement): void;
  /** The prompt or its images changed. */
  edited(): void;
}

export interface CanvasFillCard {
  readonly buttons: HTMLElement;
  readonly element: HTMLElement;
  draft(): FillDraft;
  setDraft(draft: FillDraft): void;
  /** Shows the card as `state`, the buttons, or neither. */
  show(state: FillCardState | AreaOffer | undefined): void;
  /** Moves what shows to under `anchor`, or over it with no room under it. */
  place(anchor: FillAnchor): void;
  focus(): void;
  holdsFocus(): boolean;
}

/** Screen pixels between it and what it is under, and it and the stage's edges. */
const GAP = 12;
const EDGE = 8;

function textButton(label: string, className: string): HTMLButtonElement {
  const button = el("button", className, label);
  button.type = "button";
  return button;
}

/** What else stands over the stage, which the card stays clear of: the
 * controls in its lower right corner, and the Tools column down its right,
 * which is drawn over the card where they meet. */
export interface FillCardNeighbors {
  corner: HTMLElement;
  column: HTMLElement;
}

export function createCanvasFillCard(deps: CanvasFillCardDeps, { corner, column }: FillCardNeighbors): CanvasFillCard {
  const buttons = el("div", "canvas-area-buttons");
  buttons.setAttribute("role", "group");
  buttons.setAttribute("aria-label", "Selection");
  const offer = (label: string, className: string, run: () => void) => {
    const button = textButton(label, `btn ${className}`);
    button.addEventListener("click", run);
    buttons.append(button);
    return button;
  };
  const fill = offer("Generative fill", "btn-generate canvas-fill-button", () => deps.open());
  const repair = offer("Content-Aware Fill", "canvas-area-repair", deps.startRepair);
  const addMask = offer("Add mask", "canvas-area-mask", () => deps.addMask());
  const showing = offer("Show", "canvas-area-show", () => deps.showArea(true));
  const hiding = offer("Hide", "canvas-area-hide", () => deps.showArea(false));
  buttons.append(deps.repair);

  const element = el("div", "canvas-fill-card");
  element.setAttribute("role", "group");
  element.setAttribute("aria-label", "Generative fill");
  const prompt = el("textarea", "canvas-fill-prompt");
  prompt.rows = 2;
  prompt.placeholder = "Describe what goes here";
  prompt.setAttribute("aria-label", "Describe what goes here");
  const close = iconButton("canvas-fill-square canvas-fill-close", "Close");
  close.addEventListener("click", () => deps.close());
  const field = el("div", "canvas-fill-field");
  field.append(prompt, close);

  const add = iconButton("canvas-fill-square canvas-fill-add", "Add a reference image");
  add.addEventListener("click", () => deps.addImage(add));
  const pictures = el("div", "canvas-fill-references");
  const ask = textButton("Generate", "btn btn-generate canvas-fill-ask");
  ask.addEventListener("click", () => deps.ask());
  const asking = el("div", "canvas-fill-row");
  asking.append(add, pictures, deps.modelButton, ask);

  const status = el("span", "canvas-fill-status");
  status.setAttribute("role", "status");
  // The count is hidden from a screen reader, which would say each second.
  const seconds = el("span");
  seconds.setAttribute("aria-hidden", "true");
  const words = el("span", undefined, "Filling…");
  status.append(words, " ", seconds);
  const stop = textButton("Stop", "btn canvas-fill-stop");
  // It stands where Generate stood, so a double click there would stop the
  // fill its first press started.
  stop.addEventListener("click", (event) => {
    if (event.detail < 2) deps.stop();
  });
  const going = el("div", "canvas-fill-row");
  going.append(status, stop);

  let references: string[] = [];
  let shown: FillCardState | AreaOffer | undefined;
  let anchor: FillAnchor | undefined;
  let problem: HTMLElement | undefined;
  let error: InlineError | undefined;

  function drawReferences(): void {
    pictures.replaceChildren(
      ...references.map((path) => {
        const box = el("span", "canvas-fill-reference");
        const picture = el("img");
        picture.src = deps.imageUrl(path);
        picture.alt = basenameOf(path);
        picture.dataset.tooltip = basenameOf(path);
        const remove = iconButton("canvas-fill-reference-remove", `Remove ${basenameOf(path)}`);
        remove.addEventListener("click", () => {
          references = references.filter((each) => each !== path);
          drawReferences();
          prompt.focus();
          deps.edited();
        });
        box.append(picture, remove);
        return box;
      }),
    );
  }

  const canAsk = () => shown?.kind === "ask" && !ask.disabled;
  prompt.addEventListener("input", () => deps.edited());
  prompt.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
    event.preventDefault();
    if (canAsk() && !event.repeat) deps.ask();
  });

  function place(): void {
    const placed = shown?.kind === "offer" ? buttons : shown && element;
    const host = placed?.parentElement;
    if (!placed || !host || !anchor) return;
    const width = placed.offsetWidth;
    const height = placed.offsetHeight;
    const within = (at: number, room: number) => Math.round(Math.max(EDGE, Math.min(at, room - EDGE)));
    let left = within((anchor.left + anchor.right - width) / 2, host.clientWidth - width);
    const meets = corner.offsetWidth > 0 && left + width + EDGE > corner.offsetLeft;
    const room = (meets ? corner.offsetTop : host.clientHeight) - height;
    const over = anchor.top - GAP - height;
    const fits = anchor.bottom + GAP <= room - EDGE;
    let top = within(fits || over < EDGE ? anchor.bottom + GAP : over, room);
    // The column is the toolbar's, not the stage's, so it is measured on
    // screen. A stage too narrow for the two side by side has the card go
    // under it, where there is room.
    const stage = host.getBoundingClientRect();
    const beside = column.getBoundingClientRect();
    const side = Math.floor(beside.left - stage.left) - EDGE - width;
    const under = Math.ceil(beside.bottom - stage.top) + EDGE;
    if (beside.width > 0 && left > side && top < under) {
      if (side >= EDGE) left = side;
      else if (under <= room - EDGE) top = under;
    }
    // By `left`, it would wrap narrower the nearer it is to the far edge.
    placed.style.transform = `translate(${left}px, ${top}px)`;
  }

  function show(state: FillCardState | AreaOffer | undefined): void {
    // Its control under the keyboard may be gone in the new state, and the
    // canvas's keys with it.
    const focused = element.contains(document.activeElement);
    const offered = state?.kind === "offer" ? state : undefined;
    const asked = state?.kind === "offer" ? undefined : state;
    shown = state;
    buttons.hidden = !offered;
    deps.repair.hidden = offered?.repair !== "open";
    fill.hidden = !offered || offered.masking === "edit" || !deps.repair.hidden;
    repair.hidden = offered?.repair !== "available" || offered.masking === "edit";
    addMask.hidden = offered?.masking !== "add" || !deps.repair.hidden;
    showing.hidden = hiding.hidden = offered?.masking !== "edit";
    element.hidden = !asked;
    if (asked) {
      const busy = asked.kind === "going";
      prompt.readOnly = busy;
      asking.hidden = busy;
      going.hidden = !busy;
      const failed = asked.kind === "ask" ? asked.error : undefined;
      if (failed !== error) {
        problem?.remove();
        problem = failed && createInlineError(failed);
        if (problem) field.after(problem);
        error = failed;
      }
      if (asked.kind === "going") seconds.textContent = `${asked.seconds} s`;
      else {
        ask.textContent = asked.action;
        ask.disabled = !asked.canAsk;
        add.disabled = !asked.canAddImage;
      }
      const held = document.activeElement;
      if (focused && !(held instanceof HTMLElement && element.contains(held) && !held.closest("[hidden]"))) {
        prompt.focus();
      }
    }
    place();
  }

  element.append(field, asking, going);
  show(undefined);

  return {
    buttons,
    element,
    draft: () => ({ prompt: prompt.value.trim(), references }),
    setDraft(draft) {
      prompt.value = draft.prompt;
      references = [...draft.references];
      drawReferences();
    },
    show,
    place(next) {
      anchor = next;
      place();
    },
    focus: () => prompt.focus({ preventScroll: true }),
    holdsFocus: () => element.contains(document.activeElement) || buttons.contains(document.activeElement),
  };
}
