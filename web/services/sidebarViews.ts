// The sidebar view registry (docs/architecture.md's Workspace and UI ownership section). A
// module builds its panel and rail button and registers here; the shell
// renders rail and sidebar from this registry alone, so neither it nor
// main.ts knows which views exist. This module owns the active view and
// collapsed state and never touches the DOM: the shell mounts `panel`.
import type { Disposable } from "../lib/disposable.ts";
import { Emitter } from "../lib/emitter.ts";
import type { Setting } from "./settings.ts";

/** What a view's rail button shows besides its glyph. */
export interface RailStatus {
  // At the glyph's corner: a count, or a mark that something needs attention.
  badge?: { text: string; tone: "count" | "warning" };
  // A line under the label in the button's title, and in its accessible name.
  detail?: string;
}

export interface SidebarView {
  id: string;
  // Rail button title and accessible name.
  label: string;
  // Static inline SVG owned by the view, never user content. Glyphs inherit
  // currentColor except for designated marks (architecture.md, Visual system).
  icon: string;
  panel: HTMLElement;
  // Runs every time the view is activated, including re-activation of the
  // already-active view — the same "refresh on show" the panels did when
  // main.ts switched them by hand.
  onShow?: () => void;
  // A right-click on the rail button, at the pointer: the view opens its own
  // menu there. A view without one leaves the right-click to the page.
  onContextMenu?: (at: { x: number; y: number }) => void;
  // A drop on the rail button. `takes` answers from the drag's types alone,
  // as dragover must, and lights the button. `run` is handed the drop and
  // the button, and resolves true once it took something, which the button
  // shows with a pulse: the sidebar stays on the view it was on.
  //
  // With `rest`, a drag that rests on the button opens the view, to be let go
  // in it. `landed` answers for a drop some target took: whether that was the
  // view's to take. The view before comes back after a drag that ends any
  // other way.
  drop?: {
    takes(event: DragEvent): boolean;
    run(event: DragEvent, button: HTMLElement): Promise<boolean>;
    rest?: { open(): void; landed(event: DragEvent): boolean };
  };
  // Kept current by the view; the shell draws it on the rail button.
  status?: { subscribe(listener: (status: RailStatus) => void): () => void };
  // For an app, a view for one kind of document: below the rail's line, and
  // on the rail only while this says so. Absent for a view of the space.
  app?: SidebarApp;
}

export interface SidebarApp {
  // Whether a document of its kind is on screen, which keeps the app on the
  // rail whatever `always` is. `onChange` hears that the answer may have
  // changed.
  onScreen: { get(): boolean; onChange(listener: () => void): () => void };
  // On the rail with no such document on screen too: its switch in Settings,
  // which `description` explains.
  always: Setting<boolean>;
  description: string;
  // The rail moves to it only on the user's own pick, which stands until they
  // pick another: its documents come and go without moving the rail.
  pickedOnly?: true;
}

export type RegisteredApp = SidebarView & { app: SidebarApp };

export interface SidebarState {
  // The views on the rail, in its order.
  views: readonly SidebarView[];
  activeId: string | undefined;
  hidden: boolean;
}

export interface SidebarViewsService {
  // Registration order is rail order. The first registered view is the
  // initial active one, unless the remembered view registers — then that
  // one is, silently: nothing is shown until restore(). Registering an id
  // twice throws — two contributions fighting over one rail slot is a bug,
  // not a merge.
  //
  // The rail moves to an app as a document of its kind comes on screen, and
  // back to the view before it as the last one leaves, unless the app is
  // `pickedOnly`. A view picked by hand in between stands, and a collapsed
  // sidebar stays collapsed throughout.
  register(view: SidebarView): Disposable;
  // Every registered app, on the rail or not, in rail order.
  apps(): readonly RegisteredApp[];
  // Shows whatever view is active once the bootstrap has loaded what the
  // panels draw from (collapsed folders, most of all). The one activation
  // that registration deliberately does not perform, because a panel shown
  // before that state arrives paints it wrong and stays wrong.
  restore(): void;
  get(): SidebarState;
  subscribe(listener: (state: SidebarState) => void): () => void;
  // Shows `id` (un-collapsing the sidebar if needed) and fires its onShow.
  // `keepHidden` moves the rail to it and leaves a collapsed sidebar
  // collapsed, for a move the user didn't ask the sidebar for.
  activate(id: string, options?: { keepHidden?: boolean }): void;
  // Rail-click semantics: clicking the active
  // view's icon while the sidebar is showing collapses it; any other click
  // activates that view.
  toggle(id: string): void;
  setHidden(hidden: boolean): void;
  // The header toggle's: hides a showing sidebar, shows a hidden one.
  toggleHidden(): void;
}

