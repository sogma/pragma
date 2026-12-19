import { mkdir, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PublisherConnection } from "../../src/protocol/publisher.ts";
import { runPublishOrder } from "../../src/server/publishOrder.ts";
import { tempDir } from "../support/isolation.ts";

// Update Page Order against a stand-in for the service, which records every
// reorder it is sent and answers each as told. Driven through a publisher
// this test builds itself, so it never reaches a real endpoint.

interface Stub {
  server: Server;
  baseUrl: string;
  reorders: Array<Record<string, unknown>>;
  /** Set to make the next reorder fail with this error. */
  reject?: { status: number; error: Record<string, unknown> };
}

let stub: Stub;

beforeEach(async () => {
  stub = { reorders: [] } as unknown as Stub;
  stub.server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const json = (status: number, value: unknown): void => {
        response.writeHead(status, { "content-type": "application/json" });
        response.end(JSON.stringify(value));
      };
      if (request.method !== "PATCH" || request.url !== "/v1/documents/reorder") {
        return json(404, { error: { code: "not_found", message: request.url } });
      }
      const body = JSON.parse(Buffer.concat(chunks).toString()) as Record<string, unknown>;
      stub.reorders.push(body);
      if (stub.reject) return json(stub.reject.status, { error: stub.reject.error });
      json(200, body);
    });
  });
  await new Promise<void>((resolve) => stub.server.listen(0, "127.0.0.1", resolve));
  stub.baseUrl = `http://127.0.0.1:${(stub.server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  await new Promise<void>((resolve) => stub.server.close(() => resolve()));
});

function publisher(): PublisherConnection {
  return { id: "stub", label: "Stub", kind: "sogma", baseURL: `${stub.baseUrl}/v1`, apiKey: "sk-test" };
}

async function space(files: Record<string, string>): Promise<string> {
  const root = tempDir("pragma-publish-order-");
  for (const [relative, content] of Object.entries(files)) {
    const absolute = path.join(root, relative);
    await mkdir(path.dirname(absolute), { recursive: true });
    await writeFile(absolute, content);
  }
  return root;
}

const siteFile = JSON.stringify({ id: "ste_1", slug: "handbook", name: "Handbook" });
const page = (id?: string) => (id ? `---\nid: ${id}\n---\n\n# Page\n` : "# Page\n");
const structure = (...names: string[]) => JSON.stringify({ order: names.map((name) => ({ name })) });

describe("sending a section's page order", () => {
  it("sends the published pages in the order the folder keeps, under the section's id", async () => {
    const root = await space({
      "handbook/_site.json": siteFile,
      "handbook/index.md": page("doc_home"),
      "handbook/guide/index.md": page("doc_guide"),
      "handbook/guide/_structure.json": structure("index.md", "b.md", "draft.md", "a.md", "sub", "c.md"),
      "handbook/guide/a.md": page("doc_a"),
      "handbook/guide/b.md": page("doc_b"),
      "handbook/guide/c.md": `---\nid: doc_c\nvisibility: private\n---\n`,
      "handbook/guide/draft.md": page(),
      "handbook/guide/sub/index.md": page("doc_sub"),
    });

    const result = await runPublishOrder(root, publisher(), "handbook/guide/index.md");

    expect(result).toEqual({ ok: true, pages: 4 });
    expect(stub.reorders).toEqual([
      { site_id: "ste_1", parent_id: "doc_guide", document_ids: ["doc_b", "doc_a", "doc_sub", "doc_c"] },
    ]);
  });

  it("orders the site's top level from the home page, the home page among them, with no parent", async () => {
    const root = await space({
      "handbook/_site.json": siteFile,
      "handbook/index.md": page("doc_home"),
      "handbook/about.md": page("doc_about"),
      "handbook/guide/index.md": page("doc_guide"),
    });

    const result = await runPublishOrder(root, publisher(), "handbook/index.md");

    expect(result).toEqual({ ok: true, pages: 3 });
    expect(stub.reorders[0]).toEqual({
      site_id: "ste_1",
      parent_id: null,
      document_ids: ["doc_guide", "doc_about", "doc_home"],
    });
  });

  it("follows the sort a folder keeps", async () => {
    const root = await space({
      "handbook/_site.json": siteFile,
      "handbook/guide/index.md": page("doc_guide"),
      "handbook/guide/_properties.json": JSON.stringify({ sort: { by: "name", order: "desc" } }),
      "handbook/guide/a.md": page("doc_a"),
      "handbook/guide/b.md": page("doc_b"),
      "handbook/guide/c.md": page("doc_c"),
    });

    await runPublishOrder(root, publisher(), "handbook/guide/index.md");

    expect(stub.reorders[0].document_ids).toEqual(["doc_c", "doc_b", "doc_a"]);
  });

  it("leaves out another site's folder and a subfolder whose index.md isn't published", async () => {
    const root = await space({
      "handbook/_site.json": siteFile,
      "handbook/guide/index.md": page("doc_guide"),
      "handbook/guide/a.md": page("doc_a"),
      "handbook/guide/b.md": page("doc_b"),
      "handbook/guide/nested/_site.json": JSON.stringify({ id: "ste_2", slug: "nested", name: "Nested" }),
      "handbook/guide/nested/index.md": page("doc_nested_home"),
      "handbook/guide/unpublished/index.md": page(),
      "handbook/guide/unpublished/c.md": page(),
    });

    await runPublishOrder(root, publisher(), "handbook/guide/index.md");

    expect(stub.reorders[0].document_ids).toEqual(["doc_a", "doc_b"]);
  });

  it("sends nothing when fewer than two pages in the folder are published", async () => {
    const root = await space({
      "handbook/_site.json": siteFile,
      "handbook/guide/index.md": page("doc_guide"),
      "handbook/guide/a.md": page("doc_a"),
      "handbook/guide/b.md": page(),
    });

    const result = await runPublishOrder(root, publisher(), "handbook/guide/index.md");

    expect(result).toEqual({ ok: true, pages: 1 });
    expect(stub.reorders).toEqual([]);
  });
});

