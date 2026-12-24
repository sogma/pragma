// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { downloadFile } from "../../../web/lib/download.ts";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("clicks a link to the file under its name, and holds its address while the download starts", () => {
  const revokeObjectURL = vi.fn();
  vi.stubGlobal("URL", { createObjectURL: vi.fn(() => "blob:poster"), revokeObjectURL });
  const clicked: string[][] = [];
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    clicked.push([this.getAttribute("href") ?? "", this.download]);
  });
  downloadFile("poster.png", new Blob(["png"]));
  expect(clicked).toEqual([["blob:poster", "poster.png"]]);
  vi.advanceTimersByTime(5_000);
  expect(revokeObjectURL).not.toHaveBeenCalled();
  vi.advanceTimersByTime(60_000);
  expect(revokeObjectURL).toHaveBeenCalledExactlyOnceWith("blob:poster");
});
