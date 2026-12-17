// The controls an editor group floats over its pane fade once the pointer
// has been away from the group a moment, so a pane whose content is a
// picture shows it whole, and come back as the pointer returns. A pane asks
// for it (PaneChrome.fadeAway); a control joins by wearing .fades-when-away.
import { type Disposable, DisposableStore, listen } from "./disposable.ts";

export const AWAY_DELAY = 1500;
const AWAY = "pointer-away";
const FADES = ".fades-when-away";

export interface AwayFade extends Disposable {
  /** On for a pane that declares it; off shows the controls. */
  enable(on: boolean): void;
}

export function createAwayFade(group: HTMLElement): AwayFade {
  let enabled = false;
  let timer = 0;
  const store = new DisposableStore();

  function show(): void {
    window.clearTimeout(timer);
    timer = 0;
    group.classList.remove(AWAY);
  }

  // A control in use holds them all: an open menu or slider, a dragged
  // scrollbar, or a field being typed into. The focus a click leaves on a
  // button doesn't, or a click on Fit view would keep them up until the
  // next click elsewhere.
  function inUse(): boolean {
    return [...group.querySelectorAll(FADES)].some(
      (control) => control.querySelector('[aria-expanded="true"], :focus-visible, .is-dragging') !== null,
    );
  }

  function arm(): void {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      if (inUse()) arm();
      else group.classList.add(AWAY);
    }, AWAY_DELAY);
  }

  store.add(listen(group, "pointerenter", show));
  store.add(
    listen(group, "pointerleave", (event) => {
      // A lifted finger leaves too, and with no hover to bring the controls
      // back, a touch never fades them.
      if (enabled && (event as PointerEvent).pointerType !== "touch") arm();
    }),
  );
  store.add(() => show());

  return {
    enable(on) {
      enabled = on;
      show();
      // A pane opened from outside the group, as a click in the tree opens
      // one, shows its controls a moment and then fades them.
      if (on && !group.matches(":hover")) arm();
    },
    dispose: () => store.dispose(),
  };
}
