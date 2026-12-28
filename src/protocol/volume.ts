// Volume: how loud a sound plays, and how it fades at its ends. One definition
// for the card that plays it and whatever writes it to a file.
import { type Media, type MediaStep, mediaAfter } from "./mediaValue.ts";

export const VOLUME_NODE_TYPE = "volume";
export const VOLUME_STEP = "volume";

export interface VolumeSettings {
  /** In decibels, 0 leaving the sound as it is. */
  gain: number;
  /** How long the start takes to reach that, and the end to fall from it, in
   * seconds. */
  fadeIn: number;
  fadeOut: number;
}

/** Each setting by the config key a node keeps it under, with the numbers it
 * takes and how a step writes it. */
export const VOLUME_SETTINGS = {
  gain: { min: -60, max: 24, written: "gain", unit: "dB" },
  fadeIn: { min: 0, max: 30, written: "fade-in", unit: "s" },
  fadeOut: { min: 0, max: 30, written: "fade-out", unit: "s" },
} as const satisfies Record<keyof VolumeSettings, { min: number; max: number; written: string; unit: string }>;

export const VOLUME_KEYS = Object.keys(VOLUME_SETTINGS) as (keyof VolumeSettings)[];

/** A node's settings, one it doesn't hold as 0, or the key of one this version
 * can't read and why. */
export function volumeSettings(
  config: Readonly<Record<string, unknown>>,
): VolumeSettings | { field: string; message: string } {
  const settings: VolumeSettings = { gain: 0, fadeIn: 0, fadeOut: 0 };
  for (const key of VOLUME_KEYS) {
    const written = config[key];
    if (written === undefined || written === "") continue;
    const { min, max } = VOLUME_SETTINGS[key];
    const value = typeof written === "string" && /^-?\d+(\.\d+)?$/.test(written) ? Number(written) : Number.NaN;
    if (!(value >= min && value <= max)) {
      const message = `"${key}" holds ${JSON.stringify(written)}; it holds a number from ${min} to ${max} written as text.`;
      return { field: key, message };
    }
    // Finer than anyone hears, and never so fine that it is written with an
    // exponent.
    settings[key] = Math.round(value * 1000) / 1000;
  }
  return settings;
}

const volumeText = (settings: VolumeSettings): string =>
  VOLUME_KEYS.flatMap((key) => {
    const { written, unit } = VOLUME_SETTINGS[key];
    return settings[key] === 0 ? [] : [`${written}(${settings[key]}${unit})`];
  }).join(" ");

/** `media` at another volume, or as it came where that changes nothing. */
export function changeVolume(media: Media, settings: VolumeSettings): Media {
  const text = volumeText(settings);
  return text ? mediaAfter(VOLUME_STEP, text, [media]) : media;
}

/** What a step does to the sound, or undefined for one that isn't a volume or
 * that this version can't read. */
export function volumeOf({ step, settings, of }: MediaStep): VolumeSettings | undefined {
  if (step !== VOLUME_STEP || of.length !== 1) return undefined;
  const config: Record<string, string> = {};
  for (const [, name, value] of settings.matchAll(/([a-z-]+)\((-?[\d.]+)[a-zA-Z]+\)/g)) {
    const key = VOLUME_KEYS.find((each) => VOLUME_SETTINGS[each].written === name);
    if (key) config[key] = value;
  }
  const read = volumeSettings(config);
  return "message" in read || volumeText(read) !== settings || settings === "" ? undefined : read;
}

/** What a volume multiplies the sound by at `time`, in a sound `duration`
 * seconds long. Each fade is a straight line, and where the two meet they
 * multiply. */
export function volumeAt({ gain, fadeIn, fadeOut }: VolumeSettings, time: number, duration: number): number {
  const reached = (since: number, length: number) => (length > 0 ? Math.min(1, Math.max(0, since / length)) : 1);
  return 10 ** (gain / 20) * reached(time, fadeIn) * reached(duration - time, fadeOut);
}
