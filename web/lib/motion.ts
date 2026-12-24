// Motion timed by the stylesheet's tokens (styles/scale.css), read as each
// move starts, so a script's animation keeps in step with the transitions
// that share its pair.

/** The timing `<name>-duration` and `<name>-easing` hold, for WAAPI. */
export function tokenTiming(name: `--${string}`): { duration: number; easing: string } {
  const tokens = getComputedStyle(document.documentElement);
  const duration = tokens.getPropertyValue(`${name}-duration`).trim();
  return {
    duration: Number.parseFloat(duration) * (duration.endsWith("ms") ? 1 : 1000) || 0,
    easing: tokens.getPropertyValue(`${name}-easing`).trim() || "linear",
  };
}
