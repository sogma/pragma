#!/usr/bin/env node
// Draws small canvases in a browser, from their files, and as the PNG the
// server exports, and compares every pixel of the two. The e2e suite samples
// a few points on flat colors. This draws a noisy picture with a soft edge,
// where alpha and rounding mistakes show.
//
//   node .agents/skills/canvas-layers/compare.mjs            every case
//   node .agents/skills/canvas-layers/compare.mjs blur keep  cases naming both words
//   node .agents/skills/canvas-layers/compare.mjs --firefox  in Firefox
//
// Playwright's Firefox leaves backdrop-filter out of its screenshots, on any
// page, so adjustment layers are compared in Chromium alone.
//
// Exits 1 when a case is over a limit, and leaves its files to look at.
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { chromium, firefox } from "@playwright/test";
import sharp from "sharp";
import { BLEND_MODES, newCanvasHtml, STROKE_POSITIONS } from "../../../src/protocol/canvasFile.ts";
import { DEFAULT_FILM } from "../../../src/protocol/canvasFilm.ts";
import { ARROWHEADS, LINE_DIRECTIONS, LINE_STYLES } from "../../../src/protocol/canvasLine.ts";
import { SHAPES } from "../../../src/protocol/canvasShape.ts";
import { parseMixer } from "../../../src/protocol/channelMixer.ts";
import { GRADING_PRESETS, parseGrading } from "../../../src/protocol/colorGrading.ts";
import { parseCurves } from "../../../src/protocol/curves.ts";
import { parseLevels } from "../../../src/protocol/levels.ts";
import { canvasPicture, findCanvas } from "../../../src/server/canvasPicture.ts";
import { createDiskCanvasPictureStore } from "../../../src/server/canvasPictureStore.ts";

const SIDE = 200;
const ART = 140;
// Out of 255: the average difference, and the share of values over 6 apart.
// Set just above what a right drawing measures, since a blur half again too
// wide moves the average by about 1.
const LIMITS = { mean: 0.75, over: 0.002 };
// The hardest edge of a vignette, and a shape's, is about a pixel wide here,
// so a third of a pixel off counts as far apart.
const HARD_EDGE_OVER = 0.015;
// A layer over the whole canvas rounds at every pixel, a shape at under a third
// of them.
const WHOLE_CANVAS_MEAN = 1;
// Firefox blurs a mask this wide from a smaller copy.
const WIDEST_BLUR_MEAN = 2;
const hardEdged = (name) =>
  name.endsWith("vignette hard") || name.startsWith("shape ") || name.includes("image turned 30");

const LOOKS = {
  "brightness-contrast": { filter: "brightness-contrast", brightness: 130, contrast: 120 },
  grayscale: { filter: "grayscale", amount: 80 },
  sepia: { filter: "sepia", amount: 80 },
  invert: { filter: "invert", amount: 100 },
  "hue-saturation": { filter: "hue-saturation", hue: 40, saturation: 30, lightness: -10 },
  "solid-color": { filter: "solid-color", color: "#3070c0" },
  levels: { filter: "levels", levels: parseLevels("rgb(20 1.4 230 0 255) b(0 1 255 30 220)") },
  curves: { filter: "curves", curves: parseCurves("rgb(0 0, 64 40, 192 215, 255 255) r(0 20, 255 235)") },
  "channel-mixer": { filter: "channel-mixer", mixer: parseMixer("r(60 -40 90 5) g(20 70 0 -8) b(0 130 -30 0)") },
  "channel-mixer gray": { filter: "channel-mixer", mixer: parseMixer("gray(120 -60 50 -10)") },
  grading: { filter: "color-grading", grading: GRADING_PRESETS[1].grading },
  "grading tone": {
    filter: "color-grading",
    grading: parseGrading("midtones(30 12 70 7) color(12 -9 15) tone(1.14 -0.05 32 -0.03)"),
  },
  panchromatic: { filter: "lut", lut: "panchromatic" },
  vignette: { filter: "vignette", vignette: { color: "#000000", amount: 80, size: 60, softness: 40 } },
  film: { filter: "film", film: { ...DEFAULT_FILM, grainOff: true } },
};

