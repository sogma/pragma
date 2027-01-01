// What a change does to a canvas, in the words its settings use: each value
// that differs, as it was and as it is.
import { extrusionOf, type LayerExtrusion } from "../../src/protocol/canvasExtrusion.ts";
import type {
  AdjustmentLook,
  CanvasGroup,
  CanvasImageLayer,
  CanvasLayer,
  CanvasTextLayer,
} from "../../src/protocol/canvasFile.ts";
import { FILM_EMULSIONS, FILM_SCALE, type LayerFilm } from "../../src/protocol/canvasFilm.ts";
import type { GradientStop, LayerGradient } from "../../src/protocol/canvasGradient.ts";
import type { ArrowheadName, LineStyle } from "../../src/protocol/canvasLine.ts";
import type { LayerMask } from "../../src/protocol/canvasMask.ts";
import type { CanvasContent, CanvasField } from "../../src/protocol/canvasMerge.ts";
import {
  DEFAULT_LIGHT,
  type GroundShadow,
  type ObjectLight,
  type ObjectView,
  type OwnLight,
} from "../../src/protocol/canvasObject.ts";
import { parsePath } from "../../src/protocol/canvasPath.ts";
import type { CornerRadii } from "../../src/protocol/canvasShape.ts";
import { type ChannelMixer, DEFAULT_MIXES, MIXER_OUTPUTS } from "../../src/protocol/channelMixer.ts";
import { type ColorGrading, GRADING_RANGES } from "../../src/protocol/colorGrading.ts";
import { basenameOf } from "../../src/protocol/rootedPath.ts";
import { REGULAR_WEIGHT } from "../../src/protocol/textWeight.ts";
import type { MetadataEntry } from "../../src/protocol/types.ts";
import { blendName } from "../core/canvasLayerTree.ts";
import { shortValue } from "../editProposal.ts";
import { EFFECT_NAMES, EFFECT_ORDER, effectOf } from "./canvasEffects.ts";
import type { Stops } from "./canvasGradient.ts";
import {
  ARROWHEAD_NAMES,
  LINE_STYLE_NAMES,
  type LookKind,
  lookItem,
  MIXER_OUTPUT_NAMES,
  MIXER_SOURCES,
  type NumberSetting,
  SETUP_NAMES,
  SHAPE_FIELDS,
  SLIDERS,
} from "./canvasLayerFields.ts";
import { arrowheadsOf, endsOf, isLine, type LineLayer } from "./canvasLine.ts";
import { thickenWords } from "./canvasWeight.ts";
import { lookLabel } from "./videoLut.ts";

/** A value that differs: `from` is left out where only `to` says it, as in
 * "Added". */
export interface SaidChange {
  label: string;
  from?: string;
  to: string;
  /** What the change would have set, and the user's own stayed. */
  kept?: true;
}

/** What the words need that the layer alone doesn't say. */
export interface LayerFacts {
  /** The size its image has of its own, once known. */
  ownSize(layer: CanvasImageLayer): { width: number; height: number } | undefined;
  fontName(layer: CanvasTextLayer): string;
  /** What its font calls the weight the layer is drawn in. */
  weightName(layer: CanvasTextLayer): string;
  isIsolated(group: CanvasGroup): boolean;
}

type Values = Record<string, unknown>;
const valuesOf = (of: object | undefined): Values => (of ?? {}) as Values;

const number = (n: number): string => String(Number(n.toFixed(2)));
const unit =
  (mark: string) =>
  (value: unknown): string =>
    `${number(Number(value))}${mark}`;
const capital = (value: string): string => value[0].toUpperCase() + value.slice(1);
const word = (value: unknown): string => capital(String(value).replaceAll("-", " "));
const color = (value: unknown): string => (value === undefined || value === "none" ? "None" : String(value));
const share = (value: unknown): string => `${Math.round(Number(value ?? 1) * 100)}%`;
const named = (field: string): string => capital(field.replace(/[A-Z]/g, (letter) => ` ${letter.toLowerCase()}`));
const alike = (left: unknown, right: unknown): boolean => JSON.stringify(left) === JSON.stringify(right);

