import { describe, expect, it, vi } from "vitest";
import type { Setting } from "../../../web/services/settings.ts";
import { createSidebarViews, type SidebarView } from "../../../web/services/sidebarViews.ts";

function fakeSetting(initial: boolean): Setting<boolean> & { writes: boolean[] } {
  let value = initial;
  const writes: boolean[] = [];
  const listeners = new Set<(value: boolean) => void>();
  return {
    writes,
    get: () => value,
    set(next) {
      value = next;
      writes.push(next);
      for (const listener of listeners) listener(next);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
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

  it("activate() with keepHidden moves the rail and leaves the sidebar as it was", () => {
    const sidebar = createSidebarViews({ hidden: fakeSetting(true) });
    sidebar.register(view("space"));
    sidebar.register(view("git"));
    sidebar.activate("git", { keepHidden: true });
    expect(sidebar.get()).toMatchObject({ activeId: "git", hidden: true });
    sidebar.setHidden(false);
    sidebar.activate("space", { keepHidden: true });
    expect(sidebar.get()).toMatchObject({ activeId: "space", hidden: false });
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

// A view for one kind of document: with its switch off, it is on the rail only
// while such a document is on screen.
describe("an app", () => {
  function appView(id: string, always: Setting<boolean>, onShow?: () => void) {
    const listeners = new Set<() => void>();
    let present = false;
    return {
      view: {
        ...view(id, onShow),
        app: {
          onScreen: {
            get: () => present,
            onChange(listener: () => void) {
              listeners.add(listener);
              return () => listeners.delete(listener);
            },
          },
          always,
          description: "",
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

  function setup(remembered = { active: text(), app: text() }, always = fakeSetting(false)) {
    const sidebar = createSidebarViews({ hidden: fakeSetting(false), ...remembered });
    const shown = { git: vi.fn(), canvas: vi.fn() };
    sidebar.register(view("space"));
    sidebar.register(view("git", shown.git));
    const canvas = appView("canvas", always, shown.canvas);
    const registration = sidebar.register(canvas.view);
    sidebar.restore();
    const ids = () => sidebar.get().views.map((each) => each.id);
    return { sidebar, canvas, registration, shown, ids, always, ...remembered };
  }

  it.each([true, false])(
    "takes the rail as its document comes, and gives it back as it leaves, its switch at %s",
    (on) => {
      const { sidebar, canvas, shown, ids } = setup(undefined, fakeSetting(on));
      sidebar.activate("git");
      expect(ids().includes("canvas")).toBe(on);
      shown.git.mockClear();

      canvas.become(true);
      expect(ids()).toEqual(["space", "git", "canvas"]);
      expect(sidebar.get().activeId).toBe("canvas");
      expect(shown.canvas).toHaveBeenCalledTimes(1);

      canvas.become(false);
      expect(sidebar.get().activeId).toBe("git");
      expect(shown.git).toHaveBeenCalledTimes(1);

      canvas.become(true);
      expect(sidebar.get().activeId).toBe("canvas");
    },
  );

  it("leaves a view picked over its document alone until another document comes", () => {
    const { sidebar, canvas } = setup();
    canvas.become(true);
    sidebar.activate("git");
    // A tab switch between two of its documents.
    canvas.become(true);
    expect(sidebar.get().activeId).toBe("git");
    canvas.become(false);
    expect(sidebar.get().activeId).toBe("git");
    canvas.become(true);
    expect(sidebar.get().activeId).toBe("canvas");
  });

  it("picked again over its document, still gives the rail back to the view before it", () => {
    const { sidebar, canvas } = setup(undefined, fakeSetting(true));
    canvas.become(true);
    sidebar.activate("git");
    sidebar.activate("canvas");
    canvas.become(false);
    expect(sidebar.get().activeId).toBe("git");
  });

  it("takes the rail at a launch only with its document on screen", () => {
    const first = setup(undefined, fakeSetting(true));
    first.sidebar.activate("git");
    first.canvas.become(true);
    expect([first.active.get(), first.app.get()]).toEqual(["git", ""]);

    const next = setup({ active: first.active, app: first.app }, first.always);
    expect(next.sidebar.get().activeId).toBe("git");
    next.canvas.become(true);
    expect(next.sidebar.get().activeId).toBe("canvas");
  });

  it("leaves a collapsed sidebar collapsed as it comes and goes", () => {
    const { sidebar, canvas } = setup();
    sidebar.setHidden(true);
    canvas.become(true);
    expect(sidebar.get()).toMatchObject({ activeId: "canvas", hidden: true });
    canvas.become(false);
    expect(sidebar.get()).toMatchObject({ activeId: "space", hidden: true });
  });

  it("tells its subscribers nothing while no view came or went, and stops listening once disposed", () => {
    const { sidebar, canvas, registration, always } = setup();
    const heard = vi.fn();
    sidebar.subscribe(heard);
    heard.mockClear();
    canvas.become(false);
    expect(heard).not.toHaveBeenCalled();
    registration.dispose();
    expect(canvas.listeners.size).toBe(0);
    heard.mockClear();
    always.set(true);
    expect(heard).not.toHaveBeenCalled();
  });

  it("stays on the rail with its switch on, and keeps the sidebar as its document leaves if it was picked before", () => {
    const { sidebar, canvas, ids } = setup(undefined, fakeSetting(true));
    expect(ids()).toEqual(["space", "git", "canvas"]);
    expect(sidebar.get().activeId).toBe("space");
    sidebar.activate("canvas");
    canvas.become(true);
    canvas.become(false);
    expect(sidebar.get().activeId).toBe("canvas");
  });

  it("is the view the next launch opens on, with no document on screen", () => {
    const first = setup(undefined, fakeSetting(true));
    first.sidebar.activate("canvas");
    const next = setup({ active: first.active, app: first.app }, first.always);
    expect(next.sidebar.get().activeId).toBe("canvas");
    expect(next.shown.canvas).toHaveBeenCalledTimes(1);
  });

  it("leaves at once as its switch goes off, unless its document is on screen, and is listed for Settings either way", () => {
    const { sidebar, canvas, always, ids, shown } = setup(undefined, fakeSetting(true));
    sidebar.activate("git");
    sidebar.activate("canvas");
    shown.git.mockClear();
    canvas.become(true);
    always.set(false);
    expect(sidebar.get().activeId).toBe("canvas");
    canvas.become(false);
    expect([ids(), sidebar.get().activeId]).toEqual([["space", "git"], "git"]);
    expect(shown.git).toHaveBeenCalledTimes(1);
    expect(sidebar.apps().map((each) => each.id)).toEqual(["canvas"]);
    always.set(true);
    expect(sidebar.get().activeId).toBe("canvas");
  });

  describe("that is only ever picked", () => {
    // Beside Canvas, whose documents do move the rail.
    function setupFlows(remembered = { active: text(), app: text() }, always = fakeSetting(true), present = false) {
      const sidebar = createSidebarViews({ hidden: fakeSetting(false), ...remembered });
      const shown = vi.fn();
      sidebar.register(view("space"));
      sidebar.register(view("git"));
      const canvas = appView("canvas", fakeSetting(true));
      sidebar.register(canvas.view);
      const flows = appView("flows", always, shown);
      sidebar.register({ ...flows.view, app: { ...flows.view.app, pickedOnly: true } });
      if (present) flows.become(true);
      sidebar.restore();
      const at = () => sidebar.get().activeId;
      const ids = () => sidebar.get().views.map((each) => each.id);
      return { sidebar, canvas, flows, shown, always, at, ids, ...remembered };
    }

    it.each([true, false])("leaves the rail where it is as its documents come and go, its switch at %s", (on) => {
      const { sidebar, flows, shown, at, ids } = setupFlows(undefined, fakeSetting(on));
      sidebar.activate("git");
      flows.become(true);
      expect([at(), ids().includes("flows")]).toEqual(["git", true]);
      flows.become(false);
      expect([at(), ids().includes("flows")]).toEqual(["git", on]);
      expect(shown).not.toHaveBeenCalled();
    });

    it("stands once picked, after its last document leaves and at the next launch", () => {
      const first = setupFlows();
      first.sidebar.activate("git");
      first.flows.become(true);
      first.sidebar.activate("flows");
      first.flows.become(false);
      expect([first.at(), first.active.get(), first.app.get()]).toEqual(["flows", "git", "flows"]);

      const next = setupFlows({ active: first.active, app: first.app }, first.always);
      expect(next.at()).toBe("flows");
      expect(next.shown).toHaveBeenCalledTimes(1);
      next.sidebar.activate("space");
      expect([next.at(), next.app.get()]).toEqual(["space", ""]);
      next.flows.become(true);
      expect(next.at()).toBe("space");
    });

    it("gives way to an app that follows its documents, and has the rail back as the last of those leaves", () => {
      const { sidebar, canvas, at } = setupFlows();
      sidebar.activate("flows");
      canvas.become(true);
      expect(at()).toBe("canvas");
      canvas.become(false);
      expect(at()).toBe("flows");
      // Picked over a canvas on screen, it keeps the rail as that leaves.
      canvas.become(true);
      sidebar.activate("flows");
      canvas.become(false);
      expect(at()).toBe("flows");
    });

    it("leaves with its last document while its switch is off, and doesn't take the rail with the next", () => {
      const { sidebar, flows, always, at, app } = setupFlows(undefined, fakeSetting(false));
      sidebar.activate("git");
      flows.become(true);
      sidebar.activate("flows");
      expect(at()).toBe("flows");
      flows.become(false);
      expect(at()).toBe("git");
      flows.become(true);
      expect([at(), app.get()]).toEqual(["git", ""]);

      // Quit with one on screen, the next launch opens on it all the same.
      sidebar.activate("flows");
      const next = setupFlows({ active: text("git"), app }, always, true);
      expect(next.at()).toBe("flows");
    });
  });
});
