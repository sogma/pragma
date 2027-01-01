// An adjustment node's card: the settings a canvas shows for the same
// adjustment, over its picture or its clip, drawn live. It keeps what it was
// last given, so a setting being dragged is drawn at once, before any refresh.
import {
  ADJUST_KEY,
  ADJUSTMENT_NODES,
  type AdjustmentNodeType,
  adjustmentLook,
  lutPathOf,
} from "../../src/protocol/adjustmentNodes.ts";
import { type AdjustmentLayerLook, adjustValue, lookFilter } from "../../src/protocol/canvasFile.ts";
import { isBuiltInLook } from "../../src/protocol/looks.ts";
import { adjustMedia, throughLutFile } from "../../src/protocol/mediaSteps.ts";
import { fileMedia, isMediaStep, type Media } from "../../src/protocol/mediaValue.ts";
import { formatDeclaredPath, formatRootedPath } from "../../src/protocol/rootedPath.ts";
import type { FlowNodeInstance } from "../../src/protocol/types.ts";
import {
  type AdjustmentFields,
  canvasField,
  createAdjustmentFields,
  type LookChange,
} from "../lib/adjustmentFields.ts";
import type { GradingPresets } from "../lib/canvasGrading.ts";
import { el } from "../lib/dom.ts";
import { samplePixels } from "../lib/lutStage.ts";
import type { PickerMenus } from "../lib/picker.ts";
import { createLutPicker } from "../services/lutPicker.ts";
import { cardPreview, createCardMedia, type MediaCard } from "./cardMedia.ts";
import { livePicture } from "./livePictures.ts";
import type { LutFilePicker, PickerDeps } from "./pickers.ts";

export interface AdjustmentCardDeps {
  contextMenu: PickerMenus;
  gradingPresets: GradingPresets;
  previewResult: PickerDeps["previewResult"];
  editable: boolean;
  persistGraph(): void;
  /** What the card gives may have changed with no refresh, for the cards
   * after it. */
  redrawn(): void;
  layoutChanged(): void;
  /** A LUT node's file, and where to hand it once it has been read. */
  lutFile(found: (file: Media | undefined) => void): LutFilePicker;
}