// Both ends of a change, or nothing where they read the same.
const between = (label: string, from: string, to: string): SaidChange[] => (from === to ? [] : [{ label, from, to }]);

function came(label: string, was: unknown, now: unknown): SaidChange[] {
  if (alike(was, now)) return [];
  return [{ label, to: was === undefined ? "Added" : now === undefined ? "Removed" : "Changed" }];
}

const switched = (label: string, was: object, now: object): SaidChange[] =>
  between(label, valuesOf(was).hidden ? "Off" : "On", valuesOf(now).hidden ? "Off" : "On");

// ---- Looks and effects ----

function gradingWords(grade: ColorGrading): Record<string, string> {
  const words: Record<string, string> = {};
  for (const range of GRADING_RANGES) {
    const wheel = grade[range];
    words[`${range} hue`] = `${wheel.hue}°`;
    words[`${range} tint strength`] = `${wheel.strength}%`;
    words[`${range} saturation`] = `${wheel.saturation}%`;
    words[`${range} luminance`] = String(wheel.luminance);
  }
  return {
    ...words,
    blending: `${grade.blending}%`,
    balance: String(grade.balance),
    temperature: String(grade.temperature),
    tint: String(grade.tint),
    "hue rotation": `${grade.rotation}°`,
    contrast: String(grade.contrast),
    pivot: String(grade.pivot),
    "midtone detail": String(grade.detail),
    "black offset": String(grade.black),
  };
}

function filmWords(film: LayerFilm): Record<string, string> {
  const scale = FILM_SCALE[film.format];
  const radius = (value: number) => `${Math.round(value * scale + 1e-9)} px`;
  const enabled = (off?: boolean) => (off ? "Off" : "On");
  return {
    emulsion: FILM_EMULSIONS[film.emulsion].name,
    format: `${film.format} mm`,
    softness: enabled(film.softnessOff),
    "softness amount": `${film.softness}%`,
    grain: enabled(film.grainOff),
    "grain amount": `${film.grain}%`,
    "grain size": `${Math.round(film.size * scale * 10 + 1e-9) / 10}×`,
    "grain roughness": `${film.roughness}%`,
    "grain chroma": `${film.chroma}%`,
    "grain seed": String(film.seed),
    halation: enabled(film.halationOff),
    "halation amount": `${film.halation}%`,
    "halation radius": radius(film.radius),
    "halation threshold": `${film.threshold}%`,
    "halation tint": film.tint,
    bloom: enabled(film.bloomOff),
    "bloom amount": `${film.bloom}%`,
    "bloom radius": radius(film.bloomRadius),
    "bloom threshold": `${film.bloomThreshold}%`,
  };
}

const mixerWords = (mixer: ChannelMixer): Record<string, string> => ({
  monochrome: mixer.gray ? "On" : "Off",
  ...Object.fromEntries(
    MIXER_OUTPUTS.flatMap((output) =>
      MIXER_SOURCES.map(({ label }, source) => [
        `${MIXER_OUTPUT_NAMES[output]} ${label === "Constant" ? "" : "from "}${label}`.toLowerCase(),
        `${(mixer[output] ?? DEFAULT_MIXES[output])[source]}%`,
      ]),
    ),
  ),
});

