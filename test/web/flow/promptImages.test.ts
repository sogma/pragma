// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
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
          images: [{ path: "/art/face.png", mediaType: "image/png", data: "AAAA" }],
          audio: [{ ...source, path: "lib:studio/voice.mp3", mediaType: "audio/mpeg" }],
          videos: [{ digest: source.digest, path: "/art/walk.mp4", mediaType: "video/mp4" }],
        },
        open,
      ),
    );
    expect(host.textContent).toBe("voice face walk @audio_2");
    const chips = [...host.querySelectorAll<HTMLElement>(".flow-prompt-chip")];
    expect([chips[0], chips[2]].map((chip) => chip.dataset.tooltip)).toEqual([
      "@audio_1 · Lina.md\nlib:studio/voice.mp3",
      "@video_1\n/art/walk.mp4",
    ]);
    for (const chip of chips) chip.click();
    expect(open.mock.calls).toEqual([["lib:studio/voice.mp3"], ["/art/face.png"], ["/art/walk.mp4"]]);
  });

  it("draws each image where the text names it, saying where it came from", () => {
    const open = vi.fn();
    const prompt = {
      text: "@image_1 climbs past @image_2 into @image_3",
      images: [
        { mediaType: "image/png", data: "AAAA", path: "/art/keeper.png" },
        { mediaType: "image/png", data: "BBBB", pin: 3 },
        { mediaType: "image/png", data: "CCCC", path: "/world/lighthouse.png", note: "/world/Lighthouse.md" },
      ],
    };
    const host = document.createElement("div");
    host.append(...renderPromptText(prompt, open));
    const chips = [...host.querySelectorAll<HTMLElement>(".flow-prompt-chip")];
    expect(chips.map((chip) => [chip.textContent, chip.dataset.tooltip])).toEqual([
      ["keeper", "From the prompt\n/art/keeper.png"],
      ["image_3", "Wired into image_3"],
      ["lighthouse", "From context, in Lighthouse.md\n/world/lighthouse.png"],
    ]);
    expect(host.textContent).toBe("keeper climbs past image_3 into lighthouse");
    // One read from a file opens it; one given on a pin has none to open.
    chips[0].click();
    chips[1].click();
    expect(open.mock.calls).toEqual([["/art/keeper.png"]]);
    expect(chips[1].classList.contains("is-previewable")).toBe(false);
  });
});
