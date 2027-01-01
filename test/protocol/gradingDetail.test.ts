import { expect, it } from "vitest";
import { gradingDetailRows } from "../../src/protocol/gradingDetail.ts";

it("weights local luma by both alpha and distance, reading the rows before they were graded", () => {
  const data = new Uint8ClampedArray(5 * 5 * 4);
  data.set([0, 0, 255, 120], 0);
  data.set([0, 255, 0, 60], 4 * (5 + 1));
  data.set([255, 0, 0, 120], 4 * (10 + 2));
  data.set([255, 255, 255, 0], 4 * (10 + 3));
  const blur = gradingDetailRows(data, 5);
  blur(0);
  data.fill(255, 0, 20);
  blur(1);
  data.fill(255, 20, 40);
  // The diagonal kernel weights are 1, 16 and 36. Green has half the alpha.
  const expected = (255 * (0.0722 + 8 * 0.7152 + 36 * 0.2126)) / (1 + 8 + 36);
  expect(blur(2)[2]).toBeCloseTo(expected, 4);
});

it("keeps fractional samples at a picture's edge and gives empty neighborhoods zero luma", () => {
  const data = new Float32Array(4 * 4);
  data.set([72.25, 72.25, 72.25, 1.5]);
  expect([...gradingDetailRows(data, 4)(0)]).toEqual([72.25, 72.25, 72.25, 0]);
});
