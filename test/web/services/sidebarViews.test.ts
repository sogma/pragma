import { describe, expect, it, vi } from "vitest";
import type { Setting } from "../../../web/services/settings.ts";
import { createSidebarViews, type SidebarView } from "../../../web/services/sidebarViews.ts";

function fakeSetting(initial: boolean): Setting<boolean> & { writes: boolean[] } {
  let value = initial;
  const writes: boolean[] = [];
  return {
    writes,
    get: () => value,
    set(next) {
      value = next;
      writes.push(next);
    },
    subscribe: () => () => {},
  };
}

// The service never touches the DOM, so a bare object stands in for the
// panel element it carries opaquely.
function view(id: string, onShow?: () => void): SidebarView {
  return { id, label: id, icon: "<svg></svg>", panel: {} as HTMLElement, onShow };
}

describe("createSidebarViews", () => {
  it("makes the first registered view active and keeps registration order", () => {
    const sidebar = createSidebarViews({ hidden: fakeSetting(false) });
    sidebar.register(view("space"));
    sidebar.register(view("git"));

    expect(sidebar.get().activeId).toBe("space");
    expect(sidebar.get().views.map((v) => v.id)).toEqual(["space", "git"]);
  });

  it("rejects a duplicate id", () => {
    const sidebar = createSidebarViews({ hidden: fakeSetting(false) });
    sidebar.register(view("space"));

    expect(() => sidebar.register(view("space"))).toThrow(/already registered/);
  });

  it("activate() shows the view, un-collapses the sidebar, and fires onShow every time", () => {
    const onShow = vi.fn();
    const sidebar = createSidebarViews({ hidden: fakeSetting(true) });
    sidebar.register(view("space"));
    sidebar.register(view("git", onShow));

    sidebar.activate("git");
    sidebar.activate("git");

    expect(sidebar.get()).toMatchObject({ activeId: "git", hidden: false });
    expect(onShow).toHaveBeenCalledTimes(2);
  });

  it("toggle() collapses the active, visible view and activates any other", () => {
    const sidebar = createSidebarViews({ hidden: fakeSetting(false) });
    sidebar.register(view("space"));
    sidebar.register(view("git"));

    sidebar.toggle("space");
    expect(sidebar.get()).toMatchObject({ activeId: "space", hidden: true });

    sidebar.toggle("space");
    expect(sidebar.get()).toMatchObject({ activeId: "space", hidden: false });

    sidebar.toggle("git");
    expect(sidebar.get()).toMatchObject({ activeId: "git", hidden: false });
  });

  it("persists hidden through the setting only when it changes", () => {
    const hidden = fakeSetting(false);
    const sidebar = createSidebarViews({ hidden });
    sidebar.register(view("space"));

    sidebar.setHidden(true);
    sidebar.setHidden(true);
    sidebar.activate("space");

    expect(hidden.writes).toEqual([true, false]);
  });

  it("starts collapsed when the setting says so", () => {
    const sidebar = createSidebarViews({ hidden: fakeSetting(true) });
    expect(sidebar.get().hidden).toBe(true);
  });

  it("notifies subscribers immediately and on every change", () => {
    const sidebar = createSidebarViews({ hidden: fakeSetting(false) });
    const seen: Array<string | undefined> = [];
    sidebar.subscribe((state) => seen.push(state.activeId));

    sidebar.register(view("space"));
    sidebar.register(view("git"));
    sidebar.activate("git");

    expect(seen).toEqual([undefined, "space", "space", "git"]);
  });

  it("disposing a registration removes it and falls back to the first remaining view", () => {
    const sidebar = createSidebarViews({ hidden: fakeSetting(false) });
    sidebar.register(view("space"));
    const git = sidebar.register(view("git"));
    sidebar.activate("git");

    git.dispose();

    expect(sidebar.get().views.map((v) => v.id)).toEqual(["space"]);
    expect(sidebar.get().activeId).toBe("space");
    expect(() => sidebar.activate("git")).toThrow(/no sidebar view/);
  });
});

