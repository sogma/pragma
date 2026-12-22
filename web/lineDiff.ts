// A minimal text diff: line-level for the assistant's confirm cards,
// word-level for an edit proposed inline in the editor. Both sit on one LCS
// core, generic over the element type.

export type DiffOpType = "equal" | "add" | "remove";

export interface DiffOp<T> {
  type: DiffOpType;
  value: T;
}

// Beyond this many cells the LCS table isn't worth building: the sequences
// are cut at values they share and each piece compared alone, or, sharing
// none, all of one is removed and all of the other added.
const MAX_TABLE_CELLS = 4_000_000;

// Where each value that occurs exactly once sits, in order.
function onlyOnce<T>(values: readonly T[]): Map<T, number> {
  const at = new Map<T, number>();
  const repeated = new Set<T>();
  values.forEach((value, index) => {
    if (at.has(value)) repeated.add(value);
    else at.set(value, index);
  });
  for (const value of repeated) at.delete(value);
  return at;
}

/** Pairs of positions holding a value that occurs once in each sequence, the
 * most of them that run in the same order in both. */
function sharedAnchors<T>(a: readonly T[], b: readonly T[]): [number, number][] {
  const inB = onlyOnce(b);
  interface Link {
    a: number;
    b: number;
    prior?: Link;
  }
  // tails[k] ends the run of k + 1 pairs whose last position in b is lowest.
  const tails: Link[] = [];
  for (const [value, index] of onlyOnce(a)) {
    const at = inB.get(value);
    if (at === undefined) continue;
    let low = 0;
    let high = tails.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (tails[mid].b < at) low = mid + 1;
      else high = mid;
    }
    tails[low] = { a: index, b: at, prior: tails[low - 1] };
  }
  const pairs: [number, number][] = [];
  for (let link = tails.at(-1); link; link = link.prior) pairs.push([link.a, link.b]);
  return pairs.reverse();
}

/** Longest-common-subsequence diff of two sequences. A shared prefix and
 * suffix are trimmed first, so the O(n·m) table only ever covers the part that
 * actually differs — for a small edit in a large file that's a handful of
 * cells rather than millions. */
function diffSeq<T>(a: readonly T[], b: readonly T[]): DiffOp<T>[] {
  let lo = 0;
  while (lo < a.length && lo < b.length && a[lo] === b[lo]) lo++;

  let aHi = a.length;
  let bHi = b.length;
  while (aHi > lo && bHi > lo && a[aHi - 1] === b[bHi - 1]) {
    aHi--;
    bHi--;
  }

  const ops: DiffOp<T>[] = [];
  for (let i = 0; i < lo; i++) ops.push({ type: "equal", value: a[i] });

  const midA = a.slice(lo, aHi);
  const midB = b.slice(lo, bHi);
  const n = midA.length;
  const m = midB.length;

  const anchors = n * m > MAX_TABLE_CELLS ? sharedAnchors(midA, midB) : [];
  if (anchors.length) {
    let i = 0;
    let j = 0;
    for (const [atA, atB] of anchors) {
      for (const op of diffSeq(midA.slice(i, atA), midB.slice(j, atB))) ops.push(op);
      ops.push({ type: "equal", value: midA[atA] });
      i = atA + 1;
      j = atB + 1;
    }
    for (const op of diffSeq(midA.slice(i), midB.slice(j))) ops.push(op);
  } else if (n === 0 || m === 0 || n * m > MAX_TABLE_CELLS) {
    for (let i = 0; i < n; i++) ops.push({ type: "remove", value: midA[i] });
    for (let j = 0; j < m; j++) ops.push({ type: "add", value: midB[j] });
  } else {
    // table[i][j] = LCS length of midA[i:] and midB[j:].
    const table: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        table[i][j] = midA[i] === midB[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
      }
    }

    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (midA[i] === midB[j]) {
        ops.push({ type: "equal", value: midA[i] });
        i++;
        j++;
      } else if (table[i + 1][j] >= table[i][j + 1]) {
        ops.push({ type: "remove", value: midA[i] });
        i++;
      } else {
        ops.push({ type: "add", value: midB[j] });
        j++;
      }
    }
    while (i < n) ops.push({ type: "remove", value: midA[i++] });
    while (j < m) ops.push({ type: "add", value: midB[j++] });
  }

  for (let k = bHi; k < b.length; k++) ops.push({ type: "equal", value: b[k] });

  return ops;
}

export interface LineDiffOp {
  type: DiffOpType;
  text: string;
}

/** Line-level diff. An empty `before` (or `after`) is treated as "no lines"
 * rather than one empty line, so creating a file renders as pure additions
 * instead of "remove one blank line, then add everything". */
