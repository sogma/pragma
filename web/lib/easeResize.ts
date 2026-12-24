// A box sized by its content that eases to its new height when the content
// changes (a dialog), rather than jumping there. What lies under the change
// slides with the box's edge, and what was added fades in as they uncover it.
//
// The new layout is in place from the first frame, held at its final size:
// only transforms, clips and the box's own height move. Laid out again at each
// height on the way, the content would show a scrollbar whenever the box was
// still too short for it.
import { type Disposable, DisposableStore, listen } from "./disposable.ts";
import { tokenTiming } from "./motion.ts";
import { canAnimate } from "./pictureZoom.ts";

interface Part {
  parent: Element | null;
  /** From the content's top edge, as it is scrolled. */
  top: number;
  height: number;
}

interface Layout {
  width: number;
  height: number;
  /** The size of the room the box is in. */
  room: string;
  /** Every part drawn, each after the one that holds it. */
  parts: Map<Element, Part>;
}

/** How far a part starts from where it ends: moved, its foot covered, faded. */
interface Offset {
  shift: number;
  covered: number;
  faded: number;
}

const SETTLED: Offset = { shift: 0, covered: 0, faded: 0 };
// Less than this is rounding, not a move.
const LEAST = 0.5;
// How far past its sides a clipped part still draws, for a focus ring.
const RING = 8;

/** Eases `box`, whose height is its content's, inside `room`, whose own
 * resizing it follows at once. The box wears `.is-resizing` on the way, and
 * `.is-scrolling` with it where the content scrolls once there. */
export function easeResize(box: HTMLElement, content: HTMLElement, room: HTMLElement): Disposable {
  const store = new DisposableStore();
  if (typeof ResizeObserver !== "function") return store;
  let layout: Layout | undefined;
  let move: { box: Animation; all: Animation[]; from: number; offsets: Map<Element, Offset> } | undefined;

  function read(): Layout {
    const { width, height } = box.getBoundingClientRect();
    const origin = content.getBoundingClientRect().top;
    const parts = new Map<Element, Part>();
    // A list that scrolls on its own moves as one: where its rows are says
    // nothing about the box.
    const add = (parent: Element) => {
      if (parent !== content && parent.scrollHeight > parent.clientHeight + 1 && parent.clientHeight > 0) return;
      for (const part of parent.children) {
        const at = part.getBoundingClientRect();
        if (!at.height) continue;
        parts.set(part, { parent, top: at.top - origin, height: at.height });
        add(part);
      }
    };
    add(content);
    return { width, height, room: `${room.clientWidth} ${room.clientHeight}`, parts };
  }

  function stop(): void {
    if (!move) return;
    for (const animation of move.all) animation.cancel();
    move = undefined;
    box.classList.remove("is-resizing", "is-scrolling");
    box.style.removeProperty("--resizing-content");
  }

  function resized(): void {
    const was = layout;
    // How much of a move under way is left, so the next starts from there.
    const left = move ? 1 - (move.box.effect?.getComputedTiming().progress ?? 1) : 0;
    const offsets = move?.offsets;
    const from = was && move ? was.height + (move.from - was.height) * left : was?.height;
    stop();
    layout = read();
    if (was && from !== undefined && eases(was, layout, from)) {
      play(was, layout, from, (part) => {
        const { shift, covered, faded } = offsets?.get(part) ?? SETTLED;
        return { shift: shift * left, covered: covered * left, faded: faded * left };
      });
    }
  }

  function eases(was: Layout, now: Layout, from: number): boolean {
    if (!from || !now.height || Math.abs(from - now.height) < LEAST) return false;
    if (was.width !== now.width || was.room !== now.room) return false;
    // A text box follows the pointer that drags its corner, or the typing.
    for (const [part, { height }] of now.parts)
      if (part instanceof HTMLTextAreaElement && height !== (was.parts.get(part)?.height ?? height)) return false;
    return canAnimate(box);
  }

  function play(was: Layout, now: Layout, from: number, current: (part: Element) => Offset): void {
    // Where parts were taken out, the rest is a redraw of what was there, so
    // its new parts show at once instead of fading in like an added one.
    const redrawn = new Set<Element | null>();
    for (const [part, { parent }] of was.parts) if (!part.isConnected) redrawn.add(parent);

    // Read before any part is moved: one drawn past the content's end counts as
    // more to scroll.
    box.classList.toggle("is-scrolling", content.scrollHeight > content.clientHeight + 1);
    box.style.setProperty("--resizing-content", `${content.getBoundingClientRect().height}px`);
    box.classList.add("is-resizing");

    const timing = tokenTiming("--panel-slide");
    const offsets = new Map<Element, Offset>();
    const all: Animation[] = [];
    for (const [part, { parent, top, height }] of now.parts) {
      const before = was.parts.get(part);
      const carried = (parent && offsets.get(parent)?.shift) ?? 0;
      const added = !before && !redrawn.has(parent) && (parent === content || (parent && was.parts.has(parent)));
      const { shift, covered, faded } = current(part);
      const offset = before
        ? { shift: before.top + shift - top, covered: Math.max(0, height - before.height + covered), faded }
        : { shift: carried, covered: added ? height : 0, faded: added ? 1 : 0 };
      offsets.set(part, offset);

      // Each ends at the part's own style, which the last frame leaves out. A
      // clip has none to end at.
      const start: Keyframe = {};
      const end: Keyframe[] = [];
      if (Math.abs(offset.shift - carried) >= LEAST) start.translate = `0 ${offset.shift - carried}px`;
      if (offset.covered >= LEAST) {
        start.clipPath = `inset(${-RING}px ${-RING}px ${offset.covered}px)`;
        end.push({ offset: 1, clipPath: `inset(${-RING}px ${-RING}px 0px)` });
      }
      if (offset.faded) start.opacity = 1 - offset.faded;
      if (Object.keys(start).length) all.push(part.animate([{ offset: 0, ...start }, ...end], timing));
    }

    const edge = box.animate([{ height: `${from}px` }, { height: `${now.height}px` }], timing);
    all.push(edge);
    move = { box: edge, all, from, offsets };
    edge.onfinish = stop;
  }

  // The parts are watched, not the box, whose height moves on its own while
  // it eases. Each reports as it is first watched, which reads the layout the
  // box opened with.
  const sizes = new ResizeObserver(resized);
  const watch = () => {
    for (const part of content.children) sizes.observe(part);
  };
  const added = new MutationObserver(watch);
  added.observe(content, { childList: true });
  watch();
  // Content that shrank is scrolled back by the browser, which can say so
  // before its parts report: what was drawn before is still needed then.
  store.add(
    listen(content, "scroll", () => {
      if (!move && layout?.height === box.getBoundingClientRect().height) layout = read();
    }),
  );
  store.add(() => {
    sizes.disconnect();
    added.disconnect();
    stop();
  });
  return store;
}