export function createAdjustmentCard(
  node: FlowNodeInstance,
  type: AdjustmentNodeType,
  deps: AdjustmentCardDeps,
): MediaCard {
  const filter = ADJUSTMENT_NODES[type];
  let look = adjustmentLook(type, node.config);
  // Shown and not kept: a slider being dragged, a look or a LUT file pointed at.
  let tried: AdjustmentLayerLook | Media | undefined;
  let mask: SVGSVGElement | undefined;
  let received: Media | undefined;
  let file: Media | undefined;

  const wrap = el("div", "flow-adjustment");
  const shown = createCardMedia({ preview: cardPreview(node, deps.previewResult) });
  const settings = el("div", "canvas-layer-settings-body adjustment nodrag");
  wrap.append(settings, shown.el, shown.problem);

  // Nothing while its LUT file is still to be read.
  function gives(): Media | undefined {
    const change = tried ?? (lutPathOf(type, node.config) ? file : look);
    if (!received || !change) return undefined;
    return "filter" in change ? adjustMedia(received, change) : throughLutFile(received, change);
  }

  function draw(): void {
    const media = mask ? received : gives();
    // With a LUT file still to be read, the last picture stays.
    if (media || !received) shown.show(media);
  }

  function redraw(): void {
    draw();
    deps.redrawn();
  }

  const changed = (change: LookChange) => look && ({ ...look, ...change } as AdjustmentLayerLook);

  function attempt(next: typeof tried): void {
    // A range mask describes the input. Keep it on this card only, so it
    // never becomes a step in a picture passed along a wire.
    if (mask) {
      mask.remove();
      mask = undefined;
      shown.canvas.style.removeProperty("filter");
      if (!next) {
        draw();
        return;
      }
    }
    if (next && "filter" in next && next.filter === "color-grading" && next.grading.preview) {
      const drawn = lookFilter(next);
      if (!drawn) return;
      mask = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      mask.style.display = "none";
      mask.innerHTML = drawn.html;
      wrap.append(mask);
      shown.canvas.style.filter = `url(#${drawn.id})`;
      draw();
      return;
    }
    tried = next;
    redraw();
  }

  function keep(change: LookChange): void {
    if (!look) return;
    tried = undefined;
    look = { ...look, ...change } as AdjustmentLayerLook;
    node.config[ADJUST_KEY] = adjustValue([look]);
    show();
    redraw();
    deps.persistGraph();
  }

  let show = () => {};
  let fields: AdjustmentFields | undefined;
  let chip: LutFilePicker | undefined;
  if (filter === "lut") {
    const files = deps.lutFile((read) => {
      file = read;
      look = adjustmentLook(type, node.config);
      show();
      redraw();
    });
    files.addDropArea(shown.el);
    const picker = createLutPicker(deps.contextMenu, {
      get lut() {
        const at = files.file();
        if (at) return formatRootedPath(at);
        return lutPathOf(type, node.config) || (look?.filter === "lut" ? look.lut : "");
      },
      get missing() {
        return files.missing();
      },
      get clearOf() {
        return wrap.closest<HTMLElement>(".flow-node") ?? wrap;
      },
      written: (row) => row.path,
      preview: (lut) => attempt(lut === "" || isBuiltInLook(lut) ? changed({ lut }) : files.pointed(lut)),
      cancel: () => attempt(undefined),
      pick(row) {
        if (row && !isBuiltInLook(row.path)) return files.pick(row.path);
        if (lutPathOf(type, node.config)) files.clear();
        keep({ lut: row?.path ?? "" });
      },
    });
    show = () => {
      picker.element.disabled = !deps.editable || !look;
      picker.show();
    };
    chip = files;
    settings.append(files.chip, canvasField("LUT", picker.element));
  } else if (look) {
    const panel = createAdjustmentFields(filter, {
      contextMenu: deps.contextMenu,
      gradingPresets: deps.gradingPresets,
      preview: (change) => attempt(changed(change)),
      change: keep,
      cancel: () => attempt(undefined),
    });
    show = () => {
      if (look) panel.show(look, deps.editable);
    };
    fields = panel;
    settings.append(panel.element);
  }
  show();

  // Levels draws its histogram from the picture the node is given.
  const sampled =
    filter === "levels" && fields ? livePicture(() => fields?.sample?.(samplePixels(sampled?.el))) : undefined;
  sampled?.el.classList.add("canvas-levels-sample");

  // The file a run read, which may have changed since the card read it. What
  // came of a file the node no longer names says nothing of the one it does.
  function lutFileOf(gave: Media): Media | undefined {
    const step = gave.parts[gave.id];
    const at = chip?.file();
    const named = at && formatDeclaredPath(at);
    const read = isMediaStep(step) && gave.files.find(({ id, path }) => id === step.of[1] && path === named);
    return read ? fileMedia(read.path, read.id, "text/plain") : undefined;
  }

  // The picture coming or going and Film's sections folding both change the
  // card's height.
  const sizes = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(() => deps.layoutChanged());
  sizes?.observe(wrap);

  function receive(media: Media | undefined, gave?: Media): void {
    received = media;
    if (gave) file = lutFileOf(gave) ?? file;
    // Nothing given can mean the file is gone, which its chip then says.
    if (!media) chip?.check();
    draw();
    if (!sampled) return;
    sampled.show(media);
    if (!media) sampled.el.remove();
    else if (!sampled.el.parentNode) fields?.element.append(sampled.el);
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
      if (before.sampled) fields?.sample?.(samplePixels(before.sampled));
      receive(media);
    },
    media: shown,
    sampled: sampled?.el,
    dispose() {
      shown.dispose();
      sizes?.disconnect();
      fields?.dispose?.();
    },
  };
}
