// The assistant's changes to the canvas on screen, both kinds behind one bar.
// One waiting for an answer is taken or left whole (wholeProposals.ts), and
// the canvas takes no edit until it is. One a thread has pending is the open
// canvas already: Edited is the canvas itself, edited as ever, and Original
// and Changes compare it with the space's own copy (pendingOriginal.ts).
import type { ParsedCanvas } from "../src/protocol/canvasFile.ts";
import { type CanvasMerge, type KeptCanvasEdit, mergeCanvasChange } from "../src/protocol/canvasMerge.ts";
import { type CanvasDrawing, type CanvasStandIn, canvasDrawing } from "./canvasReview.ts";
import { type ProposalShowing, wholeChangeControls } from "./editProposal.ts";
import { CANVAS_FIELDS, fieldNames, type LayerFacts } from "./lib/canvasChangeText.ts";
import { countText } from "./lib/dom.ts";
import { createPendingOriginal } from "./services/pendingOriginal.ts";
import type { SaveSource } from "./services/saveQueue.ts";
import type { ThreadReviews } from "./services/threadReviews.ts";
import { createWholeProposals, type WaitingChanges, type WholeProposals } from "./wholeProposals.ts";

/** What the changes ask of the canvas pane. */
export interface CanvasReviewView {
  /** The canvas shown, by space path. */
  shown(): string | undefined;
  /** The open canvas, whatever stands in for it. */
  live(): ParsedCanvas | undefined;
  /** The same, any typing or drag in it ended first: undefined with none
   * shown, or one that can't be saved. */
  current(): ParsedCanvas | undefined;
  read(text: string): ParsedCanvas | undefined;
  facts: LayerFacts;
  /** Shows `standIn` in the open canvas's place, or the canvas itself again. */
  stand(standIn: CanvasStandIn | undefined): void;
  /** Takes what the merge made as the canvas and saves it as `source`. Gives
   * the canvas as it is then. */
  land(merge: CanvasMerge, source: SaveSource): ParsedCanvas;
  /** Puts back the canvas as it was, to the byte. */
  restore(canvas: ParsedCanvas, source: SaveSource): ParsedCanvas;
  /** Selects what a line of a change names: false when the canvas has none. */
  reveal(target: string): boolean;
}

export interface CanvasProposalsDeps {
  view: CanvasReviewView;
  reviews: Pick<ThreadReviews, "owner" | "thread" | "subscribe">;
  announce(text: string): void;
}

export interface CanvasProposals extends Pick<WholeProposals, "propose" | "decideProposal" | "showLine"> {
  /** Original, Changes and Edited, with Accept and Reject for a change
   * waiting for an answer, for the group's toolbar. */
  readonly controls: HTMLElement;
  /** The canvas shown changed: another file, or its own read again. */
  shownChanged(): void;
  /** The space changed, and its own copy of a pending canvas may have. */
  spaceChanged(): void;
  /** The user edited the open canvas. */
  edited(): void;
  /** What the words read of the layers' files came in. */
  factsChanged(): void;
  dispose(): void;
}

const waiting: WaitingChanges<ParsedCanvas> = new Map();
// How long edits pause before the changes are counted again.
const RECOUNT_MS = 200;

function keptText(kept: KeptCanvasEdit): string {
  if (kept.kind === "canvas") return `the canvas's ${CANVAS_FIELDS[kept.field].toLowerCase()}`;
  const layer = `the layer ${JSON.stringify(kept.layer.name)}`;
  if (kept.kind === "layer") return `${layer}, which they changed, so it wasn't removed`;
  if (kept.kind === "gone") return `${layer}, which they removed`;
  if (kept.kind === "place") return `where ${layer} lies`;
  return `${fieldNames(kept.keys).join(" and ").toLowerCase()} on ${layer}`;
}

