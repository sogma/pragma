// @vitest-environment jsdom
/// <reference types="vite/client" />
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import frameScript from "../../../../web/view/panes/pdfFrame.js?raw";

type Posted = { type?: unknown; key?: unknown; selection?: unknown };

// PDF.js, as far as the script needs it. A document with no pages never
// finishes loading; one that is closing keeps the next from opening, and then
// fails to close.
let closing = false;
function getDocument({ data: numPages }: { data: number }) {
  if (closing) throw new Error("the worker is being destroyed");
  const { promise, resolve, reject } = Promise.withResolvers<object>();
  if (numPages) resolve({ numPages, getMetadata: async () => ({}) });
  const destroy = async () => {
    closing = true;
    reject(new Error("closed"));
    await new Promise((done) => setTimeout(done, 5));
    closing = false;
    throw new Error("closed badly");
  };
  return { promise, destroy };
}
class Part {
  on() {}
  setViewer() {}
  setDocument() {}
}
const MODULES: Record<string, object> = {
  lib: { AnnotationMode: {}, GlobalWorkerOptions: {}, getDocument },
  viewer: { LinkTarget: {}, EventBus: Part, PDFFindController: Part, PDFLinkService: Part, PDFViewer: Part },
  pageColors: { createPageColors: () => ({ set() {}, follow() {} }) },
};

// What the script takes from the browser and has to be handed here. A blob's
// address is its text, which names the module it stands for.
const BROWSER = {
  importModule: async (address: string) => MODULES[address],
  Blob: class {
    constructor(readonly parts: string[]) {}
  },
  URL: { createObjectURL: ({ parts }: { parts: string[] }) => parts[0] },
  Worker: class {
    addEventListener(type: string, heard: (event: object) => void) {
      if (type === "message") heard({});
    }
  },
  ResizeObserver: class {
    observe() {}
  },
};

// The frame script runs here as the frame runs it, over a page holding only
// its viewer container; what it posts to its parent is what the pane hears.
describe("the PDF frame", () => {
  const posted: Posted[] = [];
  let restore: () => void;

  beforeAll(() => {
    document.body.innerHTML = '<style id="pdfjs-css"></style><div id="viewerContainer"></div>';
    const spy = vi.spyOn(window.parent, "postMessage").mockImplementation(((message: Posted) => {
      posted.push(message);
    }) as typeof window.postMessage);
    restore = () => spy.mockRestore();
    const script = frameScript.replaceAll("import(", "importModule(");
    new Function(...Object.keys(BROWSER), script)(...Object.values(BROWSER));
  });
  afterAll(() => restore());
  beforeEach(() => {
    posted.length = 0;
  });

  const send = (command: object) => {
    const data = { source: "pragma-host", ...command };
    window.dispatchEvent(new MessageEvent("message", { source: window.parent, data }));
  };
  function press(init: KeyboardEventInit): KeyboardEvent {
    const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
    document.body.dispatchEvent(event);
    return event;
  }
  const keysHandedUp = () => posted.filter((message) => message.type === "key").map((message) => message.key);

  it("hands a function key up to the app, alone or with Shift", () => {
    const f1 = press({ key: "F1" });
    const shiftF3 = press({ key: "F3", shiftKey: true });
    expect(keysHandedUp()).toEqual(["F1", "F3"]);
    expect(f1.defaultPrevented).toBe(true);
    expect(shiftF3.defaultPrevented).toBe(true);
  });

  it("hands up a chord with Ctrl, Alt or Meta held", () => {
    press({ key: "p", ctrlKey: true });
    press({ key: "ArrowLeft", altKey: true, metaKey: true });
    expect(keysHandedUp()).toEqual(["p", "ArrowLeft"]);
  });

  it("hands Ctrl+F up as Find, with the text selected in the frame", () => {
    const text = document.createElement("span");
    text.textContent = "On Paper";
    document.body.append(text);
    const range = document.createRange();
    range.selectNodeContents(text);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);

    const find = press({ key: "f", ctrlKey: true });
    expect(posted).toContainEqual(expect.objectContaining({ type: "find-shortcut", selection: "On Paper" }));
    expect(find.defaultPrevented).toBe(true);
    window.getSelection()?.removeAllRanges();
    text.remove();
  });

  it("takes the host's tokens with its theme, by their own names", () => {
    const tokens = { "--find-match-bg": "#ffff55", "--border-input": "#333", color: "red" };
    send({ type: "theme", scheme: "dark", tokens });
    const root = document.documentElement.style;
    expect([root.getPropertyValue("--find-match-bg"), root.getPropertyValue("--border-input")]).toEqual([
      "#ffff55",
      "#333",
    ]);
    expect(root.getPropertyValue("color")).toBe("");
  });

  it("keeps a plain key, and copy, for the frame's own viewer", () => {
    const plain = press({ key: "a" });
    const copy = press({ key: "c", ctrlKey: true });
    expect(keysHandedUp()).toEqual([]);
    expect(plain.defaultPrevented).toBe(false);
    expect(copy.defaultPrevented).toBe(false);
  });

  describe("given PDF.js", () => {
    beforeAll(async () => {
      send({ type: "init", lib: "lib", viewer: "viewer", pageColors: "pageColors" });
      await vi.waitFor(() => expect(posted).toMatchObject([{ type: "initialized" }]));
    });

    it("opens a document once the last one has closed, however that went", async () => {
      send({ type: "open", data: 1 });
      await vi.waitFor(() => expect(posted).toMatchObject([{ type: "loaded", pages: 1 }]));
      send({ type: "close" });
      send({ type: "open", data: 2 });
      await vi.waitFor(() => expect(posted).toMatchObject([{ pages: 1 }, { type: "loaded", pages: 2 }]));
    });

    it("says nothing of a document closed while it loads", async () => {
      send({ type: "open", data: 0 });
      await new Promise((loading) => setTimeout(loading, 20));
      send({ type: "close" });
      await new Promise((closed) => setTimeout(closed, 20));
      expect(posted).toEqual([]);
    });
  });
});
