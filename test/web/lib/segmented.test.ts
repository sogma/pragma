// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { createSegmented } from "../../../web/lib/segmented.ts";

it("lets no click pick an unavailable segment, and says why while it keeps its name and focus", () => {
  const onPick = vi.fn();
  const choice = createSegmented(
    "Save to",
    [
      { value: "here", label: "Here", className: "here" },
      { value: "there", label: "There", className: "there" },
    ],
    onPick,
  );
  choice.setUnavailable("there", "There is full");
  const [here, there] = choice.element.querySelectorAll("button");
  there.click();
  expect(onPick).not.toHaveBeenCalled();
  here.click();
  expect(onPick).toHaveBeenCalledExactlyOnceWith("here");
  expect(there.dataset.tooltip).toBe("There is full");
  expect(there.textContent).toBe("There");
  expect(there.disabled).toBe(false);
});