// The values of one look, or that it changed where they have no short words.
function sayLook(was: AdjustmentLook, now: AdjustmentLook, own: boolean): SaidChange[] {
  const { label } = lookItem(now.filter);
  const each = (before: Record<string, string>, after: Record<string, string>) =>
    Object.entries(after).flatMap(([key, value]) =>
      between(own ? `${label} ${key}` : capital(key), before[key], value),
    );
  if (now.filter === "film" && was.filter === "film") return each(filmWords(was.film), filmWords(now.film));
  if (now.filter === "color-grading" && was.filter === "color-grading") {
    return each(gradingWords(was.grading), gradingWords(now.grading));
  }
  if (now.filter === "channel-mixer" && was.filter === "channel-mixer") {
    return each(mixerWords(was.mixer), mixerWords(now.mixer));
  }
  if (now.filter === "brightness-contrast" || now.filter === "hue-saturation" || now.filter === "vignette") {
    const [from, to] = [was, now].map((look) =>
      valuesOf(now.filter === "vignette" ? (valuesOf(look).vignette as object) : look),
    );
    const sliders = SLIDERS[now.filter].flatMap((slider) => {
      const say = (value: unknown) => unit(slider.unit)(value ?? slider.neutral);
      const what = own && now.filter === "vignette" ? `${label} ${slider.label.toLowerCase()}` : slider.label;
      return between(what, say(from[slider.key]), say(to[slider.key]));
    });
    return now.filter === "vignette"
      ? [...between(own ? "Vignette color" : "Color", color(from.color), color(to.color)), ...sliders]
      : sliders;
  }
  if ("amount" in now && "amount" in was) return between(own ? label : "Amount", `${was.amount}%`, `${now.amount}%`);
  if (now.filter === "solid-color" && was.filter === "solid-color") {
    return between(label, was.color, now.color);
  }
  if (now.filter === "lut" && was.filter === "lut") {
    return between(label, was.lut ? lookLabel(was.lut) : "None", now.lut ? lookLabel(now.lut) : "None");
  }
  const { hidden: _was, ...before } = valuesOf(was);
  const { hidden: _now, ...after } = valuesOf(now);
  return came(label, before, after);
}

function sayAdjustments(was: CanvasLayer, now: CanvasLayer): SaidChange[] {
  const [before, after] = [was, now].map((layer) => ("adjustments" in layer && layer.adjustments) || []);
  const kinds = [...new Set<LookKind>([...after, ...before].map(({ filter }) => filter))];
  const said = kinds.flatMap((kind) => {
    const [from, to] = [before, after].map((looks) => looks.find(({ filter }) => filter === kind));
    const { label } = lookItem(kind);
    if (!from || !to) return came(label, from, to);
    return [...switched(label, from, to), ...sayLook(from, to, true)];
  });
  return said.length || alike(before, after) ? said : [{ label: "Adjustments", to: "Reordered" }];
}

const EFFECT_WORDS: Record<string, (value: unknown) => string> = {
  color,
  opacity: share,
  spread: unit("%"),
  angle: unit("°"),
  edges: word,
  position: word,
  blend: (value) => blendName(value as Parameters<typeof blendName>[0]),
};

// Its snapshot, and the box and the mark that go with it, are no values a user
// set.
const extrusionWords = (of: LayerExtrusion): Record<string, string> => ({
  depth: `${of.depth} px`,
  "depth color": color(of.depthColor),
  bevel: `${of.bevel} px`,
  "bevel's shape": word(of.edge),
  "bevel color": color(of.bevelColor),
  shine: `${of.shine}%`,
  view: viewWords(of.view),
  light: of.unlit ? "Off" : ownLightWords(of.light),
  "ground shadow": shadowWords(of.groundShadow),
});

function sayExtrusion(was: LayerExtrusion | undefined, now: LayerExtrusion | undefined): SaidChange[] {
  const label = EFFECT_NAMES.extrusion;
  if (!was || !now) return came(label, was, now);
  const before = extrusionWords(was);
  return [
    ...switched(label, was, now),
    ...Object.entries(extrusionWords(now)).flatMap(([key, after]) => between(`${label} ${key}`, before[key], after)),
  ];
}

