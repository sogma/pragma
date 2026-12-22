// The one way the host gets a web page: downloaded under fetchPublic's guard,
// turned into Markdown by the installed page converter, within the limits
// below. Every caller comes through here, so a cache of pages, if one comes,
// goes in here too.
import { CHAT_TEXT_MAX_BYTES } from "../protocol/chatFiles.ts";
import { fetchPublic, type PublicFetchOptions, PublicFetchStatusError, type PublicFile } from "./fetchPublic.ts";
import { pageConverter } from "./pageConverter.ts";
import { pragmaVersion } from "./version.ts";

export interface WebPage {
  /** Where the page came from, once redirects were followed. */
  url: string;
  /** The page's title, or "" when it names none. */
  title: string;
  markdown: string;
  /** Whether the Markdown was cut at the most a thread keeps of a text file. */
  cut: boolean;
}

/** A page that couldn't be read. Its message says why, in words the assistant
 * can pass on to the user. */
export class UnreadablePage extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnreadablePage";
  }
}

const PAGE_MAX_BYTES = 5 * 1024 * 1024;
const DOWNLOAD_MS = 15_000;
const CONVERT_MS = 3_000;
const USER_AGENT = `Pragma/${pragmaVersion} (+https://pragma.sogma.com)`;
const READABLE = new Set(["text/html", "application/xhtml+xml", "text/plain"]);

export type FetchWebpageOptions = Pick<PublicFetchOptions, "signal" | "resolve" | "fetchFn"> & {
  // A stand-in for tests: how long each conversion pass may take.
  convertMs?: number;
};

/** Downloads the page a link names and turns it into Markdown. Rejects with
 * UnreadablePage when the page can't be read, and with the signal's reason
 * once it aborts. */
export async function fetchWebpage(link: string, options: FetchWebpageOptions = {}): Promise<WebPage> {
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    throw new UnreadablePage(`"${link}" isn't a web address.`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new UnreadablePage(`"${link}" isn't a web page's address.`);
  }
  // An http link is read over https, never in the clear, so fetchPublic's
  // rule stands.
  const plain = url.protocol === "http:";
  url.protocol = "https:";
  url.hash = "";
  const download = AbortSignal.timeout(DOWNLOAD_MS);
  let file: PublicFile;
  try {
    file = await fetchPublic(url.href, {
      maxBytes: PAGE_MAX_BYTES,
      signal: options.signal ? AbortSignal.any([options.signal, download]) : download,
      headers: { "User-Agent": USER_AGENT, Accept: "text/html,application/xhtml+xml,text/plain;q=0.9" },
      checkMediaType: refuseUnreadable,
      resolve: options.resolve,
      fetchFn: options.fetchFn,
    });
  } catch (error) {
    if (options.signal?.aborted) throw options.signal.reason;
    throw downloadFailure(error, download.aborted, plain);
  }
  const text = decoded(file);
  const { title, markdown } =
    file.mediaType === "text/plain"
      ? { title: "", markdown: text }
      : await converted(text, file.url, options.signal, options.convertMs ?? CONVERT_MS);
  if (!/[\p{L}\p{N}]/u.test(markdown)) {
    throw new UnreadablePage(
      "The page has no text Pragma can read. It may be built by JavaScript in the browser, which Pragma doesn't run.",
    );
  }
  return { url: file.url, title: title.trim(), ...withinCap(markdown) };
}

function refuseUnreadable(mediaType: string): void {
  if (mediaType === "application/pdf")
    throw new UnreadablePage(
      "This link is a PDF, which read_webpage doesn't read: the user can download it and attach it to a message.",
    );
  if (!READABLE.has(mediaType)) throw new UnreadablePage(`This link is a ${mediaType} file, not a web page.`);
}

function downloadFailure(error: unknown, timedOut: boolean, plain: boolean): Error {
  if (error instanceof UnreadablePage) return error;
  if (timedOut) return new UnreadablePage(`The site took more than ${DOWNLOAD_MS / 1000} seconds to send the page.`);
  if (error instanceof PublicFetchStatusError) {
    const { status } = error;
    if (status === 401 || status === 403 || status === 429) {
      return new UnreadablePage(
        `The site refused to send the page to Pragma (it answered ${status}). The user may be able to open it in a browser.`,
      );
    }
    if (status === 404 || status === 410)
      return new UnreadablePage(`The site has no page at this address (it answered ${status}).`);
    return new UnreadablePage(`The site answered ${status} instead of sending the page.`);
  }
  const message = error instanceof Error ? error.message : String(error);
  if (/private address/.test(message)) {
    return new UnreadablePage(
      "Pragma doesn't read pages at a private address, such as this computer's or its network's.",
    );
  }
  if (/byte limit/.test(message)) {
    return new UnreadablePage(`The page is over ${PAGE_MAX_BYTES / 1024 / 1024} MB, more than Pragma reads.`);
  }
  if (plain) {
    return new UnreadablePage(
      "Pragma reads pages over https only, and this http link's site didn't answer over https.",
    );
  }
  const cause = error instanceof Error && error.cause instanceof Error ? error.cause.message : undefined;
  return new UnreadablePage(`Couldn't download the page: ${cause ?? message}`);
}

// The charset the answer names, else the one the page's own <meta> names in
// its first bytes, else UTF-8.
function decoded({ bytes, charset }: PublicFile): string {
  const head = new TextDecoder("latin1").decode(bytes.subarray(0, 1024));
  const named = charset ?? /<meta[^>]+charset\s*=\s*["']?([\w-]+)/i.exec(head)?.[1];
  try {
    return new TextDecoder(named ?? "utf-8").decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}

// One full pass, then one rough pass if the full one runs out of time.
async function converted(html: string, url: string, signal: AbortSignal | undefined, convertMs: number) {
  const converter = pageConverter();
  for (const rough of [false, true]) {
    const limit = AbortSignal.timeout(convertMs);
    try {
      return await converter.convert(html, url, { rough, signal: signal ? AbortSignal.any([signal, limit]) : limit });
    } catch (error) {
      if (signal?.aborted) throw signal.reason;
      if (!limit.aborted) {
        throw new UnreadablePage(
          `Pragma couldn't turn the page into text: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }
  throw new UnreadablePage("The page is too big or too complex for Pragma to turn into text in time.");
}

function withinCap(markdown: string): { markdown: string; cut: boolean } {
  const bytes = new TextEncoder().encode(markdown);
  if (bytes.byteLength <= CHAT_TEXT_MAX_BYTES) return { markdown, cut: false };
  // A character split at the cut decodes as U+FFFD, which is dropped.
  const kept = new TextDecoder().decode(bytes.subarray(0, CHAT_TEXT_MAX_BYTES)).replace(/�$/, "");
  return { markdown: kept, cut: true };
}
