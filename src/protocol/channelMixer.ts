import { parseChannels } from "./curves.ts";

/** A channel made of the red, green and blue it is given and a constant, each
 * in whole percent. */
export type ChannelMix = readonly [red: number, green: number, blue: number, constant: number];
const MIXER_CHANNELS = ["r", "g", "b"] as const;
export const MIXER_OUTPUTS = [...MIXER_CHANNELS, "gray"] as const;
export type MixerOutput = (typeof MIXER_OUTPUTS)[number];
/** A channel left out stays as it is. With a `gray`, all three take its mix,
 * and their own are kept unused. */
export type ChannelMixer = Partial<Record<MixerOutput, ChannelMix>>;

/** The ends of each percentage. */
export const MIX_LIMITS = { min: -200, max: 200 } as const;

/** Each channel as it is given, and the gray a new one starts from, weighed
 * by how bright each color looks. */
export const DEFAULT_MIXES: Readonly<Record<MixerOutput, ChannelMix>> = {
  r: [100, 0, 0, 0],
  g: [0, 100, 0, 0],
  b: [0, 0, 100, 0],
  gray: [21, 72, 7, 0],
};

/** The mixer with one output's mix set, or taken out without a `mix`. */
export function withMix(mixer: ChannelMixer, output: MixerOutput, mix: ChannelMix | undefined): ChannelMixer {
  return plainMixer({ ...mixer, [output]: mix });
}

// Without the channels that stay as they are. A gray always changes them.
function plainMixer(mixer: ChannelMixer): ChannelMixer {
  const kept = MIXER_OUTPUTS.filter((output) => {
    const mix = mixer[output];
    return mix && (output === "gray" || mix.some((share, from) => share !== DEFAULT_MIXES[output][from]));
  });
  return Object.fromEntries(kept.map((output) => [output, mixer[output]]));
}

/** Whether every channel stays as it is. */
export function isDefaultMixer(mixer: ChannelMixer): boolean {
  return Object.keys(plainMixer(mixer)).length === 0;
}

const MIX = /^(-?\d+)\s+(-?\d+)\s+(-?\d+)\s+(-?\d+)$/;

export function parseMixer(value: string): ChannelMixer | undefined {
  const mixer = parseChannels(value, MIXER_OUTPUTS, (settings): ChannelMix | undefined => {
    const found = MIX.exec(settings);
    if (!found) return undefined;
    // Adding 0 reads "-0" as 0, so it writes back as 0.
    const [red, green, blue, constant] = found.slice(1).map((share) => Number(share) + 0);
    const mix = [red, green, blue, constant] as const;
    return mix.every((share) => share >= MIX_LIMITS.min && share <= MIX_LIMITS.max) ? mix : undefined;
  });
  return mixer && plainMixer(mixer);
}

export function formatMixer(mixer: ChannelMixer): string {
  const parts = Object.entries(plainMixer(mixer)).map(([output, mix]) => `${output}(${mix.join(" ")})`);
  return parts.join(" ") || `r(${DEFAULT_MIXES.r.join(" ")})`;
}

/** The mixer as a color matrix: a row a channel, the constant last. */
export function mixerMatrix(mixer: ChannelMixer): number[][] {
  return MIXER_CHANNELS.map((channel) =>
    (mixer.gray ?? mixer[channel] ?? DEFAULT_MIXES[channel]).map((share) => share / 100),
  );
}
