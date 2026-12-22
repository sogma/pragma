// A copy of a thread's image saved into a folder by a drop on a tree, through
// this one call, so a card hears of every copy of its images, whichever tree
// took it.
import { postSaveChatImage } from "../core/apiClient.ts";
import type { ChatImageRef } from "../core/paths.ts";

type Listener = (image: ChatImageRef, path: string, pending?: boolean) => void;
const listeners = new Set<Listener>();

/** Saves a copy of `image` in `folder`, its own name stepped around a taken
 * one, answering with the copy's path. */
export async function saveChatImageCopy(image: ChatImageRef, folder: string): Promise<string> {
  const { path, pending } = await postSaveChatImage({ id: image.thread, image: image.name, folder });
  for (const listener of listeners) listener(image, path, pending);
  return path;
}

/** Hears of each copy saved, until the returned call stops it. */
export function onChatImageCopied(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
