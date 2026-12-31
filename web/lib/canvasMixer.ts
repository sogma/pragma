// Channel mixer's settings: a segment for each color channel, what that one is
// mixed from on sliders, and the switch that makes one gray of all three.
import {
  type ChannelMixer,
  DEFAULT_MIXES,
  MIX_LIMITS,
  type MixerOutput,
  withMix,
} from "../../src/protocol/channelMixer.ts";
import { createCurveChannels } from "./canvasCurves.ts";
import { MIXER_OUTPUT_NAMES, MIXER_SOURCES } from "./canvasLayerFields.ts";
import { el } from "./dom.ts";
import { createSliderRow } from "./sliderRow.ts";
import { createSwitch } from "./toggleRow.ts";

const CHANNELS = ["r", "g", "b"] as const;

export function createMixerEditor(options: {
  preview(mixer: ChannelMixer): void;
  change(mixer: ChannelMixer): void;
  cancel(): void;
}) {
  let editable = false;
  let mixer: ChannelMixer = {};
  let channel: (typeof CHANNELS)[number] = "r";
  const output = (): MixerOutput => (mixer.gray ? "gray" : channel);
  const mixOf = (key: MixerOutput) => mixer[key] ?? DEFAULT_MIXES[key];

  const element = el("div", "canvas-sliders");
  const channels = createCurveChannels("Output channel", CHANNELS, (value) => {
    channel = value;
    draw();
  });
  for (const each of CHANNELS) channels.setTooltip(each, `${MIXER_OUTPUT_NAMES[each]} output`);
  channels.resetAll.addEventListener("click", () => options.change({}));

  const rows = MIXER_SOURCES.map(({ label, track }, source) => {
    const mixed = (value: number) => {
      const mix: [number, number, number, number] = [...mixOf(output())];
      mix[source] = value;
      return withMix(mixer, output(), mix);
    };
    return createSliderRow({
      label,
      filled: true,
      ...MIX_LIMITS,
      reset: () => DEFAULT_MIXES[output()][source],
      track,
      preview: (value) => options.preview(mixed(value)),
      change: (value) => options.change(mixed(value)),
      cancel: options.cancel,
    });
  });

  const monochrome = createSwitch("Monochrome", false, (on) =>
    options.change(withMix(mixer, "gray", on ? DEFAULT_MIXES.gray : undefined)),
  );
  const switched = el("div", "canvas-mixer-monochrome");
  switched.append(el("span", "", "Monochrome"), monochrome);
  element.append(channels.element, ...rows.map((row) => row.element), switched);

  function draw(): void {
    const gray = mixer.gray !== undefined;
    channels.show(gray ? undefined : channel, (key) => mixer[key] !== undefined, editable);
    channels.setDisabled(gray);
    channels.resetAll.disabled = !editable || Object.keys(mixer).length === 0;
    rows.forEach((row, source) => {
      row.show(mixOf(output())[source]);
      row.setDisabled(!editable);
    });
    monochrome.setAttribute("aria-checked", String(gray));
    monochrome.disabled = !editable;
  }

  return {
    element,
    show(next: ChannelMixer, canEdit: boolean) {
      mixer = next;
      editable = canEdit;
      draw();
    },
  };
}
