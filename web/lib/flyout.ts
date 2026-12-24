// A popover anchored to the control that opened it: where it sits, and what
// dismisses it. Every popover opens through here, so only one is ever open,
// and one Escape command closes it wherever focus is.
import type { CommandRegistry } from "../services/commands.ts";
import type { KeybindingRegistry } from "../services/keybindings.ts";

// Below the anchor, flipped above or clamped sideways when it wouldn't fit,
// in viewport coordinates for a `position: fixed` popover. It measures the
// popover, so append the popover to the document first.
export function positionPopover(popover: HTMLElement, anchor: HTMLElement): void {
  const rect = anchor.getBoundingClientRect();
  const margin = 4;
  const width = popover.offsetWidth;
  const height = popover.offsetHeight;

  let left = rect.left;
  if (left + width > window.innerWidth - margin) left = window.innerWidth - margin - width;
  if (left < margin) left = margin;

  let top = rect.bottom + margin;
  if (top + height > window.innerHeight - margin) top = rect.top - margin - height;
  if (top < margin) top = margin;

  popover.style.left = `${left}px`;
  popover.style.top = `${top}px`;
}

/** Where a popover that grows out of a bar at the window's foot stands:
 * flush on `bar`, over its top border, with `inner`, something in the
 * popover, in line with `outer`, something in the bar. */
export interface FlyoutStand {
  bar: HTMLElement;
  inner: HTMLElement;
  outer: HTMLElement;
}

// Held by its foot, so it grows upward. It keeps within the bar's sides, until
// a narrow bar would leave it too little to read: it then runs on past the
// bar's end, and gives up its line only at the window's edge.
function standPopover(popover: HTMLElement, { bar, inner, outer }: FlyoutStand): void {
  const rect = bar.getBoundingClientRect();
  const margin = 8;
  const readable = 280;
  const inset = inner.getBoundingClientRect().left - popover.getBoundingClientRect().left;
  const left = Math.max(rect.left, outer.getBoundingClientRect().left - inset);
  popover.style.maxWidth = `${Math.max(rect.right - margin - left, readable)}px`;
  popover.style.maxHeight = `${rect.top - margin}px`;
  popover.style.left = `${Math.min(left, window.innerWidth - margin - popover.offsetWidth)}px`;
  popover.style.bottom = `${window.innerHeight - rect.top - bar.clientTop}px`;
}

// Outside-click and resize dismissal for an anchored flyout, whose own
// targets `holds` names. The returned teardown removes `el` itself and hands
// focus back to `anchor` when it was inside.
//
// A press outside closes the flyout only once it ends as a click, so a
// press that becomes a drag, a file dragged in from the tree, leaves it
// open to drop on. A right or middle press closes it at once. Both are
// armed a tick late, so the click that opened the flyout can't close it.
//
// A press in a menu leaves the flyout open: anything outside closes the
// flyout first, so a menu showing over it was opened from it, as a Flow
// picker is from a Class's Toolkit, and a pick there is part of its use.
function wireFlyoutDismiss(
  el: HTMLElement,
  anchor: HTMLElement,
  holds: (target: Node) => boolean,
  onDismiss: () => void,
): () => void {
  const outside = (target: EventTarget | null): boolean => {
    if (!(target instanceof Node) || holds(target)) return false;
    return !(target instanceof Element && target.closest('[role="menu"]'));
  };
  let pressedOutside = false;
  const onPointerDown = (event: PointerEvent): void => {
    pressedOutside = outside(event.target);
    if (pressedOutside && event.button !== 0) onDismiss();
  };
  const onClick = (): void => {
    if (pressedOutside) onDismiss();
    pressedOutside = false;
  };
  const onResize = (): void => onDismiss();

  const arm = window.setTimeout(() => {
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("click", onClick);
  }, 0);
  window.addEventListener("resize", onResize);

  return () => {
    window.clearTimeout(arm);
    document.removeEventListener("pointerdown", onPointerDown);
    document.removeEventListener("click", onClick);
    window.removeEventListener("resize", onResize);
    const restore = el.contains(document.activeElement);
    el.remove();
    if (restore) anchor.focus();
  };
}

// How far down the window a popover with nothing to hang under opens, as
// the palette does, centred across it.
export const topPlace = (): number => Math.round(window.innerHeight * 0.12);

export interface Flyout {
  readonly element: HTMLElement;
  close(): void;
  // Re-places it, for content that changed its size.
  reposition(): void;
}

