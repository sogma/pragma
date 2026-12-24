import { z } from "zod";

export const lineInputs = {
  startLine: z.number().int().min(1).optional(),
  endLine: z.number().int().min(1).optional(),
};

export function hasLineBounds(input: Record<string, unknown>): boolean {
  return input.startLine !== undefined || input.endLine !== undefined;
}

// Match the editor's line endings so a CRLF counts as one break.
export function fileLines(content: string): string[] {
  return content.split(/\r\n?|\n/);
}

/** Inclusive, 1-based. A blank line is different from a range past EOF. */
export function sliceLines(content: string, startLine = 1, endLine?: number): string | undefined {
  const lines = fileLines(content).slice(startLine - 1, endLine);
  return lines.length ? lines.join("\n") : undefined;
}
