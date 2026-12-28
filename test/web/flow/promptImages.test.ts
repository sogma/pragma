// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { inlineMedia } from "../../../src/protocol/mediaValue.ts";
import { renderPromptText } from "../../../web/flow/promptImages.ts";

describe("renderPromptText", () => {
  it("opens the source of each mixed-media mention and leaves an unmatched mention as text", () => {
    const open = vi.fn();
    const source = { note: "/world/Lina.md", digest: "a".repeat(64) };
    const host = document.createElement("div");
    host.append(
      ...renderPromptText(
        {
          text: "@audio_1 @image_1 @video_1 @audio_2",
          images: [{ path: "/art/face.png", ...inlineMedia("image/png", "AAAA") }],
          audio: [{ ...source, path: "lib:studio/voice.mp3", mediaType: "audio/mpeg" }],
          videos: [{ digest: source.digest, path: "/art/walk.mp4", mediaType: "video/mp4" }],
        },
        open,
      ),
    );
    expect(host.textContent).toBe("@audio_1 @image_1 @video_1 @audio_2");
    const chips = [...host.querySelectorAll<HTMLElement>(".flow-prompt-chip")];
    expect([chips[0], chips[2]].map((chip) => chip.dataset.tooltip)).toEqual([
      "From context, in Lina.md\nlib:studio/voice.mp3",
      "From the prompt\n/art/walk.mp4",
    ]);
    // A clip's is in the color of its pin, as its typed mention is.
    expect(chips.map((chip) => chip.dataset.clip)).toEqual(["audio", undefined, "video"]);
    for (const chip of chips) chip.click();
    expect(open.mock.calls).toEqual([["lib:studio/voice.mp3"], ["art/face.png"], ["art/walk.mp4"]]);
  });

  it("draws each image where the text names it, under its mention, saying where it came from", () => {
    const open = vi.fn();
    const prompt = {
      text: "@image_1 climbs past @image_2 into @image_3",
      images: [
        { ...inlineMedia("image/png", "AAAA"), path: "/art/keeper.png" },
        { ...inlineMedia("image/png", "BBBB"), pin: 3 },
        { ...inlineMedia("image/png", "CCCC"), path: "/world/lighthouse.png", note: "/world/Lighthouse.md" },
      ],
    };
    const host = document.createElement("div");
    host.append(...renderPromptText(prompt, open));
    const chips = [...host.querySelectorAll<HTMLElement>(".flow-prompt-chip")];
    expect(chips.map((chip) => [chip.textContent, chip.dataset.tooltip])).toEqual([
      ["@image_1", "From the prompt\n/art/keeper.png"],
      ["@image_2", "Wired into image_3"],
      ["@image_3", "From context, in Lighthouse.md\n/world/lighthouse.png"],
    ]);
    // Selected and copied, it reads as the prompt does.
    expect(host.textContent).toBe(prompt.text);
    // One read from a file opens it; one given on a pin has none to open.
    chips[0].click();
    chips[1].click();
    expect(open.mock.calls).toEqual([["art/keeper.png"]]);
    expect(chips[1].classList.contains("is-previewable")).toBe(false);
  });
});