// Where the sidebar was left comes back on the next load — but only through
// a real activation, never through registration, and only shown once the
// bootstrap says the panels may draw.
describe("remembering the active view", () => {
  function memory(initial: string) {
    let value = initial;
    return {
      get: () => value,
      set: (next: string) => {
        value = next;
      },
      subscribe: () => () => undefined,
      log: () => value,
    };
  }

  it("makes the remembered view the initial one when it registers, without showing it", () => {
    const active = memory("git");
    const sidebar = createSidebarViews({ hidden: fakeSetting(false), active });
    const onShow = vi.fn();
    sidebar.register(view("space"));
    expect(sidebar.get().activeId).toBe("space");
    sidebar.register(view("git", onShow));
    expect(sidebar.get().activeId).toBe("git");
    expect(onShow).not.toHaveBeenCalled();
    // Registration wrote nothing: the memory still says what it said.
    expect(active.log()).toBe("git");
  });

  it("restore() shows whatever is active, once", () => {
    const onShow = vi.fn();
    const sidebar = createSidebarViews({ hidden: fakeSetting(false), active: memory("git") });
    sidebar.register(view("space"));
    sidebar.register(view("git", onShow));
    sidebar.restore();
    expect(onShow).toHaveBeenCalledTimes(1);
  });

  it("falls back to the first view when the remembered one never registers", () => {
    const sidebar = createSidebarViews({ hidden: fakeSetting(false), active: memory("retired") });
    sidebar.register(view("space"));
    sidebar.register(view("git"));
    expect(sidebar.get().activeId).toBe("space");
    expect(() => sidebar.restore()).not.toThrow();
  });

  it("remembers an activation, and not a collapse", () => {
    const active = memory("");
    const sidebar = createSidebarViews({ hidden: fakeSetting(false), active });
    sidebar.register(view("space"));
    sidebar.register(view("git"));
    sidebar.activate("git");
    expect(active.log()).toBe("git");
    sidebar.toggle("git"); // collapses the sidebar; the view stays the one to come back to
    expect(active.log()).toBe("git");
  });
});

// A view of a document on screen: it is there only while the document is.
describe("a view that comes and goes with a document", () => {
  function documentView(id: string, initial: boolean, onShow?: () => void) {
    const listeners = new Set<() => void>();
    let present = initial;
    return {
      view: {
        ...view(id, onShow),
        present: {
          get: () => present,
          onChange(listener: () => void) {
            listeners.add(listener);
            return () => listeners.delete(listener);
          },
        },
      },
      become(next: boolean) {
        present = next;
        for (const listener of listeners) listener();
      },
      listeners,
    };
  }

  function text(initial = ""): Setting<string> {
    let value = initial;
    return {
      get: () => value,
      set: (next) => {
        value = next;
      },
      subscribe: () => () => {},
    };
  }

  function setup(remembered = { active: text(), document: text() }) {
    const sidebar = createSidebarViews({ hidden: fakeSetting(false), ...remembered });
    const shown = { git: vi.fn(), canvas: vi.fn() };
    sidebar.register(view("space"));
    sidebar.register(view("git", shown.git));
    const canvas = documentView("canvas", false, shown.canvas);
    const registration = sidebar.register(canvas.view);
    sidebar.restore();
    const ids = () => sidebar.get().views.map((each) => each.id);
    return { sidebar, canvas, registration, shown, ids, ...remembered };
  }

  it("is listed only while its document is on screen, and never takes the sidebar by itself", () => {
    const { sidebar, canvas, ids } = setup();
    expect(ids()).toEqual(["space", "git"]);
    canvas.become(true);
    expect(ids()).toEqual(["space", "git", "canvas"]);
    expect(sidebar.get().activeId).toBe("space");
  });

  it("gives way to the view it was picked over, and comes back with its document", () => {
    const { sidebar, canvas, shown } = setup();
    sidebar.activate("git");
    canvas.become(true);
    sidebar.activate("canvas");
    shown.git.mockClear();
    shown.canvas.mockClear();

    canvas.become(false);
    expect(sidebar.get().activeId).toBe("git");
    expect(shown.git).toHaveBeenCalledTimes(1);

    canvas.become(true);
    expect(sidebar.get().activeId).toBe("canvas");
    expect(shown.canvas).toHaveBeenCalledTimes(1);
  });

  it("stays away once another view is picked", () => {
    const { sidebar, canvas, document } = setup();
    canvas.become(true);
    sidebar.activate("canvas");
    expect(document.get()).toBe("canvas");
    sidebar.activate("space");
    expect(document.get()).toBe("");
    canvas.become(false);
    canvas.become(true);
    expect(sidebar.get().activeId).toBe("space");
  });

  it("is remembered beside the view under it, so both come back at the next launch", () => {
    const first = setup();
    first.sidebar.activate("git");
    first.canvas.become(true);
    first.sidebar.activate("canvas");
    expect([first.active.get(), first.document.get()]).toEqual(["git", "canvas"]);

    const next = setup({ active: first.active, document: first.document });
    expect(next.sidebar.get().activeId).toBe("git");
    next.canvas.become(true);
    expect(next.sidebar.get().activeId).toBe("canvas");
  });

  it("leaves a collapsed sidebar collapsed as it comes and goes", () => {
    const { sidebar, canvas } = setup();
    canvas.become(true);
    sidebar.activate("canvas");
    sidebar.setHidden(true);
    canvas.become(false);
    canvas.become(true);
    expect(sidebar.get()).toMatchObject({ activeId: "canvas", hidden: true });
  });

  it("tells its subscribers nothing while no view came or went, and stops listening once disposed", () => {
    const { sidebar, canvas, registration } = setup();
    const heard = vi.fn();
    sidebar.subscribe(heard);
    heard.mockClear();
    canvas.become(false);
    expect(heard).not.toHaveBeenCalled();
    registration.dispose();
    expect(canvas.listeners.size).toBe(0);
  });
});
