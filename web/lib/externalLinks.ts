// Every link out of Pragma goes through here: a new browser tab, or the
// system browser in the desktop app (electron/main.ts). It gets neither this
// page as its opener nor its address as the referrer, so a site never learns
// that a Pragma is served at that local address.
import { formatPragmaUrl, hasPragmaScheme, type PragmaLink } from "../../src/protocol/pragmaUrl.ts";
import { type Disposable, toDisposable } from "./disposable.ts";
import { listenForOpens, type OpenPlace } from "./openPlace.ts";

type PragmaOpener = (url: string, place?: OpenPlace) => void;
let openPragma: PragmaOpener | undefined;

// Keep the encoded space and path in the fragment. They stay out of the
// server request and reach the same validation as a desktop link.
const desktopPrefix = "pragma://";
const browserPrefix = () => `${window.location.origin}/#/`;

export function pragmaUrlForHost(link: PragmaLink): string {
  const url = formatPragmaUrl(link);
  return window.pragmaElectron ? url : browserPrefix() + url.slice(desktopPrefix.length);
}

/** Only this origin's share links can name entries in this window. */
export function asPragmaUrl(url: string): string | undefined {
  if (hasPragmaScheme(url)) return url;
  const prefix = browserPrefix();
  if (url.startsWith(prefix)) return desktopPrefix + url.slice(prefix.length);
}

/** A browser window handles Pragma URLs from rendered anchors and the
 * editor itself. Read the raw attribute because the browser's URL parser
 * would silently remove dot segments before validation. */
export function handlePragmaLinks(root: HTMLElement, open: PragmaOpener): Disposable {
  openPragma = open;
  const clicks = listenForOpens(
    root,
    (target) => {
      const href = target.closest("a[href]")?.getAttribute("href");
      return href ? asPragmaUrl(href) : undefined;
    },
    (href, place, event) => {
      event.preventDefault();
      open(href, place);
    },
  );
  return toDisposable(() => {
    clicks.dispose();
    openPragma = undefined;
  });
}

/** Makes `link` open outside Pragma. Any element, so a MathJax link counts. */
export function markExternalLink<T extends Element>(link: T): T {
  link.setAttribute("target", "_blank");
  link.setAttribute("rel", "noopener noreferrer");
  return link;
}

export function openExternalLink(url: string): void {
  const link = openPragma && asPragmaUrl(url);
  if (openPragma && link) openPragma(link);
  else window.open(url, "_blank", "noopener,noreferrer");
}