interface OpenFlyout {
  anchor: HTMLElement;
  element: HTMLElement;
  close(): void;
}

// The open popovers, each opened from inside the one before it. One opened
// anywhere else closes them all first, as a menu does, so one stays open at
// a time, besides one opened from inside it.
const stack: OpenFlyout[] = [];

export interface FlyoutOptions {
  /** The anchor only takes focus back, as for a popover opened in a menu's
   * place: a click on it closes the popover as any outside click does. */
  returnOnly?: boolean;
  /** It takes files dragged in from the sidebar, so presses and focus there
   * leave it open while a folder is opened to find one. It closes once its
   * anchor stops showing, as when a file opened from the tree takes the
   * anchor's pane. */
  takesSidebarDrops?: boolean;
  /** It stands on a bar rather than hanging from its anchor. */
  standsOn?: FlyoutStand;
}

const inSidebar = (target: Node): boolean => document.getElementById("sidebar")?.contains(target) === true;

/** Opens `element` as a popover under `anchor`, or above it where it won't
 * fit, closed by an outside click, a resize, Escape, or focus moving away.
 * `onClose` hears every way it closes. */
export function openFlyout(
  anchor: HTMLElement,
  element: HTMLElement,
  onClose?: () => void,
  options: FlyoutOptions = {},
): Flyout {
  const opener = stack.findLastIndex((open) => open.element.contains(anchor));
  for (const open of stack.slice(opener + 1).reverse()) open.close();
  document.body.appendChild(element);
  const place = (): void =>
    options.standsOn ? standPopover(element, options.standsOn) : positionPopover(element, anchor);
  place();

  const self: OpenFlyout = { anchor, element, close };
  // A popover opened from inside it is part of its use, as its anchor is.
  const holds = (target: Node): boolean =>
    element.contains(target) ||
    (!options.returnOnly && anchor.contains(target)) ||
    (options.takesSidebarDrops === true && inSidebar(target)) ||
    stack.slice(stack.indexOf(self) + 1).some((open) => open.element.contains(target));
  const shown =
    options.takesSidebarDrops && typeof ResizeObserver !== "undefined"
      ? new ResizeObserver(() => {
          if (anchor.getClientRects().length === 0) close();
        })
      : undefined;
  shown?.observe(anchor);

  // Focus leaving closes it as an outside click does, so a keyboard move
  // into another editor group can't leave it open behind. A menu it opened,
  // or a modal dialog over it, is part of its use and leaves it open.
  const onFocusIn = (event: FocusEvent): void => {
    const target = event.target;
    if (!(target instanceof Node) || holds(target)) return;
    if (target instanceof Element && target.closest('[role="menu"], [aria-modal="true"]')) return;
    close();
  };
  document.addEventListener("focusin", onFocusIn);
  const unwire = wireFlyoutDismiss(element, anchor, holds, () => close());
  let closed = false;
  function close(): void {
    if (closed) return;
    closed = true;
    // What it opened closes first, while it still holds focus to hand back.
    while (stack.includes(self) && stack.at(-1) !== self) stack.at(-1)?.close();
    if (stack.includes(self)) stack.splice(stack.indexOf(self), 1);
    shown?.disconnect();
    document.removeEventListener("focusin", onFocusIn);
    unwire();
    onClose?.();
  }
  stack.push(self);
  return { element, close, reposition: place };
}

// The open popovers were opened from inside `host`, as a dialog's folder list
// is, not before it, behind.
const isOver = (host: Element): boolean => stack[0] !== undefined && host.contains(stack[0].anchor);

/** Closes the topmost popover opened from inside `host`, and says whether
 * there was one. */
export function closeFlyoutOver(host: Element): boolean {
  if (!isOver(host)) return false;
  stack.at(-1)?.close();
  return true;
}

/** Whether `node` is in `host` or in a popover opened from inside it. */
export function isInOrOver(host: Element, node: Node): boolean {
  return host.contains(node) || (isOver(host) && stack.some(({ element }) => element.contains(node)));
}

/** Escape closes the topmost popover wherever focus is: below a dialog and
 * a menu, which claim it first, and above a pane's own transient. A dialog
 * passes it on to a popover of its own. */
export function registerFlyoutEscape(commands: CommandRegistry, keybindings: KeybindingRegistry): void {
  commands.register({
    id: "flyout.close",
    label: "Close popover",
    when: () => stack.length > 0,
    run: () => stack.at(-1)?.close(),
  });
  keybindings.register({ key: "Escape", command: "flyout.close", weight: 60 });
}
