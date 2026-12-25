import { describe, expect, it } from "vitest";
import { PEN_DEFAULTS, readPen } from "../../../web/lib/penSettings.ts";

describe("how the Freeform pen was last set", () => {
  it("is read back, and starts over from what can't be", () => {
    expect(readPen('{"smoothing":75}')).toEqual({ smoothing: 75 });
    expect(readPen('{"smoothing":0}')).toEqual({ smoothing: 0 });
    for (const stored of [
      null,
      "",
      "nonsense",
      "null",
      "{}",
      '{"smoothing":"9"}',
      '{"smoothing":-1}',
      '{"smoothing":101}',
    ]) {
      expect(readPen(stored), `${stored}`).toEqual(PEN_DEFAULTS);
    }
  });
});