describe("refusing a page order", () => {
  it("refuses a section whose index.md isn't published, and a file that isn't an index.md", async () => {
    const root = await space({
      "handbook/_site.json": siteFile,
      "handbook/guide/index.md": page(),
      "handbook/guide/a.md": page("doc_a"),
      "handbook/guide/b.md": page("doc_b"),
    });

    const unpublished = await runPublishOrder(root, publisher(), "handbook/guide/index.md");
    const notIndex = await runPublishOrder(root, publisher(), "handbook/guide/a.md");

    expect(unpublished).toMatchObject({
      ok: false,
      status: 400,
      message: expect.stringContaining("Publish this page"),
    });
    expect(notIndex).toMatchObject({ ok: false, status: 400 });
    expect(stub.reorders).toEqual([]);
  });

  it("tells the service's refusal as a different set of pages on the site", async () => {
    const root = await space({
      "handbook/_site.json": siteFile,
      "handbook/guide/index.md": page("doc_guide"),
      "handbook/guide/a.md": page("doc_a"),
      "handbook/guide/b.md": page("doc_b"),
    });
    stub.reject = {
      status: 400,
      error: { code: "malformed_request", message: "'document_ids' must contain exactly the current siblings." },
    };

    const result = await runPublishOrder(root, publisher(), "handbook/guide/index.md");

    expect(result).toMatchObject({
      ok: false,
      status: 400,
      message: expect.stringContaining("different set of pages"),
    });
  });

  it("refuses two files carrying one id, naming both, and sends nothing", async () => {
    const root = await space({
      "handbook/_site.json": siteFile,
      "handbook/guide/index.md": page("doc_guide"),
      "handbook/guide/a.md": page("doc_a"),
      "handbook/guide/a copy.md": page("doc_a"),
    });

    const result = await runPublishOrder(root, publisher(), "handbook/guide/index.md");

    expect(result).toMatchObject({ ok: false, status: 400 });
    expect(!result.ok && result.message).toContain("handbook/guide/a.md");
    expect(!result.ok && result.message).toContain("handbook/guide/a copy.md");
    expect(stub.reorders).toEqual([]);
  });

  it("refuses a page whose frontmatter doesn't parse, naming it, and sends nothing", async () => {
    const root = await space({
      "handbook/_site.json": siteFile,
      "handbook/guide/index.md": page("doc_guide"),
      "handbook/guide/a.md": page("doc_a"),
      "handbook/guide/b.md": "---\nid: [doc_b\n---\n",
    });

    const result = await runPublishOrder(root, publisher(), "handbook/guide/index.md");

    expect(result).toMatchObject({ ok: false, status: 400, message: expect.stringContaining("handbook/guide/b.md") });
    expect(stub.reorders).toEqual([]);
  });
});
