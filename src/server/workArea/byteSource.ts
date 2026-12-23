import { createHash } from "node:crypto";
import { WorkAreaError } from "./spaceFS.ts";

/** A source can reuse one buffer for all chunks. Consume each chunk before
 * returning. Readers that need to keep bytes must copy them. */
export interface ByteSource {
  readonly hash: string;
  readonly size: number;
  visit(consume: (chunk: Uint8Array) => void): void;
}

export type FileBytes = Uint8Array | ByteSource;

/** Bytes that stay in memory, hashed once however often they are asked for.
 * Nothing may change `data` afterwards. */
export function heldBytes(data: Uint8Array): ByteSource {
  return Object.freeze<ByteSource>({ hash: byteHash(data), size: data.byteLength, visit: (consume) => consume(data) });
}

export function visitBytes(data: FileBytes, consume: (chunk: Uint8Array) => void): void {
  if (data instanceof Uint8Array) consume(data);
  else data.visit(consume);
}

export function byteHash(data: FileBytes) {
  return data instanceof Uint8Array ? createHash("sha256").update(data).digest("hex") : data.hash;
}

export function byteSize(data: FileBytes) {
  return data instanceof Uint8Array ? data.byteLength : data.size;
}

export function copyBytes(data: FileBytes, range?: { start: number; end: number }): Uint8Array {
  const size = byteSize(data);
  const { start, end } = range ?? { start: 0, end: size - 1 };
  if (
    range &&
    (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start || end >= size)
  ) {
    throw new WorkAreaError("invalid", "Invalid range");
  }
  const result = new Uint8Array(end - start + 1);
  let position = 0;
  visitBytes(data, (chunk) => {
    const from = Math.max(start - position, 0);
    const until = Math.min(end + 1 - position, chunk.byteLength);
    if (from < until) result.set(chunk.subarray(from, until), position + from - start);
    position += chunk.byteLength;
  });
  if (position !== size) throw new WorkAreaError("storage", "Unexpected version length");
  return result;
}
