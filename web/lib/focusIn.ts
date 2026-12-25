// A still that opens from a small copy of its picture, softened, and comes
// into focus as the large one arrives. The blur lasts as long as the wait
// does, never a set time: it says more is coming, where the small copy alone,
// drawn large, would pass for a poor picture.
import { canAnimate } from "./pictureZoom.ts";

export interface FocusIn {
  /** Goes in the picture's frame, over the picture. */
  readonly element: HTMLElement;
  dispose(): void;
}

const FOCUS: KeyframeAnimationOptions = { duration: 200, easing: "ease-out" };

// Soften what's behind the element: blurring the picture itself would
// fade its edges into the mat.
export function softenPicture(): HTMLElement {
  const element = document.createElement("div");
  element.className = "picture-soft";
  element.setAttribute("aria-hidden", "true");
  return element;
}

export function sharpenPicture(element: HTMLElement): void {
  if (!canAnimate(element)) {
    element.remove();
    return;
  }
  const soft = getComputedStyle(element).backdropFilter;
  const run = element.animate([{ backdropFilter: soft }, { backdropFilter: "blur(0px)" }], FOCUS);
  const remove = () => element.remove();
  void run.finished.then(remove, remove);
}

/** Shows `standIn` in `img` until `picture` has decoded. `failed` runs when
 * it can't be: the small copy then stays, unsoftened. */
export function focusIn(
  img: HTMLImageElement,
  { standIn, picture }: { standIn: string; picture: string },
  on: { ready(): void; failed(): void },
): FocusIn {
  const element = softenPicture();
  let live = true;

  function sharpen(): void {
    if (live) sharpenPicture(element);
  }

  img.src = standIn;
  const large = new Image();
  large.src = picture;
  large.decode().then(
    () => {
      if (!live) return;
      img.addEventListener("load", sharpen, { once: true });
      img.src = picture;
      on.ready();
    },
    () => {
      if (!live) return;
      element.remove();
      on.failed();
    },
  );

  return {
    element,
    dispose() {
      live = false;
      large.removeAttribute("src");
    },
  };
}
