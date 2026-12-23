import { describe, expect, it } from "vitest";
import { applyChanges, changesInput, type TextChange } from "../../src/server/findReplace.ts";

const text = (before: string, ...changes: TextChange[]) => {
  const result = applyChanges(before, changes);
  if ("problem" in result) throw new Error(result.problem);
  return result.text;
};
const problem = (before: string, ...changes: TextChange[]) => {
  const result = applyChanges(before, changes);
  return "problem" in result ? result.problem : undefined;
};

describe("applyChanges", () => {
  it("replaces a passage and leaves the rest as it was, special replacement patterns included", () => {
    expect(text("The bell rang.  \nTwice.\n", { find: "rang", replace: "cost $1 & $& more" })).toBe(
      "The bell cost $1 & $& more.  \nTwice.\n",
    );
    expect(text("one\ntwo\nthree\n", { find: "two\n", replace: "" })).toBe("one\nthree\n");
  });

  it("makes changes in order, each on the text the one before it left", () => {
    expect(text("a b", { find: "a", replace: "b c" }, { find: "b c", replace: "d" })).toBe("d b");
  });

  it("makes none of a call's changes when one fails, naming it", () => {
    const missing = problem("a b", { find: "a", replace: "x" }, { find: "z", replace: "y" });
    expect(missing).toMatch(/^Change 2: the passage to find isn't in the document\. Nothing changed\./);
    expect(missing).toContain("An earlier change in this call may have altered it.");
    expect(problem("a b", { find: "z", replace: "y" })).toMatch(/^The passage to find isn't in the document\./);
  });

  it("refuses a passage found in several places unless every one is meant", () => {
    const twice = problem("I know. No. I know.", { find: "I know.", replace: "Yes." });
    expect(twice).toBe(
      "The passage to find appears 2 times. Nothing changed. Include more of the text around it, or set all to " +
        "change every one.",
    );
    expect(text("I know. No. I know.", { find: "I know.", replace: "Yes.", all: true })).toBe("Yes. No. Yes.");
    expect(problem("a\n\n\nb", { find: "\n\n", replace: "\n" })).toContain("appears 2 times");
    expect(text("aaa", { find: "aa", replace: "b", all: true })).toBe("ba");
  });

  it("finds a passage typed with plain quotes and spaces, and keeps the document's own", () => {
    expect(
      text("“It’s the damp,” he said, on 9\u00a0May.", {
        find: '"It\'s the damp," he said, on 9 May.',
        replace: '"It\'s the salt," he said, on 10 May.',
      }),
    ).toBe("“It’s the salt,” he said, on 10\u00a0May.");
    expect(text('"Go," he said.', { find: "“Go,” he", replace: "“Go,” she" })).toBe('"Go," she said.');
  });

  it("never turns the document's closing quote into a new opening one", () => {
    const result = text("“Stay” now, he said.", { find: 'Stay" now', replace: 'Stay—"please"' });
    expect(result).toBe('“Stay—"please", he said.');
  });

  it("counts places that read the same as one passage repeated, however each is typed", () => {
    const mixed = '“Yes.” Then "Yes."';
    expect(problem(mixed, { find: '"Yes."', replace: '"No."' })).toContain(
      "appears 2 times, counting curly and straight quotes alike, and no-break and plain spaces.",
    );
    expect(text(mixed, { find: '"Yes."', replace: '"No."', all: true })).toBe('“No.” Then "No."');
  });

  it("changes quotes and spaces themselves when asked to", () => {
    expect(text('“Oui” et "non"', { find: "“", replace: "«", all: true }, { find: "”", replace: "»", all: true })).toBe(
      '«Oui» et "non"',
    );
    expect(text('He said "go".', { find: '"go"', replace: "“go”" })).toBe("He said “go”.");
    expect(text("9\u00a0May", { find: "9\u00a0May", replace: "9 May" })).toBe("9 May");
  });

  it("keeps a CRLF document's line endings", () => {
    expect(text("one\r\ntwo\r\nthree\r\n", { find: "one\ntwo", replace: "1\n2" })).toBe("1\r\n2\r\nthree\r\n");
    expect(text("one\r\ntwo\r\n", { find: "one\r\n", replace: "1\r\n" })).toBe("1\r\ntwo\r\n");
    expect(text("one\r\ntwo\nthree\n", { find: "two\nthree", replace: "2\n3" })).toBe("one\r\n2\n3\n");
  });

  it("says so when the changes leave the document as it is", () => {
    expect(problem("9\u00a0May", { find: "9 May", replace: "9 May" })).toMatch(/^Nothing changed: /);
    expect(problem("a", { find: "a", replace: "b" }, { find: "b", replace: "a" })).toMatch(/^Nothing changed: /);
  });

  it("takes at least one change, each with something to find", () => {
    expect(changesInput.safeParse([]).success).toBe(false);
    expect(changesInput.safeParse([{ find: "", replace: "x" }]).success).toBe(false);
    expect(changesInput.safeParse([{ find: "a", replace: "" }]).success).toBe(true);
  });
});