// Each case is the picture's own fields, or a layer laid over it. A new
// setting adds its cases here, one a blend mode where it takes one.
function cases() {
  const all = [];
  const own = (name, fields) => all.push({ name, fields });
  const over = (name, layer, height = SIDE) => all.push({ name, layer, height });
  for (const blend of BLEND_MODES) own(`blend ${blend}`, { blend, opacity: 0.7 });
  const paper = { src: "paper.png", x: 0, y: 0 };
  const grain = { filter: "film", film: { ...DEFAULT_FILM, softnessOff: true, bloomOff: true, halationOff: true } };
  own("own film grain", { ...paper, adjustments: [grain] });
  all.push({
    name: "layer film grain",
    fields: paper,
    layer: { kind: "adjustment", name: "Film", opacity: 1, ...grain },
  });
  own("film between looks", { adjustments: [LOOKS.invert, LOOKS.film, LOOKS.panchromatic] });
  for (const blend of BLEND_MODES.filter((mode) => mode !== "plus-lighter"))
    over(`layer film in ${blend}`, { kind: "adjustment", name: "Film", opacity: 0.6, blend, ...LOOKS.film });
  for (const blend of BLEND_MODES.filter((mode) => mode !== "plus-lighter"))
    over(`layer grading in ${blend}`, {
      kind: "adjustment",
      name: "Color grading",
      opacity: 0.6,
      blend,
      ...LOOKS.grading,
    });
  for (const edges of ["soft", "keep"]) {
    own(`blur ${edges}`, { blur: { radius: 6, edges } });
    for (const blend of BLEND_MODES) own(`blur ${edges} ${blend}`, { blur: { radius: 6, edges, blend, opacity: 0.6 } });
  }
  for (const position of STROKE_POSITIONS)
    own(`stroke ${position}`, { stroke: { width: 5, color: "#204080", position } });
  own("shadow", { shadow: { angle: 120, distance: 8, blur: 6, color: "#000000", opacity: 0.6 } });
  for (const key of ["innerGlow", "outerGlow"])
    own(key, { [key]: { size: 10, spread: 30, color: "#ffe680", opacity: 0.8 } });
  for (const [name, look] of Object.entries(LOOKS)) {
    own(`own ${name}`, { adjustments: [look] });
    if (look.filter === "solid-color") continue;
    over(`layer ${name}`, { kind: "adjustment", name, opacity: 1, ...look });
    over(`layer ${name} multiply`, { kind: "adjustment", name, opacity: 0.6, blend: "multiply", ...look });
  }
  // One over another, where a browser rounds after each and the flattened image
  // doesn't.
  const graded = [LOOKS.levels, LOOKS["hue-saturation"], LOOKS.curves];
  const layered = graded.map((look) => ({ kind: "adjustment", name: look.filter, opacity: 1, ...look }));
  own("own looks stacked", { adjustments: graded });
  const looks = { kind: "group", name: "Looks", opacity: 1, isolation: "pass-through" };
  over("layer looks stacked", { ...looks, layers: layered });
  const [top, ...rest] = layered;
  over("layer looks stacked multiply", {
    ...looks,
    layers: [{ ...top, opacity: 0.6, blend: "multiply" }, ...rest],
  });
  const oval = (color, amount, size, softness) => ({
    filter: "vignette",
    vignette: { color, amount, size, softness },
  });
  const ovals = {
    lighter: oval("#ffffff", 70, 60, 40),
    color: oval("#287ace", 80, 60, 40),
    hard: oval("#000000", 100, 60, 1),
    wide: oval("#000000", 80, 20, 100),
    corners: oval("#000000", 100, 100, 60),
  };
  for (const [name, look] of Object.entries(ovals)) {
    own(`own vignette ${name}`, { adjustments: [look] });
    over(`layer vignette ${name}`, { kind: "adjustment", name, opacity: 1, ...look });
  }
  for (const blend of BLEND_MODES.filter((mode) => mode !== "plus-lighter"))
    over(`layer vignette in ${blend}`, {
      kind: "adjustment",
      name: "Oval",
      opacity: 1,
      blend,
      ...oval("#287ace", 60, 50, 50),
    });
  // In frames that aren't square, where a circle is no oval.
  for (const roundness of [-100, -40, 50, 100]) {
    const wide = oval("#000000", 90, 60, 40);
    wide.vignette.roundness = roundness;
    own(`own vignette round ${roundness}`, { src: "wide.png", adjustments: [wide] });
    own(`own vignette round ${roundness} tall`, { src: "tall.png", adjustments: [wide] });
    over(`layer vignette round ${roundness}`, { kind: "adjustment", name: "Oval", opacity: 1, ...wide }, 110);
  }
  own("own vignette cut", { x: -50, y: 90, adjustments: [oval("#000000", 90, 50, 50)] });
  own("own vignette turned", { rotation: 90, adjustments: [oval("#000000", 90, 50, 50)] });
  const shape = (name, fields) => {
    const box = { x: 40, y: 45, width: 121, height: 96 };
    over(`shape ${name}`, { kind: "shape", name, opacity: 1, ...box, color: "#e08030", ...fields });
  };
  const outlined = (position, width = 7) => ({ stroke: { width, color: "#204080", position } });
  for (const each of SHAPES.filter((name) => name !== "line" && name !== "path")) {
    shape(each, { shape: each });
    for (const position of STROKE_POSITIONS) {
      shape(`${each} stroke ${position}`, { shape: each, ...outlined(position) });
      shape(`${each} stroke ${position} unfilled`, { shape: each, color: "none", ...outlined(position) });
      shape(`${each} stroke ${position} turned 30`, { shape: each, rotation: 30, ...outlined(position) });
      shape(`${each} stroke ${position} turned 90`, { shape: each, rotation: 90, ...outlined(position, 6) });
    }
  }
  shape("rectangle rounded", { shape: "rectangle", cornerRadii: [24, 24, 24, 24], ...outlined("inside") });
  shape("rectangle pill", { shape: "rectangle", cornerRadii: [900, 900, 900, 900], opacity: 0.6, blend: "multiply" });
  // Each corner its own; then one round corner as tall as the shape, its arc
  // meeting a square corner with no side between them.
  for (const position of STROKE_POSITIONS) {
    shape(`rectangle corners ${position}`, { shape: "rectangle", cornerRadii: [40, 0, 12, 90], ...outlined(position) });
    shape(`rectangle one corner ${position}`, {
      shape: "rectangle",
      cornerRadii: [900, 0, 0, 0],
      ...outlined(position),
    });
  }
  for (const each of ["triangle", "polygon", "star"]) {
    for (const position of STROKE_POSITIONS)
      shape(`${each} rounded ${position}`, { shape: each, cornerRadius: 8, ...outlined(position) });
    // As far as it fits, the arcs meeting with no edge between them.
    shape(`${each} rounded full`, { shape: each, cornerRadius: 900, ...outlined("outside") });
    shape(`${each} rounded unfilled turned`, {
      shape: each,
      cornerRadius: 8,
      color: "none",
      rotation: 30,
      ...outlined("inside"),
    });
  }
  // Wider than the shape it strokes, where an arc's inner edge turns over.
  const curved = {
    ellipse: { shape: "ellipse" },
    "flat ellipse": { shape: "ellipse", y: 80, height: 12 },
    "rounded rectangle": { shape: "rectangle", cornerRadii: [40, 0, 12, 90] },
    "rounded triangle": { shape: "triangle", cornerRadius: 24 },
    "rounded star": { shape: "star", cornerRadius: 12 },
  };
  for (const [name, each] of Object.entries(curved))
    for (const position of STROKE_POSITIONS) shape(`${name} wide ${position}`, { ...each, ...outlined(position, 160) });
  // Open, closed, crossing itself, bent tightly and past its own box.
  const paths = {
    open: "M0 80 C20 -40 40 0 50 50 C60 100 80 120 100 20",
    closed: "M0 50 C0 -10 60 0 100 0 L70 60 L100 100 C40 100 0 110 0 50 Z",
    crossing: "M10 0 C90 90 100 100 60 100 C20 100 0 90 90 0 C100 60 0 60 10 0 Z",
    looped: "M0 100 C130 0 -30 0 100 100",
    outside: "M0 0 C-60 60 60 160 100 100 L100 0 Z",
  };
  for (const [name, line] of Object.entries(paths)) {
    const drawn = { shape: "path", path: line };
    shape(`path ${name}`, drawn);
    for (const position of STROKE_POSITIONS) {
      shape(`path ${name} stroke ${position}`, { ...drawn, ...outlined(position) });
      shape(`path ${name} stroke ${position} unfilled`, { ...drawn, color: "none", ...outlined(position) });
      shape(`path ${name} stroke ${position} turned 30`, { ...drawn, rotation: 30, ...outlined(position) });
      shape(`path ${name} stroke ${position} turned 90`, { ...drawn, rotation: 90, ...outlined(position, 6) });
      shape(`path ${name} wide ${position}`, { ...drawn, color: "none", ...outlined(position, 160) });
      shape(`path ${name} broad ${position}`, { ...drawn, ...outlined(position, 40) });
    }
  }
  shape("polygon of 5", { shape: "polygon", sides: 5 });
  shape("star of 9", { shape: "star", points: 9, innerRadius: 70, ...outlined("center") });
  const stop = (color, opacity, place) => ({ color, opacity, place });
  const fades = {
    solid: [stop("#e04020", 1, 0), stop("#2050d0", 1, 100)],
    clear: [stop("#ff8000", 1, 0), stop("#0040ff", 0, 100)],
    stops: [stop("#ff8000", 1, 10), stop("#ffffff", 0.4, 40), stop("#0040ff", 1, 40), stop("#20c060", 0.8, 90)],
  };
  const lines = {
    linear: { from: { x: 10, y: 0 }, to: { x: 80, y: 100 } },
    radial: { from: { x: 40, y: 50 }, to: { x: 100, y: 20 } },
  };
  for (const [type, line] of Object.entries(lines)) {
    for (const [fade, stops] of Object.entries(fades)) {
      const gradient = { type, ...line, stops };
      shape(`gradient ${type} ${fade}`, { shape: "rectangle", gradient });
      shape(`gradient ${type} ${fade} turned`, { shape: "ellipse", rotation: 30, gradient });
      for (const position of STROKE_POSITIONS)
        shape(`gradient ${type} ${fade} stroke ${position}`, { shape: "star", gradient, ...outlined(position) });
      over(`gradient layer ${type} ${fade}`, { kind: "gradient", name: "Fade", opacity: 1, gradient });
    }
    const gradient = { type, ...line, stops: fades.clear };
    for (const blend of BLEND_MODES)
      shape(`gradient ${type} ${blend}`, { shape: "rectangle", gradient, blend, opacity: 0.8 });
    for (const blend of BLEND_MODES)
      over(`gradient layer ${type} ${blend}`, { kind: "gradient", name: "Fade", opacity: 0.8, blend, gradient });
  }
  // Color burn divides by the color, so a darker channel would magnify a
  // browser's rounding past the limits.
  const blue = { kind: "solid", name: "Blue", color: "#7090c0" };
  over("solid layer", { ...blue, opacity: 1 });
  for (const blend of BLEND_MODES) over(`solid layer ${blend}`, { ...blue, opacity: 0.8, blend });
  // Its line past the shape, both ends out of sight.
  shape("gradient past the edge", {
    shape: "rectangle",
    gradient: { type: "linear", from: { x: -80, y: 50 }, to: { x: 230, y: 50 }, stops: fades.solid },
  });
  shape("star past the edge", { shape: "star", x: -40, y: 130, ...outlined("outside", 20) });
  const effects = {
    blur: { radius: 4, edges: "soft" },
    outerGlow: { size: 10, spread: 30, color: "#ffe680", opacity: 0.8 },
    shadow: { angle: 120, distance: 8, blur: 6, color: "#000000", opacity: 0.4 },
  };
  // A line has no turn, so its ends give it the angles between pixels.
  const drawn = (name, fields) => shape(`line ${name}`, { shape: "line", thickness: 9, ...fields });
  const headed = (start, end, size = 100) => ({ arrowheads: { start, end, size } });
  for (const direction of Object.keys(LINE_DIRECTIONS))
    drawn(`${direction}`, {
      ...(direction.includes("-") ? {} : ["left", "right"].includes(direction) ? { height: 1 } : { width: 1 }),
      direction,
      ...headed("bar", "triangle"),
    });
  for (const lineStyle of LINE_STYLES) {
    for (const head of ARROWHEADS) {
      const line = { direction: "down-right", lineStyle, ...headed("none", head) };
      drawn(`${lineStyle} ${head}`, line);
      for (const position of STROKE_POSITIONS) {
        drawn(`${lineStyle} ${head} stroke ${position}`, { ...line, ...outlined(position, 3) });
        drawn(`${lineStyle} ${head} wide ${position}`, { ...line, color: "none", ...outlined(position, 40) });
      }
    }
    const both = { direction: "up-right", lineStyle, ...headed("open", "circle", 150) };
    for (const [type, line] of Object.entries(lines))
      drawn(`${lineStyle} gradient ${type}`, { ...both, gradient: { type, ...line, stops: fades.clear } });
    drawn(`${lineStyle} effects`, { ...both, ...outlined("outside", 3), ...effects });
  }
  drawn("too short for its heads", {
    width: 12,
    height: 5,
    direction: "down-right",
    ...headed("triangle", "triangle"),
  });
  shape("star effects", { shape: "star", ...outlined("outside"), ...effects });
  shape("star effects unfilled", { shape: "star", color: "none", ...outlined("center"), ...effects });
  shape("star effects turned", { shape: "star", rotation: 30, ...outlined("outside"), ...effects });
  const fading = { type: "linear", ...lines.linear, stops: fades.clear };
  shape("gradient effects", { shape: "star", gradient: fading, ...outlined("outside"), ...effects });
  // A mask over the whole canvas, one of its own size elsewhere, and what each
  // of its settings and its layer's change of the drawing.
  const whole = { src: "mask.png", x: 0, y: 0, width: SIDE, height: SIDE };
  const part = { src: "mask-part.png", x: 60, y: 50, width: 90, height: 70 };
  const masks = {
    whole,
    soft: { ...whole, softness: 30 },
    softest: { ...whole, softness: 250 },
    faint: { ...whole, opacity: 0.6, softness: 10 },
    part,
    "part soft": { ...part, softness: 24 },
    "part turned": { ...part, rotation: 25 },
    "part turned soft": { ...part, rotation: 25, softness: 12, opacity: 0.8 },
    "part quarter": { ...part, rotation: 90 },
    // Smooth, since a browser and the server resample speckles apart.
    "part stretched": { ...part, src: "mask-smooth.png", x: 20, width: 170, height: 60 },
    "part outside": { ...part, x: 150, y: -30 },
  };
  const box = { x: 40, y: 45, width: 121, height: 96 };
  const star = { shape: "star", color: "#e08030", ...box };
  const fade = { type: "linear", ...lines.linear, stops: fades.solid };
  const inner = (more = []) => [...more, { kind: "shape", name: "Star", opacity: 1, ...star }];
  const inverted = { kind: "adjustment", name: "Invert", opacity: 1, ...LOOKS.invert };
  for (const [name, mask] of Object.entries(masks)) {
    own(`mask ${name} image`, { mask });
    own(`mask ${name} image effects`, { mask, adjustments: [LOOKS.sepia], ...outlined("outside", 5), ...effects });
    shape(`mask ${name} shape`, { ...star, mask });
    over(`mask ${name} gradient`, { kind: "gradient", name, opacity: 0.8, blend: "multiply", gradient: fade, mask });
    over(`mask ${name} solid`, { ...blue, name, opacity: 0.8, blend: "multiply", mask });
    over(`mask ${name} adjustment`, { kind: "adjustment", name, opacity: 1, ...LOOKS.invert, mask });
    over(`mask ${name} group`, { kind: "group", name, opacity: 1, isolation: "pass-through", layers: inner(), mask });
  }
  for (const [name, mask] of Object.entries({ whole, turned: masks["part turned soft"] })) {
    for (const rotation of [90, 180, 270])
      own(`mask ${name} image turned ${rotation}`, { src: "tall.png", rotation, mask });
    const flat = { src: "flat.png", rotation: 30, mask };
    own(`mask ${name} image turned 30`, flat);
    own(`mask ${name} image turned 30 shadow`, { ...flat, shadow: effects.shadow });
    own(`mask ${name} image turned effects`, { rotation: 30, mask, ...outlined("inside", 5), ...effects });
    shape(`mask ${name} shape turned`, { ...star, rotation: 30, ...outlined("center"), ...effects, mask });
    shape(`mask ${name} shape turned 90`, { ...star, rotation: 90, ...outlined("center"), ...effects, mask });
    over(`mask ${name} group effects`, {
      kind: "group",
      name,
      opacity: 1,
      isolation: "isolate",
      layers: inner(),
      ...effects,
      mask,
    });
    over(`mask ${name} adjustment multiply`, {
      kind: "adjustment",
      name,
      opacity: 0.6,
      blend: "multiply",
      ...LOOKS.invert,
      mask,
    });
    // An adjustment in the group stops at the mask's group, and is masked too.
    over(`mask ${name} adjustment inside`, {
      kind: "group",
      name,
      opacity: 1,
      isolation: "isolate",
      layers: inner([inverted]),
      mask,
    });
  }
  // An object by its picture: at its own size, scaled as a picture that is
  // out of date may be, turned, and with everything else an image takes.
  const object = (name, fields) =>
    over(`object ${name}`, {
      kind: "object",
      name,
      opacity: 1,
      model: "chair.glb",
      snapshot: "art.png",
      view: { turn: 0, tilt: 0, lens: 50 },
      ...{ x: 30, y: 30, width: ART, height: ART },
      ...fields,
    });
  object("plain", {});
  object("unlit", { unlit: true });
  object("matte", { shine: -100 });
  object("glossy", { shine: 100 });
  for (const blend of BLEND_MODES) object(blend, { blend, opacity: 0.8 });
  object("scaled", { snapshot: "flat.png", width: 120, height: 120 });
  object("turned 90", { rotation: 90 });
  object("mask", { mask: masks["part turned soft"] });
  object("effects", { adjustments: [LOOKS.sepia, LOOKS.film], ...outlined("outside", 5), ...effects });
  // A snapshot reaches past its layer's box and includes a shape's stroke.
  const reach = (snapshot, side) => ({ snapshot, box: { left: -30, top: -40, width: side, height: side } });
  const extrusion = {
    ...{ depth: 60, bevel: 4, edge: "round", shine: 40, view: { turn: -32, tilt: 14, lens: 50 } },
    ...reach("art.png", ART),
  };
  const solids = {
    text: { kind: "text", text: "Art", font: "art.woff2", size: 40, lineHeight: 1, color: "#e08030", align: "left" },
    image: { src: "flat.png", width: 80, height: 60 },
    shape: { kind: "shape", shape: "star", width: 80, height: 60, color: "#e08030", ...outlined("outside") },
  };
  shape("3D hidden", { ...solids.shape, extrusion: { ...extrusion, hidden: true } });
  for (const [kind, layer] of Object.entries(solids)) {
    const extruded = (name, fields) =>
      over(`3D ${kind} ${name}`, { ...layer, name, x: 60, y: 70, opacity: 1, extrusion, ...fields });
    extruded("plain", {});
    extruded("unlit", { extrusion: { ...extrusion, unlit: true } });
    for (const blend of BLEND_MODES) extruded(blend, { blend, opacity: 0.8 });
    extruded("scaled", { extrusion: { ...extrusion, ...reach("flat.png", 120) } });
    extruded("turned 90", { rotation: 90 });
    extruded("mask", { mask: masks["part turned soft"] });
    extruded("effects", { adjustments: [LOOKS.sepia, LOOKS.film], ...outlined("outside", 5), ...effects });
  }
  own("mask inside keep", { mask: masks.soft, ...outlined("inside", 9), blur: { radius: 6, edges: "keep" } });
  // Off the canvas, where a stroke would follow a mask that stopped there.
  own("mask at the edge", { x: -50, y: 90, mask: { ...whole, src: "white.png" }, ...outlined("inside", 9) });
  over("mask on both", {
    kind: "group",
    name: "Both",
    opacity: 1,
    isolation: "isolate",
    layers: [{ ...inner()[0], mask: part }],
    mask: whole,
  });
  // A steeper vignette is off in Firefox on an image of one color too.
  for (const position of STROKE_POSITIONS)
    shape(`own vignette stroke ${position}`, {
      shape: "rectangle",
      adjustments: [oval("#000000", 90, 40, 60)],
      ...outlined(position, 12),
    });
  return all;
}