export function createSidebarViews(options: {
  hidden: Setting<boolean>;
  active?: Setting<string>;
  // The app picked with no document of its kind on screen, or at any time for
  // one that is `pickedOnly`; "" once a view of the space is.
  app?: Setting<string>;
}): SidebarViewsService {
  const registered: SidebarView[] = [];
  const state = new Emitter<SidebarState>({ views: [], activeId: undefined, hidden: options.hidden.get() });
  // Read once, up front. Registration must never write the setting: the
  // first view registers before the remembered one has a chance to, and a
  // write then would overwrite the memory with the default it is meant to
  // override. Only a real activation remembers.
  let picked = options.active?.get() || undefined;
  let pickedApp = options.app?.get() || undefined;
  let restored = false;
  // The app the rail is on for its document's sake, over whatever was picked.
  // Never saved: it would come back at a launch with no such document.
  let followed: string | undefined;
  // The apps last heard to have a document on screen: going from one canvas
  // to another is neither one coming nor the last one leaving.
  const onScreen = new Set<string>();

  const onRail = ({ app }: SidebarView) => !app || app.always.get() || app.onScreen.get();

  function pickApp(id: string | undefined): void {
    pickedApp = id;
    options.app?.set(id ?? "");
  }

  function publish(hidden = state.get().hidden): void {
    const views = registered.filter(onRail);
    const active =
      views.find((view) => view.id === followed) ??
      views.find((view) => view.id === pickedApp) ??
      views.find((view) => view.id === picked) ??
      views.find((view) => !view.app);
    if (hidden !== state.get().hidden) options.hidden.set(hidden);
    state.set({ views, activeId: active?.id, hidden });
  }

  // Draws nothing unless a view or a document came or went: a tab switch
  // asks each time.
  function followApps(): void {
    let moved = false;
    const { views, activeId } = state.get();
    for (const view of registered) {
      const { id, app } = view;
      if (!app || app.onScreen.get() === onScreen.has(id)) continue;
      moved = true;
      if (onScreen.delete(id)) {
        if (followed === id) followed = undefined;
        continue;
      }
      onScreen.add(id);
      if (!app.pickedOnly) followed = id;
      // Off the rail, its switch off, it comes back with its document, and an
      // old pick would move the rail to it.
      else if (restored && pickedApp === id && !views.includes(view)) pickApp(undefined);
    }
    if (!moved && registered.every((view) => views.includes(view) === onRail(view))) return;
    publish();
    const now = state.get().activeId;
    if (restored && now !== undefined && now !== activeId) find(now).onShow?.();
  }

  function find(id: string): SidebarView {
    const view = registered.find((candidate) => candidate.id === id);
    if (!view) throw new Error(`no sidebar view registered with id "${id}"`);
    return view;
  }

  return {
    register(view) {
      if (registered.some((existing) => existing.id === view.id)) {
        throw new Error(`sidebar view "${view.id}" is already registered`);
      }
      registered.push(view);
      publish();
      const { app } = view;
      const unfollow = app && [app.onScreen.onChange(followApps), app.always.subscribe(followApps)];
      return {
        dispose: () => {
          const index = registered.indexOf(view);
          if (index === -1) return;
          for (const stop of unfollow ?? []) stop();
          registered.splice(index, 1);
          onScreen.delete(view.id);
          publish();
        },
      };
    },
    apps: () => registered.filter((view): view is RegisteredApp => view.app !== undefined),
    get: () => state.get(),
    subscribe: (listener) => state.subscribe(listener),
    restore() {
      followApps();
      restored = true;
      const { activeId } = state.get();
      if (activeId !== undefined) find(activeId).onShow?.();
    },
    activate(id, { keepHidden = false } = {}) {
      const view = find(id);
      // Picked for the document on screen, an app leaves with it.
      followed = view.app?.onScreen.get() && !view.app.pickedOnly ? id : undefined;
      if (!followed) pickApp(view.app && id);
      if (!view.app) {
        picked = id;
        options.active?.set(id);
      }
      publish(keepHidden && state.get().hidden);
      view.onShow?.();
    },
    toggle(id) {
      const { activeId, hidden } = state.get();
      if (activeId === id && !hidden) publish(true);
      else this.activate(id);
    },
    setHidden(hidden) {
      publish(hidden);
    },
    toggleHidden() {
      publish(!state.get().hidden);
    },
  };
}
