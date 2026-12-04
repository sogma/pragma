import { describe, expect, it } from "vitest";
import { htmlImages } from "../../src/protocol/htmlImage.ts";

describe("htmlImages", () => {
  it("reads a tag's source, alt text and size", () => {
    expect(htmlImages('<img src="Lina/still.png" alt="Lina &amp; son" width="300" height="50%">')).toEqual([
      {
        from: 0,
        to: 72,
        src: { from: 10, to: 24, raw: "Lina/still.png" },
        alt: "Lina &amp; son",
        width: "300",
        height: "50%",
      },
    ]);
  });

  it("places the source inside its quotes, or unquoted, at its offset in the HTML", () => {
    const html = "<img src='a b.png'>\n<IMG SRC=c.png />";
    const sources = htmlImages(html)?.map(({ src }) => src && html.slice(src.from, src.to));
    expect(sources).toEqual(["a b.png", "c.png"]);
  });

  it("keeps an attribute's first value and drops a size that isn't pixels or a percentage", () => {
    const [image] = htmlImages('<img src="a.png" src="b.png" width="300px" height="auto">') ?? [];
    expect(image.src?.raw).toBe("a.png");
    expect(image.width).toBeUndefined();
    expect(image.height).toBeUndefined();
  });

  it("reads a tag with no source as one with nothing to show", () => {
    expect(htmlImages('<img alt="gone">')?.[0].src).toBeUndefined();
  });

  it("keeps text around the tags", () => {
    expect(htmlImages('<img src="a.png">\nCaption')?.map((image) => image.to)).toEqual([17]);
  });

  it("reads HTML with any other tag as text, a wrapped image's included", () => {
    for (const html of [
      '<p align="center"><img src="a.png"></p>',
      '<img src="a.png"><br>',
      '<img src="a.png"> <!-- note -->',
      "<image src=a.png>",
      "<div>",
    ]) {
      expect(htmlImages(html), html).toBeUndefined();
    }
  });
});