function sayEffects(was: CanvasLayer, now: CanvasLayer, keys: readonly string[]): SaidChange[] {
  return EFFECT_ORDER.filter((key) => keys.includes(key)).flatMap((key) => {
    if (key === "extrusion") return sayExtrusion(extrusionOf(was), extrusionOf(now));
    const [from, to] = [was, now].map((layer) => effectOf(layer, key));
    const label = EFFECT_NAMES[key];
    if (!from || !to) return came(label, from, to);
    const [before, after] = [valuesOf(from), valuesOf(to)];
    const fields = [...new Set([...Object.keys(after), ...Object.keys(before)])].filter((field) => field !== "hidden");
    return [
      ...switched(label, from, to),
      ...fields.flatMap((field) => {
        const say = EFFECT_WORDS[field] ?? unit(" px");
        return between(`${label} ${field}`, say(before[field]), say(after[field]));
      }),
    ];
  });
}

// ---- A gradient ----

const stopWords = (stop: GradientStop | undefined): string =>
  stop ? `${stop.color} at ${stop.place}%${stop.opacity < 1 ? `, ${share(stop.opacity)} opaque` : ""}` : "None";

// Which of `more` each of `fewer` is, in order, so that the fewest values
// differ. By number alone, each stop after an added one would read as changed.
function pairStops(fewer: Stops, more: Stops): number[] {
  const pairFrom = (i: number, at: number): { differ: number; pairs: number[] } => {
    if (i === fewer.length) return { differ: 0, pairs: [] };
    const [one, other] = [fewer[i], more[at]];
    const rest = pairFrom(i + 1, at + 1);
    const differ = [one.color !== other.color, one.opacity !== other.opacity, one.place !== other.place];
    const paired = { differ: rest.differ + differ.filter(Boolean).length, pairs: [at, ...rest.pairs] };
    if (more.length - at === fewer.length - i) return paired;
    const skipped = pairFrom(i, at + 1);
    return skipped.differ < paired.differ ? skipped : paired;
  };
  return pairFrom(0, 0).pairs;
}

// How many stops a change tells value by value. Past it, the canvas shows it
// better than a list.
const STOPS_TOLD = 3;

// Numbered as in the longer list, so an added or a removed stop shares its
// number with no other.
function sayStops(was: Stops, now: Stops): SaidChange[] {
  const added = now.length >= was.length;
  const [fewer, more] = added ? [was, now] : [now, was];
  const pairs = pairStops(fewer, more);
  const said = more.map((stop, i) => {
    const pair: GradientStop | undefined = fewer[pairs.indexOf(i)];
    const [from, to] = added ? [pair, stop] : [stop, pair];
    const label = `Stop ${i + 1}`;
    if (!from || !to) return between(label, stopWords(from), stopWords(to));
    return [
      ...between(`${label} color`, from.color, to.color),
      ...between(`${label} opacity`, share(from.opacity), share(to.opacity)),
      ...between(`${label} position`, `${from.place}%`, `${to.place}%`),
    ];
  });
  const changed = said.filter((lines) => lines.length > 0).length;
  return changed > STOPS_TOLD ? [{ label: "Stops", to: `${changed} changed` }] : said.flat();
}

const gradientOf = (layer: CanvasLayer): LayerGradient | undefined =>
  layer.kind === "gradient" || layer.kind === "shape" ? layer.gradient : undefined;

function sayGradient(was: CanvasLayer, now: CanvasLayer): SaidChange[] {
  const [from, to] = [was, now].map(gradientOf);
  // A shape's plain fill, in the word its fill menu uses.
  const typed = between("Gradient", word(from?.type ?? "solid"), word(to?.type ?? "solid"));
  if (!from || !to) return typed;
  // Placed by eye: no setting shows where the line runs in numbers.
  const line: SaidChange[] = alike([from.from, from.to], [to.from, to.to])
    ? []
    : [{ label: "Gradient line", to: "Moved" }];
  return [...typed, ...line, ...sayStops(from.stops, to.stops)];
}

// No setting shows a path in numbers: whether it closes, how many points it
// has, or that they moved.
function sayPath(was: CanvasLayer, now: CanvasLayer): SaidChange[] {
  const [from, to] = [was, now].map((layer) =>
    layer.kind === "shape" && layer.path !== undefined ? parsePath(layer.path) : undefined,
  );
  if (!from || !to) return came("Path", from, to);
  const said = [
    ...between("Path", from.closed ? "Closed" : "Open", to.closed ? "Closed" : "Open"),
    ...between("Points", number(from.points.length), number(to.points.length)),
  ];
  return said.length ? said : [{ label: "Path", to: "Reshaped" }];
}

