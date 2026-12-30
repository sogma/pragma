// How a canvas's 3D object is seen and lit, as its attributes hold it
// (docs/canvas.md's "Canvas layers"), and the mark that says what its
// picture was drawn from.
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";

/** How an object stands and is seen: `turn` and `tilt` in whole degrees,
 * `lens` in whole millimeters on a 36 × 24 mm frame. */
export interface ObjectView {
  turn: number;
  tilt: number;
  lens: number;
  /** How far it leans clockwise about its own front-to-back axis, in whole
   * degrees, before it turns. Left out at 0. */
  roll?: number;
}

export const OBJECT_SETUPS = ["studio", "daylight", "sunset", "neon"] as const;
export type ObjectSetup = (typeof OBJECT_SETUPS)[number];

/** A light: its setup, how far it stands to the `right` and `up` in whole
 * degrees as seen on the canvas, then its key and fill in whole percent. */
export interface ObjectLight {
  setup: ObjectSetup;
  right: number;
  up: number;
  key: number;
  fill: number;
  /** The `#rrggbb` of its key and of its fill. Absent, each has its setup's. */
  keyColor?: string;
  fillColor?: string;
}

/** A light of an object's own. Switched off, the object uses the canvas's
 * and keeps these values. */
export interface OwnLight extends ObjectLight {
  hidden?: boolean;
}

export interface ObjectShading {
  /** Show the model's base colors and textures while keeping its light settings. */
  unlit?: boolean;
  /** From each material's own roughness toward matte at -100 or glossy at 100. */
  shine?: number;
}

/** The shadow an object casts on the ground, in whole percent. */
export interface GroundShadow {
  amount: number;
  softness: number;
  /** Switched off: drawn as nothing, its values kept. */
  hidden?: boolean;
}

export const VIEW_LIMITS = {
  turn: { min: -180, max: 180 },
  tilt: { min: -90, max: 90 },
  lens: { min: 8, max: 200 },
} as const;
const ROLL_LIMITS = { roll: { min: -180, max: 180 } } as const;
export const OBJECT_SHINE_LIMITS = { min: -100, max: 100 } as const;
export const LIGHT_LIMITS = {
  right: { min: -90, max: 90 },
  up: { min: -90, max: 90 },
  key: { min: 0, max: 200 },
  fill: { min: 0, max: 200 },
} as const;
export const GROUND_SHADOW_LIMITS = {
  amount: { min: 0, max: 100 },
  softness: { min: 0, max: 100 },
} as const;

/** The largest model file that is opened. */
export const MAX_MODEL_BYTES = 64 * 1024 * 1024;

export const DEFAULT_VIEW: ObjectView = { turn: 0, tilt: 0, lens: 50 };
export const DEFAULT_LIGHT: ObjectLight = { setup: "studio", right: -40, up: 45, key: 100, fill: 100 };

const WHOLE = /^-?\d+$/;
const COLOR = /^#[0-9a-fA-F]{6}$/;
const NO_COLOR = "none";
const MARK = /^[A-Za-z0-9_-]{1,64}$/;

type Limits<Key extends string> = Readonly<Record<Key, { min: number; max: number }>>;

// One whole number for each of the limits, in their order. One out of range
// is refused, never clamped.
function readNumbers<Key extends string>(words: readonly string[], limits: Limits<Key>): Record<Key, number> | null {
  const keys = Object.keys(limits) as Key[];
  if (words.length !== keys.length || !words.every((word) => WHOLE.test(word))) return null;
  // Adding 0 reads "-0" as the 0 it is.
  const numbers = words.map((word) => Number(word) + 0);
  if (keys.some((key, at) => numbers[at] < limits[key].min || numbers[at] > limits[key].max)) return null;
  return Object.fromEntries(keys.map((key, at) => [key, numbers[at]])) as Record<Key, number>;
}

const numbersOf = <Key extends string>(of: Readonly<Record<NoInfer<Key>, number>>, limits: Limits<Key>): string =>
  (Object.keys(limits) as Key[]).map((key) => of[key]).join(" ");

export const wordsOf = (text: string): string[] => text.trim().split(/\s+/);

/** A last word `hidden` switches a value off. */
export function switchedOff(words: string[]): { words: string[]; off: { hidden?: true } } {
  return words.at(-1) === "hidden" ? { words: words.slice(0, -1), off: { hidden: true } } : { words, off: {} };
}

/** The two colors a value may end with, each undefined for `none` or none
 * written. Null for any other words. */
export function readColors(words: readonly string[]): [string?, string?] | null {
  if (words.length > 2 || !words.every((word) => word === NO_COLOR || COLOR.test(word))) return null;
  return words.map((word) => (word === NO_COLOR ? undefined : word.toLowerCase())) as [string?, string?];
}

/** Two colors as the last words of a value, no more of them than it needs. */
export function colorWords(first: string | undefined, second: string | undefined): string[] {
  if (second) return [first ?? NO_COLOR, second];
  return first ? [first] : [];
}

