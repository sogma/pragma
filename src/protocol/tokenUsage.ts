/** Cached reads are part of input and reasoning is part of output. An
 * absent count means the provider didn't report it. */
export interface TokenUsage {
  input?: number;
  output?: number;
  cachedInput?: number;
  reasoning?: number;
  partial?: true;
}

export interface GenerationMetrics {
  usage?: TokenUsage;
  modelMs?: number;
  /** An estimate by character share of the final text request alone.
   * Only the provider counts above contribute to run totals. */
  inputEstimate?: { instructions: number; prompt: number; context: number };
}

const counts = ["input", "output", "cachedInput", "reasoning"] as const;

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export function isTokenUsage(value: unknown): value is TokenUsage {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const usage = value as TokenUsage;
  return (
    (usage.partial === undefined || usage.partial === true) &&
    counts.some((key) => usage[key] !== undefined) &&
    counts.every((key) => usage[key] === undefined || isCount(usage[key])) &&
    Object.keys(usage).every((key) => key === "partial" || counts.some((name) => key === name))
  );
}

/** Keep known counts across steps even if some providers omit usage.
 * Only break down a total when the detail covers every call. */
export function sumUsage(items: readonly (TokenUsage | undefined)[]): TokenUsage | undefined {
  const sum: TokenUsage = {};
  for (const key of counts) {
    const values = items.map((item) => item?.[key]).filter(isCount);
    if (!values.length) continue;
    if (values.length < items.length && (key === "cachedInput" || key === "reasoning")) continue;
    sum[key] = values.reduce((total, n) => total + n, 0);
  }
  if (!Object.keys(sum).length) return undefined;
  if (items.some((item) => item?.partial || !isCount(item?.input) || !isCount(item?.output))) sum.partial = true;
  return sum;
}

export function formatUsage(usage: TokenUsage, compact = false): string {
  const count = (n: number) => n.toLocaleString("en-US");
  const parts: string[] = [];
  function part(total: number | undefined, direction: string, detail: number | undefined, label: string) {
    if (total === undefined) {
      if (detail !== undefined) parts.push(`${count(detail)} ${label} tokens`);
      return;
    }
    const unit = parts.length ? "" : total === 1 ? " token" : " tokens";
    const extra = !compact && detail !== undefined ? ` (${count(detail)} ${label})` : "";
    parts.push(`${count(total)}${unit} ${direction}${extra}`);
  }
  part(usage.input, "in", usage.cachedInput, "cached");
  part(usage.output, "out", usage.reasoning, "reasoning");
  if (usage.partial) parts.push("partial");
  return parts.join(" · ");
}

// A rejected reply may already have cost tokens. Preserve the original
// error and keep provider-specific properties out of the wire response.
const failures = new WeakMap<Error, TokenUsage>();

export function withUsage<T extends Error>(error: T, usage: unknown): T {
  if (isTokenUsage(usage)) failures.set(error, usage);
  return error;
}

export function usageOf(error: unknown): TokenUsage | undefined {
  return error instanceof Error ? failures.get(error) : undefined;
}
