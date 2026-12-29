// @vitest-environment jsdom
// This module reads localStorage eagerly at load, so each pre-existing
// localStorage state needs a fresh module instance: vi.resetModules() + a
// dynamic import, rather than the one static import the plain
// get/set/subscribe round-trips use.
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as settings from "../../../web/services/settings.ts";

beforeEach(() => {
  localStorage.clear();
});

describe("boolean settings — get/set/subscribe", () => {
  it("set() persists to localStorage and updates get()", () => {
    settings.showLineNumbers.set(true);
    expect(settings.showLineNumbers.get()).toBe(true);
    expect(localStorage.getItem("pragma:show-line-numbers")).toBe("true");
    settings.showLineNumbers.set(false);
    expect(settings.showLineNumbers.get()).toBe(false);
    expect(localStorage.getItem("pragma:show-line-numbers")).toBe("false");
  });

  it("subscribe() fires immediately with the current value, then on every set()", () => {
    const seen: boolean[] = [];
    settings.showConsole.set(false);
    const unsubscribe = settings.showConsole.subscribe((value) => seen.push(value));
    settings.showConsole.set(true);
    settings.showConsole.set(false);
    unsubscribe();
    settings.showConsole.set(true);
    expect(seen).toEqual([false, true, false]);
  });
});

it("remembers a Table's Tools column separately from document Tools and Format", async () => {
  vi.resetModules();
  const initial = await import("../../../web/services/settings.ts");
  expect(initial.tableTools.get()).toBe(false);
  initial.tableTools.set(true);
  initial.tableToolsExtra.set(-1);
  initial.formatColumnExtra.set(2);

  vi.resetModules();
  const reopened = await import("../../../web/services/settings.ts");
  expect(reopened.tableTools.get()).toBe(true);
  expect(reopened.tableToolsExtra.get()).toBe(-1);
  expect(reopened.documentTools.get()).toBe(false);
  expect(reopened.formatColumnExtra.get()).toBe(2);
});

describe("a setting as the module loads", () => {
  it.each([
    ["showExtensions", "show-extensions", undefined, false],
    ["showExtensions", "show-extensions", "true", true],
    // On unless stored off: only the literal "false" reads as false.
    ["showFoldMarkers", "show-fold-markers", undefined, true],
    ["showFoldMarkers", "show-fold-markers", "garbage", true],
    ["showFoldMarkers", "show-fold-markers", "false", false],
    ["readableLineLength", "readable-line-length", "false", false],
    ["pdfAdaptToTheme", "pdf-adapt-to-theme", undefined, false],
    ["pdfAdaptToTheme", "pdf-adapt-to-theme", "true", true],
    ["theme", "theme", undefined, "system"],
    ["theme", "theme", "sepia", "system"],
    ["theme", "theme", "light", "light"],
    ["theme", "theme", "dark", "dark"],
    ["theme", "theme", "system", "system"],
    ["editorFontSize", "editor-font-size", undefined, 16],
    ["editorFontSize", "editor-font-size", "not-a-number", settings.DEFAULT_EDITOR_FONT_SIZE],
    ["editorFontSize", "editor-font-size", "999", 24],
    ["editorFontSize", "editor-font-size", "1", 10],
    ["editorFontSize", "editor-font-size", "20", 20],
    ["editorFont", "editor-font", undefined, "sans-serif"],
    ["editorFont", "editor-font", " ", "sans-serif"],
    ["editorFont", "editor-font", "Iowan Old Style", "Iowan Old Style"],
    ["interfaceFont", "interface-font", undefined, "sans-serif"],
    ["interfaceFont", "interface-font", " ", "sans-serif"],
    ["interfaceFont", "interface-font", "Inter", "Inter"],
  ] as const)("%s, with %s stored as %j, is %j", async (name, key, stored, value) => {
    if (stored !== undefined) localStorage.setItem(`pragma:${key}`, stored);
    vi.resetModules();
    const fresh = await import("../../../web/services/settings.ts");
    expect(fresh[name].get()).toBe(value);
  });
});

describe("a setting's own key", () => {
  it("holds the theme picked", () => {
    settings.theme.set("dark");
    expect(settings.theme.get()).toBe("dark");
    expect(localStorage.getItem("pragma:theme")).toBe("dark");
  });

  it("holds the Editor's Font, apart from the Interface font's", () => {
    settings.interfaceFont.set("serif");
    expect(localStorage.getItem("pragma:interface-font")).toBe("serif");
    expect(localStorage.getItem("pragma:editor-font")).toBeNull();
    settings.editorFont.set("monospace");
    expect(localStorage.getItem("pragma:editor-font")).toBe("monospace");
  });
});

it("doesn't clamp a font size set by hand, which the range input's own min and max bound", () => {
  settings.editorFontSize.set(999);
  expect(settings.editorFontSize.get()).toBe(999);
});

describe("createSetting", () => {
  const parse = (stored: string | null) => (stored === "b" ? "b" : "a");

  it("reads what its key holds through the parser, a value it doesn't know as the parser's default", () => {
    localStorage.setItem("pragma:test-choice", "b");
    expect(settings.createSetting("pragma:test-choice", parse).get()).toBe("b");
    localStorage.setItem("pragma:test-choice", "z");
    expect(settings.createSetting("pragma:test-choice", parse).get()).toBe("a");
  });

  it("stores a pick under its key and tells its subscribers", () => {
    const choice = settings.createSetting("pragma:test-choice", parse);
    const seen: string[] = [];
    choice.subscribe((value) => seen.push(value));
    choice.set("b");
    expect(localStorage.getItem("pragma:test-choice")).toBe("b");
    expect(seen).toEqual(["a", "b"]);
  });
});

