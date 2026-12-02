// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FILE_VERSION_HEADER } from "../../../src/protocol/api.ts";
import { createFileThumbnails } from "../../../web/services/fileThumbnails.ts";
import type { RenderedThumbnail, ThumbnailTarget } from "../../../web/services/thumbnails.ts";

// A thumbnail by path alone: the host's, else one made here from the version
// its miss names. jsdom makes no object URLs, so each stands in as its
// blob's type.
describe("a file's thumbnail by its path", () => {
  beforeEach(() => {
    URL.createObjectURL = vi.fn((blob: Blob) => `blob:${blob.type}`);
  });

  const made: RenderedThumbnail = { image: new Blob(["made"], { type: "image/webp" }), width: 4, height: 3 };

  function setUp(answer: () => Promise<Response>, rendered: Promise<RenderedThumbnail> = Promise.resolve(made)) {
    const fetchThumbnail = vi.fn(answer);
    const targets: ThumbnailTarget[] = [];
    const renderer = {
      render(target: ThumbnailTarget) {
        targets.push(target);
        return { result: rendered, cancel: vi.fn() };
      },
    };
    return { thumbnails: createFileThumbnails({ fetchThumbnail, renderer }), fetchThumbnail, targets };
  }

  const held = async () => new Response(new Blob(["held"]), { headers: { "content-type": "image/jpeg" } });
  const missed = (version?: string) => async () =>
    new Response(null, { status: 404, headers: version ? { [FILE_VERSION_HEADER]: version } : {} });

  it("shows the host's when it holds one, asked once however often it is drawn", async () => {
    const { thumbnails, fetchThumbnail, targets } = setUp(held);
    expect(thumbnails.peek("takes/a.png")).toBeUndefined();
    expect(await thumbnails.load("takes/a.png")).toBe("blob:image/jpeg");
    expect(await thumbnails.load("takes/a.png")).toBe("blob:image/jpeg");
    expect(thumbnails.peek("takes/a.png")).toBe("blob:image/jpeg");
    expect(fetchThumbnail).toHaveBeenCalledTimes(1);
    expect(targets).toEqual([]);
  });

  it("makes one from the version the host's miss names, of the file's kind", async () => {
    const { thumbnails, targets } = setUp(missed("1700000000000-2048"));
    expect(await thumbnails.load("lib:footage/take.mp4")).toBe("blob:image/webp");
    expect(targets).toEqual([{ path: "lib:footage/take.mp4", version: "1700000000000-2048", kind: "video" }]);
  });

  it("shows none for a file with no thumbnail kind, one gone, one that won't decode, or a host it can't reach", async () => {
    const note = setUp(held);
    expect(await note.thumbnails.load("notes/a.md")).toBeUndefined();
    expect(note.fetchThumbnail).not.toHaveBeenCalled();

    const gone = setUp(missed());
    expect(await gone.thumbnails.load("takes/gone.png")).toBeUndefined();
    expect(await gone.thumbnails.load("takes/gone.png")).toBeUndefined();
    expect(gone.fetchThumbnail).toHaveBeenCalledTimes(1);
    expect(gone.targets).toEqual([]);

    const undecodable = setUp(missed("1-2"), Promise.reject(new Error("This browser can't play this video's format")));
    expect(await undecodable.thumbnails.load("takes/a.mov")).toBeUndefined();
    expect(undecodable.thumbnails.peek("takes/a.mov")).toBeUndefined();

    const offline = setUp(() => Promise.reject(new TypeError("fetch failed")));
    expect(await offline.thumbnails.load("takes/a.png")).toBeUndefined();
  });
});
