import { vi } from "vitest";
import type { FileWork } from "../../../web/services/fileWork.ts";

/** A `fileWork` that shows nothing: what was started, and what of it still
 * goes, each as the spinner's words and the file it is on. */
export function fakeFileWork() {
  const going: string[] = [];
  const callStarted = vi.fn();
  const callEnded = vi.fn();
  const start = vi.fn<FileWork["start"]>((verb, flowPath, path = flowPath) => {
    const name = `${verb} ${flowPath} on ${path}`;
    going.push(name);
    let ended = false;
    return {
      callStarted,
      callEnded,
      end() {
        if (!ended) going.splice(going.indexOf(name), 1);
        ended = true;
      },
    };
  });
  return { start, going, callStarted, callEnded };
}
