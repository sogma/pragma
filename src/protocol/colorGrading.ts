import { parseChannels } from "./curves.ts";

export const GRADING_RANGES = ["shadows", "midtones", "highlights", "global"] as const;
export type GradingRange = (typeof GRADING_RANGES)[number];

export interface GradingWheel {
  hue: number;
  strength: number;
  saturation: number;
  luminance: number;
}

export type ColorGrading = Record<GradingRange, GradingWheel> & {
  blending: number;
  balance: number;
  temperature: number;
  tint: number;
  rotation: number;
  contrast: number;
  pivot: number;
  detail: number;
  black: number;
  /** Only for the duration of a press. Never written to a layer or preset. */
  preview?: GradingRange;
};

const percent = { min: 0, max: 100, step: 1 };
const signed = { ...percent, min: -100 };
export const GRADING_LIMITS = {
  hue: { min: 0, max: 360, step: 1 },
  strength: percent,
  saturation: { min: 0, max: 200, step: 1 },
  luminance: signed,
  blending: percent,
  balance: signed,
  temperature: signed,
  tint: signed,
  rotation: { min: -180, max: 180, step: 1 },
  contrast: { min: 0, max: 2, step: 0.01 },
  pivot: { min: -1, max: 1, step: 0.01 },
  detail: signed,
  black: { min: -0.25, max: 0.25, step: 0.001 },
} as const;

export const DEFAULT_WHEEL: GradingWheel = { hue: 0, strength: 0, saturation: 100, luminance: 0 };
export const DEFAULT_GRADING: ColorGrading = {
  shadows: DEFAULT_WHEEL,
  midtones: DEFAULT_WHEEL,
  highlights: DEFAULT_WHEEL,
  global: DEFAULT_WHEEL,
  blending: 50,
  balance: 0,
  temperature: 0,
  tint: 0,
  rotation: 0,
  contrast: 1,
  pivot: 0,
  detail: 0,
  black: 0,
};

const WHEEL = ["hue", "strength", "saturation", "luminance"] as const;
const GROUPS = {
  ranges: ["blending", "balance"],
  color: ["temperature", "tint", "rotation"],
  tone: ["contrast", "pivot", "detail", "black"],
} as const;
const SECTIONS = [...GRADING_RANGES, "ranges", "color", "tone"] as const;

function readValue(key: keyof typeof GRADING_LIMITS, text: string): number | undefined {
  const { min, max, step } = GRADING_LIMITS[key];
  const decimals = step === 1 ? 0 : step === 0.01 ? 2 : 3;
  if (!/^-?\d+(?:\.\d+)?$/.test(text) || (text.split(".")[1]?.length ?? 0) > decimals) return undefined;
  const n = Number(text) + 0;
  return n >= min && n <= max ? n : undefined;
}

export function parseGrading(text: string): ColorGrading | undefined {
  const grade = { ...DEFAULT_GRADING };
  if (text.trim() === "neutral") return grade;
  const parts = parseChannels(text, SECTIONS, (args) => args.split(/\s+/));
  if (!parts) return undefined;
  for (const range of GRADING_RANGES) {
    const words = parts[range];
    if (!words) continue;
    if (words.length !== WHEEL.length) return undefined;
    const wheel = { ...DEFAULT_WHEEL };
    for (const [i, field] of WHEEL.entries()) {
      const n = readValue(field, words[i]);
      if (n === undefined) return undefined;
      wheel[field] = n;
    }
    grade[range] = wheel;
  }
  for (const name of ["ranges", "color", "tone"] as const) {
    const words = parts[name];
    if (!words) continue;
    const fields = GROUPS[name];
    if (words.length !== fields.length) return undefined;
    for (const [i, field] of fields.entries()) {
      const n = readValue(field, words[i]);
      if (n === undefined) return undefined;
      grade[field] = n;
    }
  }
  return grade;
}

export function formatGrading(grade: ColorGrading): string {
  const parts: string[] = [];
  for (const range of GRADING_RANGES) {
    const wheel = grade[range];
    if (WHEEL.some((key) => wheel[key] !== DEFAULT_WHEEL[key])) {
      parts.push(`${range}(${WHEEL.map((key) => wheel[key]).join(" ")})`);
    }
  }
  for (const [name, fields] of Object.entries(GROUPS)) {
    if (fields.some((key) => grade[key] !== DEFAULT_GRADING[key])) {
      parts.push(`${name}(${fields.map((key) => grade[key]).join(" ")})`);
    }
  }
  return parts.join(" ") || "neutral";
}

export function drawsGrading(grade: ColorGrading): boolean {
  return (
    !!grade.preview ||
    !!(grade.temperature || grade.tint || grade.rotation || grade.detail || grade.black) ||
    grade.contrast !== 1 ||
    GRADING_RANGES.some((range) => {
      const wheel = grade[range];
      return wheel.strength !== 0 || wheel.saturation !== 100 || wheel.luminance !== 0;
    })
  );
}

const wheel = (hue: number, strength: number, luminance: number): GradingWheel => ({
  hue,
  strength,
  saturation: 100,
  luminance,
});
function preset(
  name: string,
  shadows: GradingWheel,
  midtones: GradingWheel,
  highlights: GradingWheel,
  global: GradingWheel,
  blending: number,
  balance: number,
) {
  return { name, grading: { ...DEFAULT_GRADING, shadows, midtones, highlights, global, blending, balance } };
}
export const GRADING_PRESETS: readonly { name: string; grading: ColorGrading }[] = [
  { name: "Neutral", grading: DEFAULT_GRADING },
  preset("Teal & gold", wheel(202, 32, -4), wheel(21, 21, 8), wheel(39, 32, 6), wheel(335, 6, 0), 58, 14),
  preset("Blue hour", wheel(235, 48, -8), wheel(219, 50, 4), wheel(190, 25, -5), wheel(225, 16, -8), 64, -15),
  preset("Amber", wheel(12, 35, 4), wheel(31, 39, 7), wheel(52, 41, 6), wheel(36, 12, 1), 68, 24),
  preset("Rose dusk", wheel(272, 43, 3), wheel(342, 34, 10), wheel(23, 32, 4), wheel(328, 9, 4), 73, -14),
  preset("Evergreen", wheel(164, 65, -11), wheel(162, 26, -5), wheel(66, 29, 4), wheel(134, 9, -5), 44, 4),
];
