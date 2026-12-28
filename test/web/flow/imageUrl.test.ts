// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { fileMedia, inlineMedia, mediaAfter } from "../../../src/protocol/mediaValue.ts";
import { imageUrl, readUrl } from "../../../web/flow/imageUrl.ts";
import { createMediaThumb } from "../../../web/flow/mediaThumb.ts";
import { renderPromptText } from "../../../web/flow/promptImages.ts";

const digest = "a".repeat(64);

describe("where a card's picture loads from", () => {
  it("is the file by the digest it was read with, so a changed one is a new address", () => {
    expect(imageUrl(fileMedia("space:art/take #1.png", digest, "image/png"))).toBe(
      `/api/file/raw?path=art%2Ftake%20%231.png&v=${digest}`,
    );
    expect(imageUrl(fileMedia("lib:stills/a.avif", digest, "image/avif"))).toBe(
      `/api/file/raw?path=lib%3Astills%2Fa.avif&v=${digest}`,
    );
    const read = { kind: "image", mediaType: "image/png", digest, size: 3, width: 40, height: 30 } as const;
    expect(readUrl("art/a.png", read)).toBe(`/api/file/raw?path=art%2Fa.png&v=${digest}`);
  });

  it("is the picture itself for one no file holds, and nothing for one still to be drawn", () => {
    const picked = inlineMedia("image/png", "AAAA");
    expect(imageUrl(picked)).toBe("data:image/png;base64,AAAA");
    expect(readUrl("a.canvas.html", { kind: "image", mediaType: "image/png", data: "BBBB" })).toBe(
      "data:image/png;base64,BBBB",
    );
    expect(imageUrl(mediaAfter("invert", "", [picked]))).toBeUndefined();
  });
});

describe("a picture whose file is gone", () => {
  it("gives its place to the icon on a thumbnail, and to the glyph in a prompt's text", () => {
    const thumb = createMediaThumb({ kind: "image", index: 2, picture: "/gone.png" });
    thumb.querySelector("img")?.dispatchEvent(new Event("error"));
    expect([...thumb.children].map((child) => child.className)).toEqual([
      "flow-media-thumb-icon",
      "flow-media-thumb-index",
    ]);

    const image = { ...fileMedia("space:gone.png", digest, "image/png"), path: "/gone.png" };
    const host = document.createElement("div");
    host.append(...renderPromptText({ text: "@image_1 walks", images: [image] }));
    host.querySelector("img")?.dispatchEvent(new Event("error"));
    expect(host.querySelector("img")).toBeNull();
    expect(host.querySelector(".flow-prompt-chip > .flow-prompt-picture-glyph")).not.toBeNull();
    expect(host.textContent).toBe("@image_1 walks");
  });
});