async function drawArt(folder) {
  const data = Buffer.alloc(ART * ART * 4);
  let seed = 7;
  const noise = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed / 2147483647) * 20;
  };
  for (let y = 0; y < ART; y++) {
    for (let x = 0; x < ART; x++) {
      const edge = (ART / 2 - 2 - Math.hypot(x - ART / 2, y - ART / 2)) / 25;
      const color = [40 + x * 1.4 + noise(), (Math.floor(y / 14) % 2 ? 200 : 50) + noise(), 220 - x + noise()];
      const alpha = 255 * Math.max(0, Math.min(1, edge));
      data.set(
        [...color, alpha].map((value) => Math.min(255, Math.round(value))),
        (y * ART + x) * 4,
      );
    }
  }
  const raw = { width: ART, height: ART, channels: 4 };
  await sharp(data, { raw }).png().toFile(path.join(folder, "art.png"));
  const wide = { left: 0, top: 35, width: ART, height: 75 };
  await sharp(data, { raw }).extract(wide).png().toFile(path.join(folder, "wide.png"));
  const tall = { left: 40, top: 0, width: 61, height: ART };
  await sharp(data, { raw }).extract(tall).png().toFile(path.join(folder, "tall.png"));
  // Fading to the right and speckled, with stripes that run to its edges.
  const masked = async (name, width, height, speckled = true) => {
    const gray = Buffer.alloc(width * height);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const marks = speckled ? (Math.floor((x + y) / 16) % 2 ? 60 : -60) + noise() : y;
        const lit = (x * 255) / width + marks;
        gray[y * width + x] = Math.max(0, Math.min(255, Math.round(lit)));
      }
    }
    const grayscale = sharp(gray, { raw: { width, height, channels: 1 } }).toColourspace("b-w");
    await grayscale.png().toFile(path.join(folder, `${name}.png`));
  };
  await masked("mask", SIDE, SIDE);
  await masked("mask-part", 90, 70);
  await masked("mask-smooth", 90, 70, false);
  const flat = { width: 80, height: 60, channels: 3, background: "#e08030" };
  await sharp({ create: flat }).png().toFile(path.join(folder, "flat.png"));
  const white = { width: SIDE, height: SIDE, channels: 3, background: "#ffffff" };
  await sharp({ create: white }).png().toFile(path.join(folder, "white.png"));
  const paper = { width: SIDE, height: SIDE, channels: 3, background: "#c8b890" };
  await sharp({ create: paper }).png().toFile(path.join(folder, "paper.png"));
}

