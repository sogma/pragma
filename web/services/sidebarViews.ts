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
  drop?: {
    takes(event: DragEvent): boolean;
    run(event: DragEvent, button: HTMLElement): Promise<boolean>;
  };
  // Kept current by the view; the shell draws it on the rail button.
  status?: { subscribe(listener: (status: RailStatus) => void): () => void };
  // For a view of a document on screen: whether one is. The view has a rail
  // button only while it is, and `onChange` hears that the answer may have
  // changed. Absent for a view that is always there.
  present?: { get(): boolean; onChange(listener: () => void): () => void };
}

export interface SidebarState {
  // The views present, in rail order.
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
  // A view with `present` is never active until picked. Its document leaving
  // the screen brings back the view it was picked over, and its document
  // returning brings it back, until another view is picked.
  register(view: SidebarView): Disposable;
  // Shows whatever view is active once the bootstrap has loaded what the
  // panels draw from (collapsed folders, most of all). The one activation
  // that registration deliberately does not perform, because a panel shown
  // before that state arrives paints it wrong and stays wrong.
  restore(): void;
  get(): SidebarState;
  subscribe(listener: (state: SidebarState) => void): () => void;
  // Shows `id` (un-collapsing the sidebar if needed) and fires its onShow.
  activate(id: string): void;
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
  // The view with `present` last picked, "" once another view is.
  document?: Setting<string>;
}): SidebarViewsService {
  const registered: SidebarView[] = [];
  const state = new Emitter<SidebarState>({ views: [], activeId: undefined, hidden: options.hidden.get() });
  // Read once, up front. Registration must never write the setting: the
  // first view registers before the remembered one has a chance to, and a
  // write then would overwrite the memory with the default it is meant to
  // override. Only a real activation remembers.
  let picked = options.active?.get() || undefined;
  let pickedDocument = options.document?.get() || undefined;
  let restored = false;

  function publish(hidden = state.get().hidden): void {
    const views = registered.filter((view) => view.present?.get() ?? true);
    const active =
      views.find((view) => view.id === pickedDocument) ??
      views.find((view) => view.id === picked) ??
      views.find((view) => !view.present);
    if (hidden !== state.get().hidden) options.hidden.set(hidden);
    state.set({ views, activeId: active?.id, hidden });
  }

  // Draws nothing unless a view came or went: a tab switch asks each time.
  function followDocuments(): void {
    const { views, activeId } = state.get();
    if (registered.every((view) => views.includes(view) === (view.present?.get() ?? true))) return;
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
      const unfollow = view.present?.onChange(followDocuments);
      return {
        dispose: () => {
          const index = registered.indexOf(view);
          if (index === -1) return;
          unfollow?.();
          registered.splice(index, 1);
          publish();
        },
      };
    },
    get: () => state.get(),
    subscribe: (listener) => state.subscribe(listener),
    restore() {
      followDocuments();
      restored = true;
      const { activeId } = state.get();
      if (activeId !== undefined) find(activeId).onShow?.();
    },
    activate(id) {
      const view = find(id);
      if (view.present) pickedDocument = id;
      else {
        picked = id;
        pickedDocument = undefined;
        options.active?.set(id);
      }
      options.document?.set(pickedDocument ?? "");
      publish(false);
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