export function diffLines(before: string, after: string): LineDiffOp[] {
  const beforeLines = before === "" ? [] : before.split("\n");
  const afterLines = after === "" ? [] : after.split("\n");
  return diffSeq(beforeLines, afterLines).map((op) => ({ type: op.type, text: op.value }));
}

/** One replacement, in the original text's coordinates: `[from, to)` becomes
 * `insert`. Also a valid CodeMirror change spec. */
export interface TextHunk {
  from: number;
  to: number;
  insert: string;
  // Set by reviewHunks on a paragraph it shows whole, old then new.
  rewritten?: boolean;
}

// A word, a run of whitespace, or any other single character. Whitespace is a
// token of its own so a changed word never drags its neighbouring space into
// the change.
const WORD_TOKEN = /[\p{L}\p{N}_]+|\s+|[^\p{L}\p{N}_\s]/gu;
// Spaces or tabs, no line break: what may sit between two changes that still
// read as one phrase.
const INLINE_GAP = /^[^\S\n]+$/;

// Every line keeps its terminator, so the pieces add back up to the text and
// each offset stays exact.
function linesWithBreaks(text: string): string[] {
  return text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
}

function wordHunks(before: string, after: string, offset: number): TextHunk[] {
  const hunks: TextHunk[] = [];
  let pos = offset;
  let open: TextHunk | undefined;
  let gap = "";
  const close = () => {
    if (open) hunks.push(open);
    open = undefined;
    gap = "";
  };
  for (const op of diffSeq(before.match(WORD_TOKEN) ?? [], after.match(WORD_TOKEN) ?? [])) {
    if (op.type === "equal") {
      if (open && !gap && INLINE_GAP.test(op.value)) gap = op.value;
      else close();
      pos += op.value.length;
      continue;
    }
    if (!open) open = { from: pos, to: pos, insert: "" };
    else if (gap) {
      open.insert += gap;
      gap = "";
    }
    if (op.type === "remove") pos += op.value.length;
    else open.insert += op.value;
    open.to = pos;
  }
  close();
  return hunks;
}

// Lines are compared first and only a changed block is compared again, by
// `blockHunks`, so a one-word edit in a long document costs a table the size
// of its paragraph rather than of the document.
function hunksByLine(
  before: string,
  after: string,
  blockHunks: (before: string, after: string, offset: number) => TextHunk[],
): TextHunk[] {
  const hunks: TextHunk[] = [];
  let pos = 0;
  let removed = "";
  let added = "";
  const flush = () => {
    if (removed || added) hunks.push(...blockHunks(removed, added, pos));
    pos += removed.length;
    removed = "";
    added = "";
  };
  for (const op of diffSeq(linesWithBreaks(before), linesWithBreaks(after))) {
    if (op.type === "remove") removed += op.value;
    else if (op.type === "add") added += op.value;
    else {
      flush();
      pos += op.value.length;
    }
  }
  flush();
  return hunks;
}

/** The smallest replacements that turn `before` into `after`, word by word,
 * in order: what maps positions from one text onto the other. Two changes
 * separated only by spaces on one line merge into one, since they read as one
 * rewritten phrase. */
export function diffWords(before: string, after: string): TextHunk[] {
  return hunksByLine(before, after, wordHunks);
}