const pixels = (png) => sharp(png).removeAlpha().raw().toBuffer();

// On uniform paper compare the distribution of grain in each channel.
// The file's noise and the export's differ in where they place each speck.
const distribution = (data) => Buffer.concat([0, 1, 2].map((c) => data.filter((_, i) => i % 3 === c).sort()));

async function main() {
  const args = process.argv.slice(2);
  const words = args.filter((arg) => !arg.startsWith("--"));
  const inFirefox = args.includes("--firefox");
  const named = cases().filter(({ name }) => words.every((word) => name.split(" ").includes(word)));
  const adjusts = (layer) => layer?.kind === "adjustment" || !!layer?.layers?.some(adjusts);
  const picked = named.filter(({ layer }) => !(inFirefox && adjusts(layer)));
  if (!picked.length) throw new Error(`No case to compare names ${words.join(" and ")}.`);
  const folder = await mkdtemp(path.join(os.tmpdir(), "canvas-compare-"));
  const space = path.join(folder, "space");
  await mkdir(space);
  await drawArt(space);
  const store = createDiskCanvasPictureStore(path.join(folder, "store"));
  const browser = await (inFirefox ? firefox : chromium).launch();
  let failed = 0;
  try {
    const page = await browser.newPage({ viewport: { width: SIDE + 40, height: SIDE + 40 } });
    for (const { name, fields, layer, height = SIDE } of picked) {
      const file = path.join(space, `${name.replaceAll(" ", "-")}.canvas.html`);
      const art = { name: "Art", src: "art.png", x: 30, y: 30, opacity: 1, ...fields };
      const layers = [layer, art, { name: "Paper", src: "paper.png", x: 0, y: 0, opacity: 1 }].filter(Boolean);
      await writeFile(file, newCanvasHtml({ width: SIDE, height, layers }, path.basename(file)));
      const found = await findCanvas(space, path.basename(file), file);
      const png = await canvasPicture(found, space, file, store);
      await page.goto(pathToFileURL(file).href);
      await page.waitForFunction(() => [...document.images].every((img) => img.complete && img.naturalWidth));
      const shot = await page.locator('ol[data-role="layers"]').screenshot();
      const read = async (picture) => {
        const data = await pixels(picture);
        return name.endsWith("film grain") ? distribution(data) : data;
      };
      const [ours, theirs] = await Promise.all([read(png), read(shot)]);
      if (ours.length !== theirs.length) throw new Error(`${name}: the two pictures differ in size.`);
      const apart = ours.map((value, i) => Math.abs(value - theirs[i]));
      const mean = apart.reduce((sum, each) => sum + each, 0) / apart.length;
      const over = apart.filter((each) => each > 6).length / apart.length;
      const wide = inFirefox && name.startsWith("mask softest");
      const limit = wide
        ? WIDEST_BLUR_MEAN
        : ["gradient", "solid"].includes(layer?.kind)
          ? WHOLE_CANVAS_MEAN
          : LIMITS.mean;
      const bad = mean > limit || over > (hardEdged(name) ? HARD_EDGE_OVER : LIMITS.over);
      if (bad) {
        failed++;
        await writeFile(file.replace(/\.canvas\.html$/, ".png"), png);
        await writeFile(file.replace(/\.canvas\.html$/, ".browser.png"), shot);
      }
      const most = apart.reduce((max, each) => Math.max(max, each), 0);
      const percent = (over * 100).toFixed(2);
      console.log(
        `${bad ? "FAR " : "ok  "}${name.padEnd(36)} mean ${mean.toFixed(2)}  most ${most}  over 6: ${percent}%`,
      );
    }
    console.log(
      `\n${browser.browserType().name()} ${browser.version()}: ${picked.length - failed} of ${picked.length} agree`,
    );
  } finally {
    await browser.close();
    if (failed) console.log(`Pictures: ${space}`);
    else await rm(folder, { recursive: true, force: true });
  }
  if (failed) process.exitCode = 1;
}

await main();