// ---- A mask ----

const BOX = ["x", "y", "width", "height", "rotation"];
const sameBox = (was: object, now: object) => BOX.every((key) => valuesOf(was)[key] === valuesOf(now)[key]);
const linkOf = ({ unlinked }: LayerMask) => (unlinked ? "Unlinked" : "Linked");

function sayMask(was: CanvasLayer, now: CanvasLayer): SaidChange[] {
  const [from, to] = [was.mask, now.mask];
  if (!from || !to) return came("Mask", from, to);
  // One that went with its layer is told by the layer's own place.
  const followed = !to.unlinked && !sameBox(was, now);
  return [
    ...switched("Mask", from, to),
    ...came("Mask picture", from.src, to.src),
    ...(followed || sameBox(from, to) ? [] : [{ label: "Mask place", to: "Moved" }]),
    ...between("Mask softness", unit(" px")(from.softness ?? 0), unit(" px")(to.softness ?? 0)),
    ...between("Mask opacity", share(from.opacity), share(to.opacity)),
    ...between("Mask link", linkOf(from), linkOf(to)),
  ];
}

// ---- A layer's own values ----

const sizeWords = (width: number, height: number): string => `${number(width)} × ${number(height)}`;

const isImage = (layer: CanvasLayer): layer is CanvasImageLayer => layer.kind === undefined || layer.kind === "image";

// How much of its own size an image draws at, in percent of each side.
function scaleOf(layer: CanvasImageLayer, facts: LayerFacts): readonly [number, number] | undefined {
  if (layer.replacementFit) return [layer.scaleX ?? 100, layer.scaleY ?? 100];
  if (layer.width === undefined || layer.height === undefined) return [100, 100];
  const own = facts.ownSize(layer);
  return own?.width && own.height ? [(layer.width * 100) / own.width, (layer.height * 100) / own.height] : undefined;
}

function sayImageSize(was: CanvasImageLayer, now: CanvasImageLayer, facts: LayerFacts): SaidChange[] {
  const [before, after] = [scaleOf(was, facts), scaleOf(now, facts)];
  // A side stretched past the other's share has no one scale to say.
  const even = [before, after].every((scale) => scale && Math.abs(scale[0] - scale[1]) < 1);
  if (before && after && even) return between("Scale", `${Math.round(before[0])}%`, `${Math.round(after[0])}%`);
  const say = (layer: CanvasImageLayer, scale: readonly [number, number] | undefined) =>
    layer.replacementFit && scale
      ? `${Math.round(scale[0])} × ${Math.round(scale[1])}%`
      : layer.width !== undefined && layer.height !== undefined
        ? sizeWords(layer.width, layer.height)
        : "Its own";
  return between("Size", say(was, before), say(now, after));
}

const cornersOf = (radii: CornerRadii | undefined): string => {
  const [first = 0, ...rest] = radii ?? [];
  return rest.every((radius) => radius === first)
    ? `${number(first)} px`
    : `${(radii ?? []).map(number).join(", ")} px`;
};

const viewWords = ({ turn, tilt, lens, roll }: ObjectView): string =>
  `${turn}°, ${tilt}°, ${lens} mm${roll ? `, roll ${roll}°` : ""}`;
const lightWords = ({ setup, right, up, key, fill, keyColor, fillColor }: ObjectLight): string => {
  const lit = (amount: number, own: string | undefined) => `${amount}%${own ? ` ${own}` : ""}`;
  return `${SETUP_NAMES[setup]}, ${right}°, ${up}°, ${lit(key, keyColor)}, ${lit(fill, fillColor)}`;
};
const ownLightWords = (light: OwnLight | undefined): string =>
  !light || light.hidden ? "Global light" : lightWords(light);
