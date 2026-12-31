// Channel mixer's settings: the switch that makes one gray of all three color
// channels, a segment for each channel, and what the one shown is mixed from on
// sliders, with the total of its red, green and blue.
import {
  type ChannelMix,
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
  const mixOf = (key: MixerOutput, from = mixer): ChannelMix => from[key] ?? DEFAULT_MIXES[key];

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
      preview(value) {
        const next = mixed(value);
        showTotal(next);
        options.preview(next);
      },
      change: (value) => options.change(mixed(value)),
      cancel() {
        showTotal(mixer);
        options.cancel();
      },
    });
  });

  const monochrome = createSwitch("Monochrome", false, (on) =>
    options.change(withMix(mixer, "gray", on ? DEFAULT_MIXES.gray : undefined)),
  );
  const switched = el("div", "canvas-mixer-monochrome");
  switched.append(el("span", "", "Monochrome"), monochrome);

  const total = el("div", "canvas-mixer-total");
  total.dataset.tooltip = "100% keeps the brightness";
  const sum = el("span");
  total.append(el("span", "", "Total"), sum);

  const [red, green, blue, constant] = rows.map((row) => row.element);
  element.append(switched, channels.element, red, green, blue, total, constant);

  // The constant isn't a share of the picture, so it stays out of the total.
  function showTotal(from: ChannelMixer): void {
    const [red, green, blue] = mixOf(output(), from);
    const percent = red + green + blue;
    sum.textContent = `${percent < 0 ? `\u2212${-percent}` : percent}%`;
  }

  function draw(): void {
    const gray = mixer.gray !== undefined;
    channels.show(gray ? undefined : channel, (key) => mixer[key] !== undefined, editable);
    channels.setDisabled(gray);
    channels.resetAll.disabled = !editable || Object.keys(mixer).length === 0;
    rows.forEach((row, source) => {
      row.show(mixOf(output())[source]);
      row.setDisabled(!editable);
    });
    showTotal(mixer);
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
