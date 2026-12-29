// Font files put together table by table, for tests that read what a font says
// of itself, or that draw text at a weight between a variable font's ends. No
// font the app ships is variable.

export interface Axis {
  tag: string;
  min: number;
  usual: number;
  max: number;
}

export interface Instance {
  name: string;
  /** Along each axis, in order. */
  at: readonly number[];
}

const shorts = (...values: number[]): Buffer => Buffer.from(values.flatMap((value) => [value >> 8, value]));
const longs = (...values: number[]): Buffer => shorts(...values.flatMap((value) => [value >> 16, value]));
const fixed = (value: number): number => Math.round(value * 0x10000);
const padded = (table: Buffer): Buffer => Buffer.concat([table, Buffer.alloc(-table.length & 3)]);

/** The names a font gives, each by its id. */
export function nameTable(names: Readonly<Record<number, string | undefined>>): Buffer {
  const records = Object.entries(names).flatMap(([id, text]) =>
    text === undefined ? [] : [{ id: Number(id), text: Buffer.from(text, "utf16le").swap16() }],
  );
  let offset = 0;
  const entries = records.map(({ id, text }) => {
    offset += text.length;
    return shorts(3, 1, 0x409, id, text.length, offset - text.length);
  });
  return Buffer.concat([
    shorts(0, records.length, 6 + records.length * 12),
    ...entries,
    ...records.map(({ text }) => text),
  ]);
}

/** What a font says of its style, and the height of its lines. */
export function styleTable({ weight = 400, width = 5, italic = false } = {}): Buffer {
  const lines = [800, -200, 0, 800, 200];
  return Buffer.concat([shorts(0, 0, weight, width), Buffer.alloc(54), shorts(italic ? 0x1 : 0x40, 0, 0, ...lines)]);
}

// The id of the first name a font may use for its own.
const OWN_NAMES = 256;

/** A variable font's axes and named instances, with the names it uses. */
export function variationTable(axes: readonly Axis[], instances: readonly Instance[]) {
  const names = [...axes.map(({ tag }) => tag), ...instances.map(({ name }) => name)];
  const table = Buffer.concat([
    shorts(1, 0, 16, 2, axes.length, 20, instances.length, 4 + axes.length * 4),
    ...axes.map(({ tag, min, usual, max }, n) =>
      Buffer.concat([Buffer.from(tag, "latin1"), longs(...[min, usual, max].map(fixed)), shorts(0, OWN_NAMES + n)]),
    ),
    ...instances.map(({ at }, n) => Buffer.concat([shorts(OWN_NAMES + axes.length + n, 0), longs(...at.map(fixed))])),
  ]);
  return { table, names: Object.fromEntries(names.map((name, n) => [OWN_NAMES + n, name])) };
}

/** A font file of these tables, their offsets counted from `base`, as those of
 * a collection's fonts are from the start of its file. */
export function sfnt(tables: Readonly<Record<string, Buffer>>, base = 0): Buffer {
  const sorted = Object.entries(tables).sort(([a], [b]) => (a < b ? -1 : 1));
  let offset = base + 12 + sorted.length * 16;
  const entries = sorted.map(([tag, table]) => {
    const entry = Buffer.concat([Buffer.from(tag.padEnd(4), "latin1"), longs(0, offset, table.length)]);
    offset += padded(table).length;
    return entry;
  });
  return Buffer.concat([
    longs(0x00010000),
    shorts(sorted.length, 0, 0, 0),
    ...entries,
    ...sorted.map(([, table]) => padded(table)),
  ]);
}

const WEIGHT: Axis = { tag: "wght", min: 100, usual: 400, max: 900 };
const SIDE = 50;
const TALL = 700;

/** A variable font whose one letter, "I", is a bar as wide as its weight, in
 * thousandths of the text's size, with 50 more on each side of it. `other`
 * axes change nothing it draws. */
export function variableFont({
  weight = WEIGHT,
  others = [],
  instances = [],
}: {
  weight?: Omit<Axis, "tag">;
  others?: readonly Axis[];
  instances?: readonly Instance[];
} = {}): Buffer {
  const axes = [{ ...weight, tag: "wght" }, ...others];
  const { table: fvar, names } = variationTable(axes, instances);
  const right = SIDE + weight.usual;
  const letter = padded(
    Buffer.concat([
      shorts(1, SIDE, 0, right, TALL, 3, 0),
      Buffer.from([1, 1, 1, 1]),
      shorts(SIDE, 0, weight.usual, 0, 0, TALL, 0, -TALL),
    ]),
  );
  // How far each end of the axis moves the letter's right side and its advance:
  // for all its points, then a run of words across and one of zeros down.
  const moved = (peak: number, by: number) => ({
    header: shorts(20, 0xa000, peak * 0x4000, ...others.map(() => 0)),
    deltas: Buffer.concat([Buffer.from([0, 0x47]), shorts(0, 0, by, by, 0, by, 0, 0), Buffer.from([0x87])]),
  });
  const ends = [moved(-1, weight.min - weight.usual), moved(1, weight.max - weight.usual)];
  const headers = Buffer.concat(ends.map(({ header }) => header));
  const variation = padded(
    Buffer.concat([
      shorts(ends.length, 4 + headers.length),
      headers,
      ...ends.map(({ deltas }) => Buffer.concat([deltas, Buffer.alloc(20 - deltas.length)])),
    ]),
  );
  return sfnt({
    name: nameTable({ 1: "Bar", 2: "Regular", 4: "Bar Regular", 6: "Bar-Regular", ...names }),
    "OS/2": styleTable({ weight: weight.usual }),
    fvar,
    gvar: Buffer.concat([
      shorts(1, 0, axes.length, 0),
      longs(32),
      shorts(2, 1),
      longs(32, 0, 0, variation.length),
      variation,
    ]),
    head: Buffer.concat([
      longs(0x00010000, 0x00010000, 0, 0x5f0f3cf5),
      shorts(3, 1000),
      Buffer.alloc(16),
      shorts(SIDE, 0, right, TALL, 0, 8, 2, 1, 0),
    ]),
    hhea: Buffer.concat([
      longs(0x00010000),
      shorts(800, -200, 0, right + SIDE, SIDE, SIDE, right, 1, 0, 0, 0, 0, 0, 0, 0, 2),
    ]),
    maxp: Buffer.concat([longs(0x00010000), shorts(2, 4, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0)]),
    hmtx: shorts(500, 0, right + SIDE, SIDE),
    cmap: Buffer.concat([
      shorts(0, 1, 3, 1),
      longs(12),
      shorts(4, 32, 0, 4, 4, 1, 0, 0x49, 0xffff, 0, 0x49, 0xffff, 1 - 0x49, 1, 0, 0),
    ]),
    loca: longs(0, 0, letter.length),
    glyf: letter,
    post: longs(0x00030000, 0, 0, 0, 0, 0, 0, 0),
  });
}
