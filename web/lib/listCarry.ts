// An item carried along a vertical list by the pointer: those it passes step
// aside, it stays within the list's span, and it eases into its slot when let
// go. The host hears of the move only on the drop; until then the items'
// transforms are the carry's. Escape puts it back, and the click a carry's
// release sends is swallowed, so a press that carried never also clicks.

// How far a press travels before it carries the item rather than clicking.
const THRESHOLD_PX = 4;

export interface ListCarry {
  /** Holds the pointer while an item is carried, and wears `carrying`. */
  list: HTMLElement;
  /** The items as laid out, top to bottom, the pressed one among them. */
  items: readonly HTMLElement[];
  /** The pressed item, which wears `carried` while carried. */
  item: HTMLElement;
  /** Scrolled near its edges while an item is carried. */
  scroller?: HTMLElement;
  /** Its new place among the items. */
  onDrop(to: number): void;
  /** The element standing for the item once dropped, when the drop redraws
   * the list: the one that eases into the slot. */
  landed?(): HTMLElement | null;
}

/** Starts a carry from a press on `carry.item`; a press that never travels
 * past the threshold is left to be the click it is. */
export function carryFrom(down: PointerEvent, carry: ListCarry): void {
  const { list, items, item, scroller } = carry;
  const from = items.indexOf(item);
  if (items.length < 2 || from < 0) return;
  const others = items.filter((each) => each !== item);
  const listTop = () => list.getBoundingClientRect().top;
  // In the list's own coordinates, so a scroll under the carry moves nothing.
  let boxes: { top: number; bottom: number }[] = [];
  let grabAt = 0;
  let pitch = 0;
  let shift = 0;
  let pointerY = down.clientY;
  let lifted = false;
  let cancelled = false;
  let slot = from;
  let frame = 0;

  const lift = () => {
    lifted = true;
    const origin = listTop();
    boxes = items.map((each) => {
      const box = each.getBoundingClientRect();
      return { top: box.top - origin, bottom: box.bottom - origin };
    });
    grabAt = down.clientY - origin;
    const own = boxes[from];
    const gap = from + 1 < boxes.length ? boxes[from + 1].top - own.bottom : own.top - boxes[from - 1].bottom;
    pitch = own.bottom - own.top + gap;
    list.classList.add("carrying");
    item.classList.add("carried");
    list.setPointerCapture?.(down.pointerId);
    window.getSelection()?.removeAllRanges();
    if (scroller) frame = requestAnimationFrame(scrollNearEdge);
  };
  // It passes an item once its leading edge crosses that one's middle, so
  // carried to either end it lands there.
  const follow = () => {
    const own = boxes[from];
    const first = boxes[0];
    const last = boxes[boxes.length - 1];
    shift = Math.min(last.bottom - own.bottom, Math.max(first.top - own.top, pointerY - listTop() - grabAt));
    item.style.transform = `translateY(${shift}px)`;
    const middles = boxes.filter((_, index) => index !== from).map((box) => (box.top + box.bottom) / 2);
    slot = middles.filter((middle, index) => (index < from ? own.top : own.bottom) + shift > middle).length;
    others.forEach((each, index) => {
      const step = index >= slot && index < from ? pitch : index < slot && index >= from ? -pitch : 0;
      each.style.transform = step ? `translateY(${step}px)` : "";
    });
  };
  // The list scrolls under the carried item near its top or bottom edge,
  // faster the nearer the item is.
  const scrollNearEdge = () => {
    if (!scroller) return;
    const edge = scroller.getBoundingClientRect();
    const reach = Math.min(50, edge.height / 3);
    const top = listTop() + boxes[from].top + shift;
    const bottom = top + boxes[from].bottom - boxes[from].top;
    const lean =
      top < edge.top + reach
        ? (top - edge.top - reach) / reach
        : bottom > edge.bottom - reach
          ? (bottom - edge.bottom + reach) / reach
          : 0;
    if (lean !== 0) {
      scroller.scrollTop += Math.round(10 * Math.max(-1, Math.min(1, lean)));
      follow();
    }
    frame = requestAnimationFrame(scrollNearEdge);
  };
  const settle = () => {
    if (frame) cancelAnimationFrame(frame);
    list.classList.remove("carrying");
    item.classList.remove("carried");
    for (const each of items) each.style.transform = "";
    if (list.hasPointerCapture?.(down.pointerId)) list.releasePointerCapture(down.pointerId);
  };

  const onMove = (event: PointerEvent) => {
    if (cancelled) return;
    pointerY = event.clientY;
    if (!lifted) {
      if (Math.hypot(event.clientX - down.clientX, event.clientY - down.clientY) < THRESHOLD_PX) return;
      lift();
    }
    follow();
  };
  const onKey = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || !lifted || cancelled) return;
    event.preventDefault();
    event.stopPropagation();
    cancelled = true;
    settle();
  };
  // The others already stand where they land, so dropping the class with
  // the transforms slides none back; the carried one eases in from where it
  // was let go.
  const finish = (drop: boolean) => {
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onUp);
    window.removeEventListener("pointercancel", onCancel);
    window.removeEventListener("keydown", onKey, true);
    if (!lifted) return;
    swallowNextClick();
    if (cancelled) return;
    const before = item.getBoundingClientRect().top;
    settle();
    if (drop && slot !== from) carry.onDrop(slot);
    const landed = item.isConnected ? item : carry.landed?.();
    const after = landed?.getBoundingClientRect().top ?? before;
    if (landed && after !== before)
      landed.animate?.([{ transform: `translateY(${before - after}px)` }, {}], landing(list));
  };
  const onUp = () => finish(true);
  const onCancel = () => finish(false);
  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", onUp);
  window.addEventListener("pointercancel", onCancel);
  window.addEventListener("keydown", onKey, true);
}

// The tab drag's landing, read from the stylesheet's tokens.
function landing(from: HTMLElement): KeyframeAnimationOptions {
  const tokens = getComputedStyle(from);
  return {
    duration: Number.parseFloat(tokens.getPropertyValue("--tab-land-duration")) || 150,
    easing: tokens.getPropertyValue("--tab-move-easing").trim() || "ease-out",
  };
}

// It runs in the release's own task, before the click that release sends.
function swallowNextClick(): void {
  const swallow = (event: Event) => {
    event.stopPropagation();
    event.preventDefault();
  };
  window.addEventListener("click", swallow, { capture: true, once: true });
  setTimeout(() => window.removeEventListener("click", swallow, true));
}