export function parseView(text: string): ObjectView | undefined {
  const words = wordsOf(text);
  const view = readNumbers(words.slice(0, 3), VIEW_LIMITS);
  const last = words.length > 3 ? readNumbers(words.slice(3), ROLL_LIMITS) : { roll: 0 };
  return view && last ? { ...view, ...(last.roll ? last : {}) } : undefined;
}

export function viewValue(view: ObjectView): string {
  return `${numbersOf(view, VIEW_LIMITS)}${view.roll ? ` ${view.roll}` : ""}`;
}

export function parseLight(text: string): ObjectLight | undefined {
  const [setup, ...rest] = wordsOf(text);
  const numbers = readNumbers(rest.slice(0, 4), LIGHT_LIMITS);
  const colors = readColors(rest.slice(4));
  if (!numbers || !colors || !(OBJECT_SETUPS as readonly string[]).includes(setup)) return undefined;
  const [keyColor, fillColor] = colors;
  return { setup: setup as ObjectSetup, ...numbers, ...(keyColor && { keyColor }), ...(fillColor && { fillColor }) };
}

export function lightValue(light: ObjectLight): string {
  return [light.setup, numbersOf(light, LIGHT_LIMITS), ...colorWords(light.keyColor, light.fillColor)].join(" ");
}

export function parseOwnLight(text: string): OwnLight | undefined {
  const { words, off } = switchedOff(wordsOf(text));
  const light = parseLight(words.join(" "));
  return light && { ...light, ...off };
}

export function ownLightValue(light: OwnLight): string {
  return `${lightValue(light)}${light.hidden ? " hidden" : ""}`;
}

export function parseShading(text: string): ObjectShading | undefined {
  const [mode, ...rest] = wordsOf(text);
  if (mode !== "lit" && mode !== "unlit") return undefined;
  const value = rest.length ? readNumbers(rest, { shine: OBJECT_SHINE_LIMITS }) : { shine: 0 };
  if (!value) return undefined;
  return { ...(mode === "unlit" && { unlit: true }), ...(value.shine && value) };
}

export function shadingValue({ unlit, shine }: ObjectShading): string | undefined {
  if (!shine) return unlit ? "unlit" : undefined;
  return `${unlit ? "unlit" : "lit"} ${shine}`;
}

export function parseGroundShadow(text: string): GroundShadow | undefined {
  const { words, off } = switchedOff(wordsOf(text));
  const numbers = readNumbers(words, GROUND_SHADOW_LIMITS);
  return numbers ? { ...numbers, ...off } : undefined;
}

export function groundShadowValue(shadow: GroundShadow): string {
  return `${numbersOf(shadow, GROUND_SHADOW_LIMITS)}${shadow.hidden ? " hidden" : ""}`;
}

export function isSnapshotMark(text: string): boolean {
  return MARK.test(text);
}

/** What an object's snapshot is drawn from, its model aside. */
export interface ObjectSettings extends ObjectShading {
  view: ObjectView;
  light?: OwnLight;
  groundShadow?: GroundShadow;
  /** The side of its square box. */
  width: number;
  rotation?: number;
}

/** The light an object uses on a canvas lit by `global`. */
export function lightInUse({ light }: Pick<ObjectSettings, "light">, global: ObjectLight = DEFAULT_LIGHT): ObjectLight {
  if (!light || light.hidden) return global;
  const { hidden: _hidden, ...own } = light;
  return own;
}

/** The ground shadow an object draws, none for one switched off or at 0. */
export function shownGroundShadow({ groundShadow }: Pick<ObjectSettings, "groundShadow">): GroundShadow | undefined {
  return groundShadow && !groundShadow.hidden && groundShadow.amount > 0 ? groundShadow : undefined;
}

/** The mark describes the source and what its settings mean. Including the
 * app version would put unchanged snapshots out of date on every update. */
export function markOf(drawnFrom: readonly (string | number)[]): string {
  return bytesToHex(sha256(new TextEncoder().encode(drawnFrom.join("\n")))).slice(0, 16);
}

/** Only a visible ground shadow needs the light direction and layer rotation
 * when shading is off. A shared light's color or strength can't change it. */
export function snapshotLighting(
  settings: Pick<ObjectSettings, "view" | "light" | "unlit" | "groundShadow">,
  global: ObjectLight | undefined,
  rotation = 0,
) {
  const { unlit, view } = settings;
  const light = lightInUse(settings, global);
  const shadow = unlit && view.tilt <= 0 ? undefined : shownGroundShadow(settings);
  return {
    light: !unlit ? lightValue(light) : shadow ? `${light.right} ${light.up}` : "none",
    shadow: shadow ? groundShadowValue(shadow) : "none",
    rotation: unlit && !shadow ? 0 : rotation,
  };
}

/** What a snapshot of the object was drawn from, `model` a digest of the
 * model's contents. */
export function snapshotMark(settings: ObjectSettings, global: ObjectLight | undefined, model: string): string {
  const { light, shadow, rotation } = snapshotLighting(settings, global, settings.rotation);
  const shine = !settings.unlit && settings.shine ? [settings.shine] : [];
  return markOf([model, viewValue(settings.view), light, shadow, settings.width, rotation, ...shine]);
}
