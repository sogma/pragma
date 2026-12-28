// A Volume node's card: its sound or its clip, heard as the node leaves it,
// over the gain and the fades. As an adjustment's does, it keeps what it was
// last given, so a slider being dragged is heard at once.
import type { Media } from "../../src/protocol/mediaValue.ts";
import type { FlowNodeInstance } from "../../src/protocol/types.ts";
import {
  changeVolume,
  VOLUME_KEYS,
  VOLUME_SETTINGS,
  type VolumeSettings,
  volumeSettings,
} from "../../src/protocol/volume.ts";
import { el } from "../lib/dom.ts";
import { createSliderRow } from "../lib/sliderRow.ts";
import { createCardMedia, type MediaCard } from "./cardMedia.ts";

export interface VolumeCardDeps {
  editable: boolean;
  persistGraph(): void;
  /** What the card gives may have changed with no refresh, for the cards
   * after it. */
  redrawn(): void;
  layoutChanged(): void;
}

const LABELS: Record<keyof VolumeSettings, string> = { gain: "Gain", fadeIn: "Fade in", fadeOut: "Fade out" };

export function createVolumeCard(node: FlowNodeInstance, deps: VolumeCardDeps): MediaCard {
  const read = volumeSettings(node.config);
  let settings = "message" in read ? undefined : read;
  // A slider being dragged, shown and not kept.
  let tried: VolumeSettings | undefined;
  let received: Media | undefined;

  const wrap = el("div", "flow-adjustment");
  const shown = createCardMedia();
  const panel = el("div", "canvas-layer-settings-body adjustment nodrag");
  wrap.append(shown.el, shown.problem, panel);

  function gives(): Media | undefined {
    const now = tried ?? settings;
    return received && now && changeVolume(received, now);
  }

  function redraw(): void {
    shown.show(gives());
    deps.redrawn();
  }

  const rows = VOLUME_KEYS.map((key) => {
    const { min, max, unit } = VOLUME_SETTINGS[key];
    const attempt = (value?: number) => {
      tried = settings && value !== undefined ? { ...settings, [key]: value } : undefined;
      redraw();
    };
    const row = createSliderRow({
      label: LABELS[key],
      min,
      max,
      reset: 0,
      step: 0.1,
      unit: ` ${unit}`,
      preview: attempt,
      change(value) {
        if (!settings) return;
        settings = { ...settings, [key]: value };
        node.config[key] = String(value);
        attempt();
        deps.persistGraph();
      },
      cancel: attempt,
    });
    row.show(settings?.[key] ?? 0);
    row.setDisabled(!deps.editable || !settings);
    return row.element;
  });
  panel.append(...rows);

  // What is shown coming or going changes the card's height.
  const sizes = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(() => deps.layoutChanged());
  sizes?.observe(wrap);

  function receive(media: Media | undefined): void {
    received = media;
    shown.show(gives());
  }

  return {
    el: wrap,
    receive,
    received: () => received,
    gives,
    goOnFrom(before) {
      const media = before.received();
      if (!media) return;
      shown.goOnFrom(before.media);
      receive(media);
    },
    media: shown,
    dispose() {
      shown.dispose();
      sizes?.disconnect();
    },
  };
}
