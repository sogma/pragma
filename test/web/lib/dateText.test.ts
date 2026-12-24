import { describe, expect, it } from "vitest";
import { dateLabel, dateTimeLabel, dayWhen, shortWhen, timeSince, versionWhen } from "../../../web/lib/dateText.ts";

const NOW = new Date(2026, 10, 1, 15, 30).getTime();
const HOUR = 60 * 60 * 1000;

const as = (options: Intl.DateTimeFormatOptions, at: number) => new Intl.DateTimeFormat(undefined, options).format(at);

describe("dateText", () => {
  it("writes a moment in full and a day alone, whichever way the moment comes", () => {
    const full = as({ dateStyle: "medium", timeStyle: "short" }, NOW);
    expect([dateTimeLabel(NOW), dateTimeLabel(new Date(NOW)), dateTimeLabel(new Date(NOW).toISOString())]).toEqual([
      full,
      full,
      full,
    ]);
    expect(dateLabel(NOW)).toBe(as({ dateStyle: "medium" }, NOW));
  });

  it("writes a moment that doesn't parse as Unknown", () => {
    expect(dateTimeLabel("not a time")).toBe("Unknown");
    expect(dateLabel("")).toBe("Unknown");
  });

  it("writes today's by the clock, yesterday's so named, and older ones by their day", () => {
    const time = (at: number) => as({ timeStyle: "short" }, at);
    expect(versionWhen(NOW - HOUR, NOW)).toBe(time(NOW - HOUR));
    expect(versionWhen(NOW - 24 * HOUR, NOW)).toBe(`Yesterday ${time(NOW - 24 * HOUR)}`);
    const [today, yesterday, older] = [NOW - HOUR, NOW - 24 * HOUR, NOW - 3 * 24 * HOUR];
    expect([today, yesterday, older].map((at) => dayWhen(at, NOW))).toEqual([
      time(today),
      "Yesterday",
      as({ month: "short", day: "numeric" }, older),
    ]);
    expect(shortWhen(NOW - HOUR, NOW)).toBe(time(NOW - HOUR));
    expect(shortWhen(NOW - 3 * 24 * HOUR, NOW)).toBe(as({ month: "short", day: "numeric" }, NOW - 3 * 24 * HOUR));
  });

  it("writes how long ago in its largest whole unit alone, and when that reading next changes", () => {
    const SECOND = 1000;
    const DAY = 24 * HOUR;
    const ago = (ms: number) => timeSince(NOW - ms, NOW);
    expect(ago(0)).toEqual({ text: "0s", next: SECOND });
    expect(ago(59.5 * SECOND)).toEqual({ text: "59s", next: 500 });
    expect(ago(60 * SECOND)).toEqual({ text: "1m", next: 60 * SECOND });
    expect(ago(HOUR - SECOND)).toEqual({ text: "59m", next: SECOND });
    expect(ago(90 * 60 * SECOND)).toEqual({ text: "1h", next: 30 * 60 * SECOND });
    expect(ago(DAY + HOUR).text).toBe("1d");
    expect(ago(13 * DAY).text).toBe("1w");
    expect(ago(400 * DAY).text).toBe("1y");
    // A moment ahead of the clock reads as just now.
    expect(timeSince(NOW + HOUR, NOW).text).toBe("0s");
    expect(timeSince(Number.NaN, NOW)).toEqual({ text: "Unknown", next: Number.POSITIVE_INFINITY });
  });
});
