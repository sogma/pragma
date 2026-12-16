// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { LOGO_COLORS } from "../../../web/lib/logoColors.ts";
import { createSpaceIcon } from "../../../web/lib/spaceIcon.ts";

describe("the Space icon", () => {
  it("draws each of Pragma's eight colours once at rail size", () => {
    const icon = createSpaceIcon();
    expect(icon.getAttribute("viewBox")).toBe("0 0 24 24");
    expect(icon.getAttribute("width")).toBe("24");
    expect(icon.getAttribute("height")).toBe("24");
    const fills = Array.from(icon.children, (part) => part.getAttribute("fill"));
    expect(fills.sort()).toEqual(Object.values(LOGO_COLORS).sort());
  });
});
