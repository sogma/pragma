// @vitest-environment jsdom
import { expect, it } from "vitest";
import { markedText } from "../../../web/lib/matchMark.ts";

function marked(text: string, needle: string, lead: number): string {
  const holder = document.createElement("div");
  holder.replaceChildren(markedText(text, needle, lead));
  return holder.innerHTML;
}

it("marks every match, and starts a long line shortly before its first", () => {
  expect(marked(`${"x".repeat(100)} needle y`, "NEEDLE", 60)).toBe(
    `…${"x".repeat(59)} <mark class="match-mark">needle</mark> y`,
  );
  expect(marked("fox and Fox", "fox", 60)).toBe(
    '<mark class="match-mark">fox</mark> and <mark class="match-mark">Fox</mark>',
  );
});

it("leaves a line with no match, or nothing to look for, as it is", () => {
  expect(marked("a <b> c", "x", 1)).toBe("a &lt;b&gt; c");
  expect(marked("a line", "", 1)).toBe("a line");
});