// A Markdown span is one token, so a change never splits its delimiters: an
// inline code, bold, strike or highlight run, a wikilink, a link or image,
// a comment, each on one line. Then a word, a line break, a run of spaces,
// or any other single character.
const REVIEW_TOKEN =
  /`[^`\n]+`|\*\*[^*\n]+\*\*|__[^_\n]+__|~~[^~\n]+~~|==[^=\n]+==|\[\[[^\]\n]+\]\]|!?\[[^\]\n]*\]\([^)\n]*\)|<!--.*?-->|[\p{L}\p{N}_]+|\n|[^\S\n]+|[^\p{L}\p{N}_\s]/gu;
const isWord = (token: string) => /[\p{L}\p{N}]/u.test(token);
// A paragraph keeping fewer of its words than this reads as rewritten: shown
// whole, old then new, rather than as a scatter of word changes.
const REWRITTEN_BELOW = 0.5;
// Unchanged words between two changes that still read as one phrase.
const PHRASE_GAP_WORDS = 1;

// One paragraph's ops: the run between two unchanged line breaks.
function paragraphHunks(ops: readonly DiffOp<string>[], offset: number): TextHunk[] {
  let kept = 0;
  let wordsBefore = 0;
  let wordsAfter = 0;
  for (const { type, value } of ops) {
    if (!isWord(value)) continue;
    if (type !== "add") wordsBefore++;
    if (type !== "remove") wordsAfter++;
    if (type === "equal") kept++;
  }
  const first = ops.findIndex((op) => op.type !== "equal");
  if (first < 0) return [];
  const last = ops.findLastIndex((op) => op.type !== "equal");
  const at = (end: number) =>
    ops.slice(0, end).reduce((pos, op) => pos + (op.type === "add" ? 0 : op.value.length), offset);
  if (kept < REWRITTEN_BELOW * Math.max(wordsBefore, wordsAfter)) {
    const between = ops.slice(first, last + 1);
    const insert = between.map((op) => (op.type === "remove" ? "" : op.value)).join("");
    return [{ from: at(first), to: at(last + 1), insert, rewritten: true }];
  }
  const hunks: TextHunk[] = [];
  let open: TextHunk | undefined;
  let gap: string[] = [];
  let pos = offset;
  for (const op of ops) {
    if (op.type === "equal") {
      if (open) gap.push(op.value);
      pos += op.value.length;
      continue;
    }
    if (open && gap.filter(isWord).length <= PHRASE_GAP_WORDS) open.insert += gap.join("");
    else {
      if (open) hunks.push(open);
      open = { from: pos, to: pos, insert: "" };
    }
    gap = [];
    if (op.type === "remove") pos += op.value.length;
    else open.insert += op.value;
    open.to = pos;
  }
  if (open) hunks.push(open);
  return hunks;
}

function reviewBlockHunks(before: string, after: string, offset: number): TextHunk[] {
  const ops = diffSeq(before.match(REVIEW_TOKEN) ?? [], after.match(REVIEW_TOKEN) ?? []);
  const hunks: TextHunk[] = [];
  let start = 0;
  let pos = offset;
  let paragraphStart = offset;
  ops.forEach((op, index) => {
    if (op.type === "equal" && op.value === "\n") {
      hunks.push(...paragraphHunks(ops.slice(start, index), paragraphStart));
      start = index + 1;
      paragraphStart = pos + 1;
    }
    if (op.type !== "add") pos += op.value.length;
  });
  hunks.push(...paragraphHunks(ops.slice(start), paragraphStart));
  return hunks;
}

/** The replacements that turn `before` into `after`, grouped for a reader to
 * decide: a paragraph mostly rewritten is one change, two changes a single
 * word apart are one, and a Markdown span is never split. Rebuilds `after`
 * exactly, as diffWords does, in fewer and larger pieces. */
export function reviewHunks(before: string, after: string): TextHunk[] {
  return hunksByLine(before, after, reviewBlockHunks);
}

// Unchanged lines kept visible on each side of a change.
const CONTEXT = 3;

// Character ranges of one line, `[from, to)`.
type Marks = [from: number, to: number][];

// Past this many cells a changed block's words aren't compared: its lines
// show without marks, as a rewrite's do.
const MARK_TABLE_CELLS = 1_000_000;

// Each line's own share of ranges over the lines joined by "\n".
function marksByLine(lines: readonly string[], ranges: Marks): Marks[] {
  let start = 0;
  return lines.map((line) => {
    const end = start + line.length;
    const own = ranges
      .filter(([from, to]) => to > start && from < end)
      .map(([from, to]): [number, number] => [Math.max(from, start) - start, Math.min(to, end) - start]);
    start = end + 1;
    return own;
  });
}

interface MarkSide {
  lines: readonly string[];
  text: string;
  tokens: string[];
  // Where each line starts in `text`.
  starts: number[];
  marks: Marks;
  pos: number;
  line: number;
  words: number[];
  kept: number[];
}

function markSide(lines: readonly string[]): MarkSide {
  const text = lines.join("\n");
  const starts: number[] = [];
  let at = 0;
  for (const line of lines) {
    starts.push(at);
    at += line.length + 1;
  }
  const zeros = () => lines.map(() => 0);
  return {
    lines,
    text,
    tokens: text.match(WORD_TOKEN) ?? [],
    starts,
    marks: [],
    pos: 0,
    line: 0,
    words: zeros(),
    kept: zeros(),
  };
}

/** The words a changed block's removed and added lines differ by, each
 * line's ranges in order. Nothing when one side is empty. A line that kept
 * fewer than half its words gets none: it would be marked end to end. */
export function lineWordMarks(
  removed: readonly string[],
  added: readonly string[],
): { removed: Marks[]; added: Marks[] } | undefined {
  if (!removed.length || !added.length) return undefined;
  const a = markSide(removed);
  const b = markSide(added);
  if (a.tokens.length * b.tokens.length > MARK_TABLE_CELLS) return undefined;
  const step = (side: MarkSide, value: string, equal: boolean) => {
    if (isWord(value)) {
      while (side.line + 1 < side.starts.length && side.pos >= side.starts[side.line + 1]) side.line++;
      side.words[side.line]++;
      if (equal) side.kept[side.line]++;
    }
    if (!equal) {
      // Two changes a run of spaces apart on one line read as one phrase.
      const last = side.marks.at(-1);
      const to = side.pos + value.length;
      if (last && /^[^\S\n]*$/.test(side.text.slice(last[1], side.pos))) last[1] = to;
      else side.marks.push([side.pos, to]);
    }
    side.pos += value.length;
  };
  for (const { type, value } of diffSeq(a.tokens, b.tokens)) {
    if (type !== "add") step(a, value, type === "equal");
    if (type !== "remove") step(b, value, type === "equal");
  }
  const own = (side: MarkSide) =>
    marksByLine(side.lines, side.marks).map((marks, i) =>
      side.kept[i] < REWRITTEN_BELOW * side.words[i] ? [] : marks,
    );
  return { removed: own(a), added: own(b) };
}

// Each changed line's word marks, by its index in `ops`.
function marksByOp(ops: readonly LineDiffOp[]): Map<number, Marks> {
  const byOp = new Map<number, Marks>();
  let i = 0;
  while (i < ops.length) {
    if (ops[i].type === "equal") {
      i++;
      continue;
    }
    const removed: number[] = [];
    const added: number[] = [];
    for (; i < ops.length && ops[i].type !== "equal"; i++) (ops[i].type === "remove" ? removed : added).push(i);
    const marks = lineWordMarks(
      removed.map((at) => ops[at].text),
      added.map((at) => ops[at].text),
    );
    if (!marks) continue;
    removed.forEach((at, k) => {
      byOp.set(at, marks.removed[k]);
    });
    added.forEach((at, k) => {
      byOp.set(at, marks.added[k]);
    });
  }
  return byOp;
}

/** Builds the `.diff` DOM for a confirm card. A long run of unchanged lines
 * with no change nearby collapses to a "⋯ N unchanged lines" row, so a small
 * edit in a big file stays readable, and the words a changed line's pair
 * differ by are marked inside it. */
export function renderLineDiff(ops: LineDiffOp[]): HTMLElement {
  const container = document.createElement("div");
  container.className = "diff";

  if (ops.length === 0) {
    const empty = document.createElement("div");
    empty.className = "diff-fold";
    empty.dataset.label = "No changes.";
    container.appendChild(empty);
    return container;
  }

  const isChange = ops.map((op) => op.type !== "equal");
  const nearChange = ops.map((_, i) => {
    for (let d = -CONTEXT; d <= CONTEXT; d++) if (isChange[i + d]) return true;
    return false;
  });

  const marks = marksByOp(ops);
  const appendLine = (type: DiffOpType, text: string, own: Marks = []): void => {
    const row = document.createElement("div");
    row.className = `diff-line diff-line-${type}`;
    // The mark and a fold's label are attributes the stylesheet draws, never
    // text: a copy carries only the file's lines (see line-diff.css).
    const gutter = document.createElement("span");
    gutter.className = "diff-gutter";
    gutter.setAttribute("aria-hidden", "true");
    gutter.dataset.mark = type === "add" ? "+" : type === "remove" ? "−" : " ";
    const body = document.createElement("span");
    body.className = "diff-text";
    let pos = 0;
    for (const [from, to] of own) {
      if (from > pos) body.append(text.slice(pos, from));
      const word = document.createElement("span");
      word.className = "diff-mark";
      word.textContent = text.slice(from, to);
      body.append(word);
      pos = to;
    }
    if (pos < text.length) body.append(text.slice(pos));
    // A <br>, not a space: an empty line drops out of a copy, a space copies.
    if (text === "") body.append(document.createElement("br"));
    row.append(gutter, body);
    container.appendChild(row);
  };

  let i = 0;
  while (i < ops.length) {
    if (ops[i].type !== "equal" || nearChange[i]) {
      appendLine(ops[i].type, ops[i].text, marks.get(i));
      i++;
      continue;
    }
    let j = i;
    while (j < ops.length && ops[j].type === "equal" && !nearChange[j]) j++;
    const count = j - i;
    if (count > 1) {
      const fold = document.createElement("div");
      fold.className = "diff-fold";
      fold.dataset.label = `⋯ ${count} unchanged lines`;
      container.appendChild(fold);
    } else {
      appendLine("equal", ops[i].text);
    }
    i = j;
  }

  return container;
}