const shadowWords = (shadow: GroundShadow | undefined): string =>
  !shadow || shadow.hidden ? "Off" : `${shadow.amount}%, softness ${shadow.softness}%`;

type Say = (was: CanvasLayer, now: CanvasLayer, facts: LayerFacts) => SaidChange[];

/** One setting a layer has: the keys it reads, and the name a kept edit of
 * the user's to it goes by. */
interface Field {
  label: string;
  keys: readonly string[];
  say: Say;
}

// A field told by the same words at both ends.
const field = (label: string, keys: readonly string[], say: (of: Values) => string): Field => ({
  label,
  keys,
  say: (was, now) => between(label, say(valuesOf(was)), say(valuesOf(now))),
});

const shapeField = (setting: NumberSetting): Field => {
  const { label, unit: mark = "" } = SHAPE_FIELDS[setting];
  return field(label, [setting], (of) => (of[setting] === undefined ? "Default" : unit(mark)(of[setting])));
};

const blendOf = (layer: CanvasLayer, facts: LayerFacts): string =>
  layer.kind === "group" && !facts.isIsolated(layer) ? "Pass through" : blendName(layer.blend);
const fontOf = (layer: CanvasLayer, facts: LayerFacts): string => (layer.kind === "text" ? facts.fontName(layer) : "");

// By number where a font draws both in one weight, or two fonts go by one name.
function sayWeight(was: CanvasLayer, now: CanvasLayer, facts: LayerFacts): SaidChange[] {
  if (was.kind !== "text" || now.kind !== "text") return [];
  const said = between("Weight", facts.weightName(was), facts.weightName(now));
  const { weight: from = REGULAR_WEIGHT } = was;
  const { weight: to = REGULAR_WEIGHT } = now;
  return said.length ? said : between("Weight", String(from), String(to));
}

const NAME = field("Name", ["name"], ({ name }) => shortValue(name));

// What only some kinds set, in the order a change lists them.
const OWN: readonly Field[] = [
  field("Text", ["text"], ({ text }) => shortValue(text)),
  field("Image", ["src"], ({ src }) => basenameOf(String(src))),
  field("3D file", ["model"], ({ model }) => basenameOf(String(model))),
  field("View", ["view"], ({ view }) => viewWords(view as ObjectView)),
  field("Light", ["light", "unlit"], ({ light, unlit }) =>
    unlit ? "Off" : ownLightWords(light as OwnLight | undefined),
  ),
  field("Shine", ["shine"], ({ shine }) => `${shine ?? 0}%`),
  field("Ground shadow", ["groundShadow"], ({ groundShadow }) => shadowWords(groundShadow as GroundShadow | undefined)),
  {
    label: "Font",
    keys: ["font", "fontFamily"],
    say: (was, now, facts) => between("Font", fontOf(was, facts), fontOf(now, facts)),
  },
  { label: "Weight", keys: ["weight"], say: sayWeight },
  field("Thicken", ["thicken"], ({ thicken }) => thickenWords(thicken as number | undefined)),
  field("Size", ["size"], ({ size }) => number(Number(size))),
  field("Line height", ["lineHeight"], ({ lineHeight }) => number(Number(lineHeight))),
  field("Tracking", ["tracking"], ({ tracking }) => number(Number(tracking ?? 0))),
  field("Align", ["align"], ({ align }) => word(align)),
  field("Shape", ["shape"], ({ shape }) => word(shape)),
  { label: "Path", keys: ["path"], say: sayPath },
  field("Color", ["color"], (of) => color(of.color)),
  { label: "Gradient", keys: ["gradient"], say: sayGradient },
  { label: "Position", keys: ["x", "y"], say: sayPosition },
  { label: "Size", keys: ["width", "height", "scaleX", "scaleY"], say: saySize },
  field("Scaling", ["replacementFit"], ({ replacementFit }) => word(replacementFit ?? "free")),
  field("Alignment", ["replacementAlign"], ({ replacementAlign }) => word(replacementAlign ?? "center")),
  field("Rotation", ["rotation"], ({ rotation }) => unit("°")(rotation ?? 0)),
  field("Corners", ["cornerRadii"], ({ cornerRadii }) => cornersOf(cornerRadii as CornerRadii | undefined)),
  shapeField("cornerRadius"),
  shapeField("sides"),
  shapeField("points"),
  shapeField("innerRadius"),
  { label: "Direction", keys: ["direction"], say: sayDirection },
  shapeField("thickness"),
  field("Line style", ["lineStyle"], ({ lineStyle }) => LINE_STYLE_NAMES[(lineStyle ?? "solid") as LineStyle]),
  { label: "Arrowheads", keys: ["arrowheads"], say: sayArrowheads },
];

