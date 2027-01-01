import { type ColorGrading, formatGrading } from "./colorGrading.ts";
import { gradingMatrix, gradingTable, LUMA } from "./gradingPixels.ts";

export function gradingId(grade: ColorGrading): string {
  const settings = formatGrading(grade)
    .replaceAll("-", "m")
    .replaceAll(".", "_")
    .replaceAll(")", "")
    .replace(/[ (]/g, "-");
  return `color-grading-${settings}${grade.preview ? `-preview-${grade.preview}` : ""}`;
}

const short = (v: number) => Number(v.toFixed(6));
function matrix(input: string, rows: number[][], result: string, bias = 0): string {
  const values = rows.flatMap((row) => [...row, 0, bias]).map(short);
  return `<feColorMatrix in="${input}" values="${values.join(" ")} 0 0 0 0 1" result="${result}"/>`;
}

function transfer(input: string, result: string, read: (byte: number, channel: number) => number): string {
  const channels = ["R", "G", "B"].map((name, ch) => {
    const values = Array.from(
      { length: 256 },
      (_, i) => Math.ceil((Math.round(255 * read(i, ch)) * 1000) / 255) / 1000,
    );
    return `<feFunc${name} type="table" tableValues="${values.join(" ")}"/>`;
  });
  return `<feComponentTransfer in="${input}" result="${result}">${channels.join("")}</feComponentTransfer>`;
}

function combine(a: string, b: string, result: string, k1: number, k2: number, k3: number, k4: number): string {
  return `<feComposite in="${a}" in2="${b}" operator="arithmetic" k1="${short(k1)}" k2="${short(k2)}" k3="${short(k3)}" k4="${short(k4)}" result="${result}"/>`;
}

// Blur before making colors opaque so a transparent neighbor adds no black.
// Averaging with the inverse encodes a signed difference about middle gray.
function detailSteps(amount: number): string {
  const inverted = LUMA.map((weight) => -weight);
  return [
    '<feGaussianBlur in="SourceGraphic" stdDeviation="1" result="soft"/>',
    matrix("soft", [inverted, inverted, inverted], "inverse", 1),
    combine("luma", "inverse", "diff", 0, 0.5, 0.5, 0),
    transfer("diff", "detail", (i) => {
      const d = (i * 2 - 255) / 255;
      return 0.5 + (5 * amount * d) / (1 + 25 * d * d);
    }),
    transfer("luma", "middle", (i) => 4 * (i / 255) * (1 - i / 255)),
    combine("middle", "detail", "texture", 1, -0.5, 0, 0.5),
    combine("graded", "texture", "finished", 0, 1, 0.2, -0.1),
  ].join("");
}

// SVG clips every intermediate result. Pack the rotated RGB and the signed
// offset into separate unit intervals, restoring both in the last composite.
export function gradingSteps(grade: ColorGrading): string {
  const table = gradingTable(grade);
  const luma = matrix("SourceGraphic", [LUMA, LUMA, LUMA], "luma");
  if (grade.preview) return luma + transfer("luma", "mask", (i) => table[4 * i]);
  const rows = gradingMatrix(grade);
  const low = Math.min(...rows.map((row) => row.reduce((sum, v) => sum + Math.min(0, v), 0)));
  const span = 1 - 2 * low;
  const packed = rows.map((row) => row.map((v) => v / span));
  const steps = [luma, matrix("SourceGraphic", packed, "color", -low / span)];
  const factors = table.filter((_, i) => i % 4 === 3);
  const maximum = Math.max(...factors);
  const variable = factors.some((s) => s !== maximum);
  if (variable) {
    steps.push(transfer("luma", "scale", (i) => factors[i] / maximum));
    steps.push(combine("color", "scale", "scaled", 1, 0, 0, 0));
  }
  const offset = (i: number, ch: number) => table[i * 4 + ch] + (1 - factors[i]) * (i / 255) + factors[i] * low;
  const gain = maximum * span;
  let min = 0;
  let max = Math.max(0, 1 - gain);
  for (let i = 0; i < 256; i++) {
    for (let ch = 0; ch < 3; ch++) {
      const value = offset(i, ch);
      min = Math.min(min, value);
      max = Math.max(max, value);
    }
  }
  if (max > min) {
    steps.push(transfer("luma", "offset", (i, ch) => (offset(i, ch) - min) / (max - min)));
    steps.push(combine(variable ? "scaled" : "color", "offset", "graded", 0, gain, max - min, min));
  } else if (grade.detail) {
    steps.push(combine("color", "color", "graded", 0, 1, 0, 0));
  }
  if (grade.detail) steps.push(detailSteps(grade.detail / 100));
  return steps.join("");
}
