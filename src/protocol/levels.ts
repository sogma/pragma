import {
  CURVE_CHANNELS,
  type CurveChannel,
  type CurveTables,
  channelTables,
  parseChannels,
  roundSamples,
} from "./curves.ts";

export interface LevelSettings {
  black: number;
  gamma: number;
  white: number;
  outBlack: number;
  outWhite: number;
}

export type Levels = Partial<Record<CurveChannel, LevelSettings>>;
export const MIN_GAMMA = 0.1;
export const MAX_GAMMA = 9.99;
export const DEFAULT_LEVELS: LevelSettings = { black: 0, gamma: 1, white: 255, outBlack: 0, outWhite: 255 };

export function isDefaultLevels({ black, gamma, white, outBlack, outWhite }: LevelSettings): boolean {
  return black === 0 && gamma === 1 && white === 255 && outBlack === 0 && outWhite === 255;
}

export function parseLevels(value: string): Levels | undefined {
  return parseChannels(value, CURVE_CHANNELS, (settings) => {
    const match = /^(\d+)\s+(\d+(?:\.\d{0,2})?|\.\d{1,2})\s+(\d+)\s+(\d+)\s+(\d+)$/.exec(settings);
    if (!match) return undefined;
    const [black, gamma, white, outBlack, outWhite] = match.slice(1).map(Number);
    if (black >= white || white > 255 || outBlack > 255 || outWhite > 255) return undefined;
    if (gamma < MIN_GAMMA || gamma > MAX_GAMMA) return undefined;
    return { black, gamma, white, outBlack, outWhite };
  });
}

export function formatLevels(levels: Levels): string {
  const parts: string[] = [];
  for (const channel of CURVE_CHANNELS) {
    const settings = levels[channel];
    if (!settings || isDefaultLevels(settings)) continue;
    const { black, gamma, white, outBlack, outWhite } = settings;
    parts.push(`${channel}(${black} ${gamma} ${white} ${outBlack} ${outWhite})`);
  }
  return parts.join(" ") || "rgb(0 1 255 0 255)";
}

/** The output at each whole input. */
export function levelSamples({ black, gamma, white, outBlack, outWhite }: LevelSettings): Float64Array {
  const samples = new Float64Array(256);
  samples.fill(outBlack, 0, black);
  for (let x = black; x < white; x++) {
    const t = (x - black) / (white - black);
    samples[x] = outBlack + (outWhite - outBlack) * t ** (1 / gamma);
  }
  return samples.fill(outWhite, white);
}

export function levelTables(levels: Levels): CurveTables {
  return channelTables(levels, DEFAULT_LEVELS, (settings) => roundSamples(levelSamples(settings)));
}
