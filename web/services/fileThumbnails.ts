// A file's thumbnail where only its path is known, as a finished job's row
// knows it: the host's when it holds one made from the file as it is, else
// made here from the version the host's miss names, and handed to the host
// to keep, as a gallery's are.
import { FILE_VERSION_HEADER } from "../../src/protocol/api.ts";
import { thumbnailKindForPath } from "../../src/protocol/types.ts";
import { fetchThumbnail, putThumbnail, rawFileUrl } from "../core/apiClient.ts";
import { createThumbnailRenderer, type ThumbnailRenderer } from "./thumbnails.ts";

export interface FileThumbnails {
  /** `path`'s thumbnail as an object URL, once it has loaded. */
  peek(path: string): string | undefined;
  /** `path`'s thumbnail as an object URL; undefined for a file with none to
   * show: no image or clip, gone, or one this browser can't decode. */
  load(path: string): Promise<string | undefined>;
}

export interface FileThumbnailsDeps {
  fetchThumbnail(path: string): Promise<Response>;
  renderer: ThumbnailRenderer;
}

// Each path is asked once, a miss included, and its URL kept for the
// window's life: a list drawing its rows again on every poll would otherwise
// ask again each time, and a row drawn from a kept URL shows it at once.
export function createFileThumbnails(
  deps: FileThumbnailsDeps = {
    fetchThumbnail,
    renderer: createThumbnailRenderer({ rawFileUrl, upload: putThumbnail }),
  },
): FileThumbnails {
  const loaded = new Map<string, string>();
  const asked = new Map<string, Promise<string | undefined>>();

  async function fetchOrMake(path: string, kind: "image" | "video"): Promise<string | undefined> {
    const response = await deps.fetchThumbnail(path);
    if (response.ok) return URL.createObjectURL(await response.blob());
    const version = response.status === 404 ? response.headers.get(FILE_VERSION_HEADER) : null;
    if (!version) return undefined;
    const rendered = await deps.renderer.render({ path, version, kind }).result;
    return URL.createObjectURL(rendered.image);
  }

  return {
    peek: (path) => loaded.get(path),
    load(path) {
      let answer = asked.get(path);
      if (!answer) {
        const kind = thumbnailKindForPath(path);
        answer = kind
          ? fetchOrMake(path, kind).then(
              (url) => {
                if (url) loaded.set(path, url);
                return url;
              },
              () => undefined,
            )
          : Promise.resolve(undefined);
        asked.set(path, answer);
      }
      return answer;
    },
  };
}

let thumbnails: FileThumbnails | undefined;

/** This window's file thumbnails. */
export function fileThumbnails(): FileThumbnails {
  thumbnails ??= createFileThumbnails();
  return thumbnails;
}