export function createCanvasProposals({ view, reviews, announce }: CanvasProposalsDeps): CanvasProposals {
  const controls = wholeChangeControls({
    show(picked) {
      if (proposals.reviewing()) proposals.show(picked);
      else if (compared) {
        showing = picked;
        looks.set(compared.path, { setId: compared.setId, showing });
        drawPending();
      }
    },
    decide: (accept) => proposals.decide(accept),
  });
  // The space's own copy of a pending canvas, and how the user looks at it,
  // which each canvas keeps while its set waits.
  let compared: { path: string; setId: string; was: ParsedCanvas; outdated: boolean } | undefined;
  let showing: ProposalShowing = "edited";
  const looks = new Map<string, { setId: string; showing: ProposalShowing }>();
  let recount = 0;
  // Draws a waiting change again, and the line it last picked: a redraw picks
  // none, leaving the layer the user picked since.
  let redraw: (() => void) | undefined;
  let line = -1;
  let pickedLine: number | undefined;

  // A change waiting for an answer has the bar first.
  function drawPending(): void {
    window.clearTimeout(recount);
    if (proposals.reviewing()) return;
    const now = compared && view.live();
    if (!compared || !now || now.readOnly !== undefined) {
      controls.close();
      view.stand(undefined);
      return;
    }
    const { standIn, count } = canvasDrawing({ was: compared.was, now }, showing, view.facts);
    controls.open({ count, pending: { outdated: compared.outdated } });
    controls.select(showing);
    view.stand(showing === "edited" ? undefined : standIn);
  }

  const proposals: WholeProposals = createWholeProposals<ParsedCanvas, CanvasMerge, CanvasDrawing>(
    {
      shown: view.shown,
      announce,
      controls: { open: controls.open, select: controls.select, close: drawPending },
      // One read only in part would land without the layers it couldn't read.
      read(text) {
        const canvas = view.read(text);
        return canvas?.readOnly === undefined ? canvas : undefined;
      },
      current: view.current,
      // A blank file says nothing of the size it opens at, so whatever the
      // change says is new.
      merge: (base, theirs, live) => mergeCanvasChange(live.source ? base : live, theirs, live),
      counts: ({ changes, kept }) => ({ changes: changes.length, kept: kept.length }),
      draws({ canvas, nowOf, kept }, live, picked, current) {
        line = current;
        return canvasDrawing({ was: live, now: canvas, nowOf, kept }, picked, view.facts, current);
      },
      review(drawingOf) {
        redraw = undefined;
        const live = drawingOf && view.current();
        if (!drawingOf) pickedLine = undefined;
        if (!drawingOf || !live) {
          drawPending();
          return undefined;
        }
        const drawing = drawingOf(live);
        if (!drawing) return undefined;
        const { picked, ...rest } = drawing.standIn;
        view.stand(line === pickedLine ? rest : { ...rest, picked });
        if (picked) pickedLine = line;
        redraw = () => {
          const again = drawingOf(live)?.standIn;
          if (again) view.stand({ ...again, picked: undefined });
        };
        return drawing;
      },
      land(merge, source, undo) {
        view.stand(undefined);
        const whole = undo && view.live()?.html === undo.left.html;
        const left = whole ? view.restore(undo.prior, source) : view.land(merge, source);
        drawPending();
        return left;
      },
      copy: (canvas) => canvas,
      noteFor: (path, { kept }) =>
        kept.length > 0
          ? `(The user had changed these in "${path}" since you read it, so theirs stayed: ${kept.map(keptText).join("; ")}.)`
          : undefined,
      touched({ changes }) {
        const count = changes.filter(({ kind }) => kind !== "canvas").length;
        return count > 0 ? countText(count, "layer") : "the canvas";
      },
      reveal: view.reveal,
    },
    waiting,
  );

  const original = createPendingOriginal(reviews, {
    shown: view.shown,
    compare({ setId, text, outdated }) {
      const path = view.shown();
      // One the set adds has nothing to be compared with.
      const was = text === null ? undefined : view.read(text);
      compared = path && was && was.readOnly === undefined ? { path, setId, was, outdated } : undefined;
      const look = path === undefined ? undefined : looks.get(path);
      showing = look?.setId === setId ? look.showing : "edited";
      drawPending();
    },
    clear() {
      compared = undefined;
      showing = "edited";
      drawPending();
    },
  });
  const offReviews = reviews.subscribe(() => original.sync());

  return {
    controls: controls.element,
    propose: proposals.propose,
    decideProposal: proposals.decideProposal,
    showLine(path, index, target) {
      pickedLine = undefined;
      return proposals.showLine(path, index, target);
    },
    shownChanged() {
      proposals.shownChanged();
      original.sync(true);
    },
    spaceChanged: () => original.sync(true),
    edited() {
      if (!compared) return;
      window.clearTimeout(recount);
      recount = window.setTimeout(drawPending, RECOUNT_MS);
    },
    factsChanged() {
      if (redraw) redraw();
      else if (compared && showing !== "edited") drawPending();
    },
    dispose() {
      window.clearTimeout(recount);
      offReviews();
    },
  };
}
