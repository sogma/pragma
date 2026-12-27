// @vitest-environment jsdom
import { describe, it } from "vitest";

// Each of these must fail, by the setup file every unit test runs with
// (test/support/setup.ts).
describe("a test that leaves an error or a warning on the console", () => {
  it.fails("fails on an error the app caught and only reported", () => {
    console.error("Couldn't save", new Error("disk full"));
  });

  it.fails("fails on a warning", () => {
    console.warn("Skipped a file");
  });

  it.fails("fails on something jsdom doesn't implement", () => {
    void document.createElement("video").play();
  });

  it("doesn't fail the test after it", () => {});
});
