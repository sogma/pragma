// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { renderPromptText } from "../../../web/flow/promptImages.ts";

describe("renderPromptText", () => {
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
