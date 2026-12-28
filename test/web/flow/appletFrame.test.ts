// @vitest-environment jsdom
import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { FlowAccess, PortValue } from "../../../src/protocol/flowExecutors.ts";
import { fileMedia, inlineMedia } from "../../../src/protocol/mediaValue.ts";
import type { AppletPorts, FlowNodeInstance } from "../../../src/protocol/types.ts";
import { type WholeValue, wholeValues } from "../../../src/protocol/wholeValue.ts";
import { createAppletFrame } from "../../../web/flow/appletFrame.ts";
import { appletFile } from "../support/fakeAppletFrames.ts";

// What a card hands the Applet it shows: an image as its bytes, which have to
// be read first when the value names a file.

const ports: AppletPorts = {
  inputs: [
    { id: "image", type: "image", label: "image" },
    { id: "caption", type: "text", label: "caption" },
  ],
  outputs: [],
};
const settle = () => new Promise((resolve) => setTimeout(resolve));
const file = (letter: string): PortValue => ({
  type: "image",
  ...fileMedia("space:photo.png", letter.repeat(64), "image/png"),
});
const says = (value: string): PortValue => ({ type: "text", value });

async function mounted(wholeInputs: (inputs: Record<string, PortValue>) => Promise<Record<string, WholeValue>>) {
  const node: FlowNodeInstance = {
    id: "applet-1",
    type: "applet",
    position: { x: 0, y: 0 },
    config: { appletPath: "a.applet.html" },
  };
  const applet = createAppletFrame(node, {
    loadFile: async () => appletFile(ports),
    injectRuntime: () => "<p>applet</p>",
    wholeInputs,
    persist: vi.fn(),
  });
  document.body.append(applet.el);
  onTestFinished(() => applet.dispose());
  await settle();
  const frame = applet.el.querySelector("iframe") as HTMLIFrameElement;
  const post = vi.spyOn(frame.contentWindow as Window, "postMessage");
  return {
    applet,
    frame,
    heard: () => post.mock.calls.map(([message]) => message.inputs),
    problem: () => applet.el.querySelector(".flow-applet-status.error")?.textContent,
  };
}

describe("the inputs handed to an Applet's frame", () => {
  it("hold an image's bytes, a file's read for it, and go again to a frame that reloads", async () => {
    const image = vi.fn(async () => ({ mediaType: "image/png", data: "BBBB" }));
    const host = { access: { image } as unknown as FlowAccess, flowPath: "a.flow.html" };
    const { applet, frame, heard } = await mounted((inputs) => wholeValues(host, inputs));

    applet.deliverInputs({ image: { type: "image", ...inlineMedia("image/png", "AAAA") }, caption: says("own") });
    await settle();
    applet.deliverInputs({ image: file("a"), caption: says("file") });
    await settle();
    const fromFile = { image: { type: "image", mediaType: "image/png", data: "BBBB" }, caption: says("file") };
    expect(heard()).toEqual([
      { image: { type: "image", mediaType: "image/png", data: "AAAA" }, caption: says("own") },
      fromFile,
    ]);
    expect(image).toHaveBeenCalledOnce();

    frame.dispatchEvent(new Event("load"));
    expect(heard().at(-1)).toEqual(fromFile);
    expect(image).toHaveBeenCalledOnce();
  });

  it("are the newest, whichever read ends last", async () => {
    const reads: PromiseWithResolvers<Record<string, WholeValue>>[] = [];
    const { applet, heard } = await mounted(() => {
      reads.push(Promise.withResolvers());
      return reads[reads.length - 1].promise;
    });
    applet.followInputs({ image: file("a") });
    applet.followInputs({ image: file("b") });
    reads[1].resolve({ caption: { type: "text", value: "b" } });
    await settle();
    reads[0].resolve({ caption: { type: "text", value: "a" } });
    await settle();
    expect(heard()).toEqual([{ caption: { type: "text", value: "b" } }]);
  });

  it("say why an image couldn't be read, and are tried again by the next refresh", async () => {
    let gone = true;
    const { applet, heard, problem } = await mounted(async () => {
      if (gone) throw new Error('No file at "/photo.png"');
      return { image: { type: "image", mediaType: "image/png", data: "AAAA" } };
    });
    applet.followInputs({ image: file("a") });
    await settle();
    expect([problem(), heard()]).toEqual(['No file at "/photo.png"', []]);

    gone = false;
    applet.followInputs({ image: file("a") });
    await settle();
    expect(problem()).toBeUndefined();
    expect(heard()).toHaveLength(1);
    applet.followInputs({ image: file("a") });
    await settle();
    expect(heard()).toHaveLength(1);
  });
});
