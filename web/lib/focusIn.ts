// A still that opens from a small copy of its picture, softened, and comes
// into focus as the large one arrives. The blur lasts as long as the wait
// does, never a set time: it says more is coming, where the small copy alone,
// drawn large, would pass for a poor picture.
import { el } from "./dom.ts";
import { canAnimate } from "./pictureZoom.ts";

export interface FocusIn {
  /** Goes in the picture's frame, over the picture. */
  readonly element: HTMLElement;
  dispose(): void;
}

const FOCUS: KeyframeAnimationOptions = { duration: 200, easing: "ease-out" };

const STAGES = {
  thumbnail: [0.25, "Thumbnail ready"],
  loaded: [0.5, "Full image received"],
  decoded: [0.75, "Full image decoded"],
  ready: [1, "Preview ready"],
} as const;

// Soften what's behind the element: blurring the picture itself would
// fade its edges into the mat.
export function softenPicture() {
  const element = el("div", "picture-soft");
  const line = el("div", "picture-progress");
  line.setAttribute("role", "progressbar");
  line.setAttribute("aria-label", "Loading preview");
  element.append(line);
  let shown = 0;

  // A cached original can beat its thumbnail.
  function advance(amount: number, label: string): void {
    if (amount < shown) return;
    shown = amount;
    line.style.setProperty("--amount", String(amount));
    line.setAttribute("aria-valuenow", String(Math.floor(amount * 100)));
    line.setAttribute("aria-valuetext", label);
  }

  function stage(step: keyof typeof STAGES): void {
    const [amount, label] = STAGES[step];
    advance(amount, label);
  }

  // Share the remaining space among newly found assets and the handoff
  // to the live canvas. Another batch can turn up after this one.
  function assets(done: number, total: number) {
    const step = (1 - shown) / (total - done + 1);
    const label = () => `${done} of ${total} assets processed`;
    if (done) line.setAttribute("aria-valuetext", label());
    return () => {
      done++;
      advance(shown + step, label());
    };
  }

  return { element, stage, assets };
}

export type SoftPicture = ReturnType<typeof softenPicture>;

export function sharpenPicture({ element, stage }: SoftPicture): void {
  stage("ready");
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
  { standIn, picture }: { standIn: string; picture: string | (() => Promise<string>) },
  on: { ready(): void; failed(error: unknown): void },
): FocusIn {
  const soft = softenPicture();
  let live = true;

  function sharpen(): void {
    if (live) sharpenPicture(soft);
  }

  function thumbnail(): void {
    if (live) soft.stage("thumbnail");
  }
  img.addEventListener("load", thumbnail, { once: true });
  img.src = standIn;
  const large = new Image();
  async function load(): Promise<void> {
    const url = typeof picture === "string" ? picture : await picture();
    if (!live) return;
    if (typeof picture === "string") large.onload = () => soft.stage("loaded");
    else soft.stage("loaded");
    large.src = url;
    await large.decode();
    if (!live) return;
    soft.stage("decoded");
    img.removeEventListener("load", thumbnail);
    img.addEventListener("load", sharpen, { once: true });
    img.src = url;
    on.ready();
  }
  void load().catch((error) => {
    if (!live) return;
    soft.element.remove();
    on.failed(error);
  });

  return {
    element: soft.element,
    dispose() {
      live = false;
      large.onload = null;
      large.removeAttribute("src");
    },
  };
}