describe("shortcuts", () => {
  it("round-trips a user's chords by command, an empty list included", () => {
    settings.shortcuts.set({ "tab.close": ["Ctrl+Alt+W"], "quickOpen.files": [] });
    expect(JSON.parse(localStorage.getItem("pragma:shortcuts") ?? "")).toEqual({
      "tab.close": ["Ctrl+Alt+W"],
      "quickOpen.files": [],
    });
    expect(settings.shortcuts.get()["quickOpen.files"]).toEqual([]);
  });

  it("reads a stored value of any other shape as none set, keeping the entries that fit", async () => {
    for (const stored of ["not json", "[]", "null", '"text"']) {
      localStorage.setItem("pragma:shortcuts", stored);
      vi.resetModules();
      const fresh = await import("../../../web/services/settings.ts");
      expect(fresh.shortcuts.get()).toEqual({});
    }
    localStorage.setItem("pragma:shortcuts", JSON.stringify({ a: ["Ctrl+A"], b: "Ctrl+B", c: [1], d: [] }));
    vi.resetModules();
    const fresh = await import("../../../web/services/settings.ts");
    expect(fresh.shortcuts.get()).toEqual({ a: ["Ctrl+A"], d: [] });
  });
});

describe("threadCollapsed", () => {
  const load = async () => {
    vi.resetModules();
    return (await import("../../../web/services/settings.ts")).threadCollapsed;
  };

  it("starts folded with nothing saved, and stays open once opened", async () => {
    const thread = await load();
    expect(thread.get()).toBe(true);
    thread.set(false);
    expect((await load()).get()).toBe(false);
  });

  it("starts open with nothing saved over a folded inspector", async () => {
    localStorage.setItem("pragma:inspector-collapsed", "true");
    expect((await load()).get()).toBe(false);
  });

  it("starts as it was saved, whatever the inspector's fold", async () => {
    for (const inspector of ["true", "false"]) {
      for (const saved of ["true", "false"]) {
        localStorage.setItem("pragma:inspector-collapsed", inspector);
        localStorage.setItem("pragma:thread-collapsed", saved);
        expect((await load()).get()).toBe(saved === "true");
      }
    }
  });
});

describe("inspectorTabOrder", () => {
  it("is empty until a tab is moved, round-trips, and leaves no key once emptied", () => {
    expect(settings.inspectorTabOrder.get()).toEqual([]);
    settings.inspectorTabOrder.set(["info", "tools", "graph"]);
    expect(JSON.parse(localStorage.getItem("pragma:inspector-tab-order") ?? "")).toEqual(["info", "tools", "graph"]);
    expect(settings.inspectorTabOrder.get()).toEqual(["info", "tools", "graph"]);
    settings.inspectorTabOrder.set([]);
    expect(localStorage.getItem("pragma:inspector-tab-order")).toBeNull();
  });

  it("reads a stored value of any other shape as empty", async () => {
    for (const stored of ["not json", "{}", "null", '"info"', '["info", 2]']) {
      localStorage.setItem("pragma:inspector-tab-order", stored);
      vi.resetModules();
      const fresh = await import("../../../web/services/settings.ts");
      expect(fresh.inspectorTabOrder.get()).toEqual([]);
    }
  });
});

describe("panel sizes", () => {
  it("are absent until a drag saves one, then round-trip", () => {
    expect(settings.sidebarWidth.get()).toBeUndefined();
    settings.sidebarWidth.set(312);
    expect(localStorage.getItem("pragma:sidebar-width")).toBe("312");
    expect(settings.sidebarWidth.get()).toBe(312);
    settings.sidebarWidth.set(undefined);
    expect(localStorage.getItem("pragma:sidebar-width")).toBeNull();
  });

  it("read back what was saved", async () => {
    localStorage.setItem("pragma:console-height", "260.5");
    localStorage.setItem("pragma:editor-split", "0.35");
    vi.resetModules();
    const fresh = await import("../../../web/services/settings.ts");
    expect(fresh.consoleHeight.get()).toBe(260.5);
    expect(fresh.editorSplit.get()).toBe(0.35);
  });

  it("read anything but a positive size as absent, and a share only below 1", async () => {
    for (const stored of ["", "wide", "0", "-40", "Infinity"]) {
      localStorage.setItem("pragma:right-sidebar-width", stored);
      vi.resetModules();
      const fresh = await import("../../../web/services/settings.ts");
      expect(fresh.rightSidebarWidth.get()).toBeUndefined();
    }
    localStorage.setItem("pragma:editor-split", "1");
    vi.resetModules();
    const fresh = await import("../../../web/services/settings.ts");
    expect(fresh.editorSplit.get()).toBeUndefined();
  });
});

describe("pdfZoom", () => {
  it("starts at Fit to width, or at a PDF step stored under its own key, and stores a pick", async () => {
    vi.resetModules();
    expect((await import("../../../web/services/settings.ts")).pdfZoom.get()).toBe("fit");

    localStorage.setItem("pragma:pdf-zoom", "200");
    vi.resetModules();
    const stored = await import("../../../web/services/settings.ts");
    expect(stored.pdfZoom.get()).toBe(200);

    // 90 is a step of the window's zoom, not a PDF's.
    for (const off of ["133", "90", "fit"]) {
      localStorage.setItem("pragma:pdf-zoom", off);
      vi.resetModules();
      expect((await import("../../../web/services/settings.ts")).pdfZoom.get()).toBe("fit");
    }

    stored.pdfZoom.set(75);
    expect(localStorage.getItem("pragma:pdf-zoom")).toBe("75");
    stored.pdfZoom.set("fit");
    expect(localStorage.getItem("pragma:pdf-zoom")).toBe("fit");
  });
});