// What every kind sets.
const SHARED: readonly Field[] = [
  field("Opacity", ["opacity"], ({ opacity }) => share(opacity)),
  {
    label: "Blend",
    keys: ["blend", "isolation"],
    say: (was, now, facts) => between("Blend", blendOf(was, facts), blendOf(now, facts)),
  },
  { label: "Mask", keys: ["mask"], say: sayMask },
  field("Visibility", ["hidden"], ({ hidden }) => (hidden ? "Hidden" : "Visible")),
  field("Lock", ["locked"], ({ locked }) => (locked ? "Locked" : "Unlocked")),
  field("Label color", ["labelColor"], ({ labelColor }) => color(labelColor)),
];

const EVERY = [NAME, ...OWN, ...SHARED];
const isSaidBy = ({ keys }: Field, changed: readonly string[]) => keys.some((key) => changed.includes(key));
// A look or effect a layer holds; or what an infinite canvas measures an
// image against, a linked file's digest and an object's snapshot, which are no
// values a user set.
const APART = new Set<string>(["adjustments", "scaleCanvas", "srcDigest", "snapshot", "mark", ...EFFECT_ORDER]);
const unnamed = (keys: readonly string[]) =>
  keys.filter((key) => !APART.has(key) && !EVERY.some((each) => each.keys.includes(key)));

const placeWords = (x: unknown, y: unknown): string => `${number(Number(x))}, ${number(Number(y))}`;

function sayPosition(was: CanvasLayer, now: CanvasLayer): SaidChange[] {
  if (isLine(was) && isLine(now)) return sayEnds(was, now);
  const [from, to] = [valuesOf(was), valuesOf(now)];
  return between("Position", placeWords(from.x, from.y), placeWords(to.x, to.y));
}

// A line's box and direction are its two ends, which its settings show. The
// first of the fields that differ says both, and the rest say nothing.
function sayEnds(was: LineLayer, now: LineLayer): SaidChange[] {
  const [from, to] = [endsOf(was), endsOf(now)];
  return [
    ...between("Start", placeWords(from.from.x, from.from.y), placeWords(to.from.x, to.from.y)),
    ...between("End", placeWords(from.to.x, from.to.y), placeWords(to.to.x, to.to.y)),
  ];
}

const samePosition = (was: LineLayer, now: LineLayer) => was.x === now.x && was.y === now.y;

function sayDirection(was: CanvasLayer, now: CanvasLayer): SaidChange[] {
  if (!isLine(was) || !isLine(now) || !samePosition(was, now)) return [];
  return was.width === now.width && was.height === now.height ? sayEnds(was, now) : [];
}

function sayArrowheads(was: CanvasLayer, now: CanvasLayer): SaidChange[] {
  const [from, to] = [was, now].map((layer) => arrowheadsOf(layer.kind === "shape" ? layer : {}));
  const named = (name: ArrowheadName) => ARROWHEAD_NAMES[name];
  return [
    ...between("Start arrowhead", named(from.start), named(to.start)),
    ...between("End arrowhead", named(from.end), named(to.end)),
    ...between("Arrowhead size", `${from.size}%`, `${to.size}%`),
  ];
}

