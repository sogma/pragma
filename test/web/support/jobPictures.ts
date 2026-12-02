import { vi } from "vitest";
import type { JobPictures } from "../../../web/flow/jobRows.ts";

// Pictures of what jobs saved that load at once, each named by its file's
// path, for a jobs list whose test isn't about loading them; none for a path
// in `missing`. Loading over the host is fileThumbnails.test.ts's.
export function stubPictures(missing: readonly string[] = []) {
  const loaded = new Map<string, string>();
  const load = vi.fn(async (path: string) => {
    if (missing.includes(path)) return undefined;
    loaded.set(path, `blob:${path}`);
    return `blob:${path}`;
  });
  return { peek: (path: string) => loaded.get(path), load } satisfies JobPictures;
}
