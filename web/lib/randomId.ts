// Not randomUUID: it exists only in a secure context, which a page served
// over plain http from another machine isn't.

/** 32 random lowercase hex digits. */
export function randomId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