function saySize(was: CanvasLayer, now: CanvasLayer, facts: LayerFacts): SaidChange[] {
  if (isImage(was) && isImage(now)) return sayImageSize(was, now, facts);
  if (was.kind === "text" && now.kind === "text") {
    const say = (width: number | undefined) => (width === undefined ? "Auto" : number(width));
    return between("Box width", say(was.width), say(now.width));
  }
  if (was.kind === "object" && now.kind === "object")
    return between("Size", sizeWords(was.width, was.height), sizeWords(now.width, now.height));
  if (was.kind !== "shape" || now.kind !== "shape") return [];
  if (isLine(was) && isLine(now)) return samePosition(was, now) ? sayEnds(was, now) : [];
  return between("Size", sizeWords(was.width, was.height), sizeWords(now.width, now.height));
}

/** What a change to a layer's `keys` did, a line for each value a user sets:
 * none where the keys hold no such value. */
export function sayLayer(was: CanvasLayer, now: CanvasLayer, keys: readonly string[], facts: LayerFacts): SaidChange[] {
  const say = (fields: readonly Field[]) =>
    fields.filter((each) => isSaidBy(each, keys)).flatMap((each) => each.say(was, now, facts));
  if (was.kind === "adjustment" && now.kind === "adjustment") {
    const look =
      was.filter === now.filter
        ? sayLook(was, now, false)
        : between("Adjustment", lookItem(was.filter).label, lookItem(now.filter).label);
    const looked = keys.some((key) => ![NAME, ...SHARED].some((each) => each.keys.includes(key)));
    return [...say([NAME]), ...(looked ? look : []), ...say(SHARED)];
  }
  return [
    ...say([NAME, ...OWN]),
    ...unnamed(keys).flatMap((key) => came(named(key), valuesOf(was)[key], valuesOf(now)[key])),
    ...say(SHARED),
    ...(keys.includes("adjustments") ? sayAdjustments(was, now) : []),
    ...sayEffects(was, now, keys),
  ];
}

/** The settings a layer's `keys` belong to, by name. */
export function fieldNames(keys: readonly string[]): string[] {
  const effects = EFFECT_ORDER.filter((key) => keys.includes(key)).map((key) => EFFECT_NAMES[key]);
  return [
    ...new Set(EVERY.filter((each) => isSaidBy(each, keys)).map(({ label }) => label)),
    ...unnamed(keys).map(named),
    ...(keys.includes("adjustments") ? ["Adjustments"] : []),
    ...effects,
  ];
}

// ---- The canvas's own values ----

/** Each of the canvas's own settings, by name. */
export const CANVAS_FIELDS: Record<CanvasField, string> = {
  size: "Size",
  ppi: "Resolution",
  extent: "Mode",
  light: "Global light",
  metadata: "Properties",
};

function sayMetadata(was: readonly MetadataEntry[], now: readonly MetadataEntry[]): SaidChange[] {
  const keys = [...new Set([...now, ...was].map(({ key }) => key))];
  const said = keys.flatMap((key) => {
    const [from, to] = [was, now].map((entries) => entries.find((entry) => entry.key === key)?.values.join(", "));
    if (from === undefined || to === undefined) return came(key, from, to);
    return between(key, shortValue(from), shortValue(to));
  });
  return said.length ? said : [{ label: CANVAS_FIELDS.metadata, to: "Changed" }];
}

/** What a change to one of the canvas's own settings did. */
export function sayCanvas(was: CanvasContent, now: CanvasContent, of: CanvasField): SaidChange[] {
  const label = CANVAS_FIELDS[of];
  if (of === "metadata") return sayMetadata(was.metadata, now.metadata);
  const say = (canvas: CanvasContent) =>
    of === "size"
      ? sizeWords(canvas.width, canvas.height)
      : of === "ppi"
        ? canvas.ppi === undefined
          ? "None"
          : `${canvas.ppi} ppi`
        : of === "light"
          ? lightWords(canvas.light ?? DEFAULT_LIGHT)
          : canvas.infinite
            ? "Infinite"
            : "Fixed";
  return between(label, say(was), say(now));
}
