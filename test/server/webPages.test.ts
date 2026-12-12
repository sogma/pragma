import { afterEach, describe, expect, it } from "vitest";
import { installPageConverter, type PageConverter, pageConverter } from "../../src/server/pageConverter.ts";
import { fetchWebpage, UnreadablePage } from "../../src/server/webPages.ts";

// The one way the host gets a web page. Name resolution and the fetch are
// stand-ins, so no test touches the network; the converter is the default,
// in its worker, unless a test installs one.

const publicName = async () => ["203.0.113.7"];

function serve(body: string, type = "text/html; charset=utf-8", status = 200) {
  const asked: { url: string; userAgent: string | null }[] = [];
  const fetchFn: typeof fetch = async (input, init) => {
    asked.push({ url: String(input), userAgent: new Headers(init?.headers).get("user-agent") });
    return new Response(body, { status, headers: { "content-type": type } });
  };
  return { fetchFn, asked, resolve: publicName };
}

const PRICING = `<!doctype html><html><head><title>Plans and prices</title></head><body>
<nav><a href="/">Home</a></nav><main><article><h1>Plans and prices</h1>
<p>Every plan comes with the same editor and the same support, and you can change plans at any time.</p>
<h2>The plans</h2>
<table><thead><tr><th>Plan</th><th>Price</th></tr></thead>
<tbody><tr><td>Basic</td><td>$5</td></tr><tr><td>Pro</td><td>$9</td></tr></tbody></table>
<p>Read <a href="/terms">the terms</a> before you buy. Math: <math><mi>x</mi><mo>=</mo><mn>2</mn></math></p>
</article></main></body></html>`;

const defaultConverter = pageConverter();
afterEach(() => installPageConverter(defaultConverter));

describe("fetchWebpage", () => {
  it("turns a page into Markdown that keeps its table, headings, links and math", async () => {
    const site = serve(PRICING);
    const page = await fetchWebpage("https://site.example/pricing", site);
    expect(page.title).toBe("Plans and prices");
    expect(page.url).toBe("https://site.example/pricing");
    expect(page.cut).toBe(false);
    expect(page.markdown).toMatch(/^#+ The plans$/m);
    expect(page.markdown).toMatch(/\|\s*Plan\s*\|\s*Price\s*\|/);
    expect(page.markdown).toMatch(/\|\s*Pro\s*\|\s*\$9\s*\|/);
    expect(page.markdown).toContain("(https://site.example/terms)");
    expect(page.markdown).toContain("$x=2$");
    expect(site.asked[0].userAgent).toMatch(/^Pragma\/\d+\.\d+\.\d+ \(\+https:\/\/pragma\.sogma\.com\)$/);
  });

  it("reads an http link over https, and never sends the fragment", async () => {
    const site = serve(PRICING);
    await fetchWebpage("http://site.example/pricing#plans", site);
    expect(site.asked[0].url).toBe("https://site.example/pricing");
  });

  it("keeps plain text as it is", async () => {
    const page = await fetchWebpage("https://site.example/notes.txt", serve("Line one\nLine two", "text/plain"));
    expect(page).toEqual({
      url: "https://site.example/notes.txt",
      title: "",
      markdown: "Line one\nLine two",
      cut: false,
    });
  });

  it("says a page with no words may be built by JavaScript", async () => {
    const app = `<html><head><title>App</title><script>render()</script></head><body><div id="root"></div></body></html>`;
    await expect(fetchWebpage("https://site.example/app", serve(app))).rejects.toThrow(/built by JavaScript/);
  });

  it("refuses a private address, a PDF, and a site that refuses", async () => {
    const intranet = { ...serve(PRICING), resolve: async () => ["10.0.0.5"] };
    await expect(fetchWebpage("https://intranet.example/", intranet)).rejects.toThrow(/private address/);
    await expect(fetchWebpage("https://site.example/a.pdf", serve("%PDF", "application/pdf"))).rejects.toThrow(
      "This link is a PDF, which read_webpage doesn't read: the user can download it and attach it to a message.",
    );
    const refused = fetchWebpage("https://site.example/", serve("no", "text/html", 403));
    await expect(refused).rejects.toBeInstanceOf(UnreadablePage);
    await expect(refused).rejects.toThrow(/refused to send the page to Pragma \(it answered 403\)/);
  });

  it("tries the rough pass once the full one runs out of time, then gives up", async () => {
    const passes: boolean[] = [];
    const hangsUnlessRough = (roughWorks: boolean): PageConverter => ({
      convert: (_html, _url, { rough, signal }) => {
        passes.push(rough);
        if (rough && roughWorks) return Promise.resolve({ title: "Big", markdown: "Rough words" });
        return new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
      },
    });
    installPageConverter(hangsUnlessRough(true));
    const page = await fetchWebpage("https://site.example/big", { ...serve(PRICING), convertMs: 50 });
    expect(page.markdown).toBe("Rough words");
    expect(passes).toEqual([false, true]);

    passes.length = 0;
    installPageConverter(hangsUnlessRough(false));
    await expect(fetchWebpage("https://site.example/big", { ...serve(PRICING), convertMs: 50 })).rejects.toThrow(
      /too big or too complex/,
    );
    expect(passes).toEqual([false, true]);
  });

  it("stops the default converter's thread when its time runs out", async () => {
    const started = Date.now();
    await expect(
      defaultConverter.convert(PRICING, "https://site.example/", { rough: false, signal: AbortSignal.timeout(1) }),
    ).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(1000);
  });
});
